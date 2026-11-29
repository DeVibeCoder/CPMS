import type { NewShipment, Report, Shipment, User } from "@/types";
import type { ParsedRow, ParseResult } from "@/lib/reportCsv";
import { needsEmptySiloConfirmation } from "@/lib/reportStatus";

/**
 * CSV import: decide what a file would do, then do only that.
 *
 * Import only ever *creates*. A date that already has a report, draft or
 * final, is skipped and its report left exactly as it is: correcting a day goes
 * through the app (edit the draft, or revert a final report to draft first),
 * where the change is visible and attributed. A row that would add a shipment
 * to a date that already has one is skipped whole, so the existing shipment is
 * never replaced and the new report cannot disagree with it.
 *
 * A *draft* row with a New Shipment is rejected whole: a shipment record would
 * move the bin card at once, ahead of a report nobody has signed off. Final
 * rows with a shipment still import both.
 *
 * Planning is pure so the preview and the tests see exactly what the import
 * will write. Writing re-plans against freshly read records, so a report or
 * shipment entered after the preview was built is skipped too. The database's
 * unique dates are the last line of defence behind that.
 */

export interface ImportSkip {
  date: string;
  reason: string;
}

export interface ImportPlan {
  /** New dates, in date order. The only rows that will be written. */
  create: ParsedRow[];
  /** Dates that already have records, with why each was left alone. */
  skipped: ImportSkip[];
  /** Rows the file itself got wrong: dates, blank stock, duplicates. */
  rejected: string[];
  /** New final rows at 0.00 MT, which need the empty-silo confirmation. */
  emptySiloDates: string[];
  dateFormat?: string;
}

const mt = (n: number) =>
  `${n.toLocaleString("en-US", { maximumFractionDigits: 3 })} MT`;

export const SKIP_FINAL =
  "A final report already exists for this date. It was left unchanged. To correct it, revert it to draft and edit it in the app.";
export const SKIP_DRAFT =
  "A draft report already exists for this date. It was left unchanged. Edit the draft in the app instead.";
export const skipShipment = (amountMt: number) =>
  `A shipment of ${mt(amountMt)} is already recorded for this date. The row was not imported, so that shipment is unchanged. Correct shipments on the Inventory page.`;

export const draftShipmentReason = (row: ParsedRow, amountMt: number) =>
  `${row.lineNo ? `Line ${row.lineNo} ` : ""}(${row.date}): this draft row has a New Shipment of ${mt(amountMt)}. Shipments for draft reports are not imported. Log the shipment on the Inventory page, or import the report as final. Nothing from this row was imported.`;

export function planImport(
  parsed: ParseResult,
  reports: Pick<Report, "date" | "status">[],
  shipments: Pick<Shipment, "date" | "amountMt">[],
): ImportPlan {
  const reportOn = new Map(reports.map((r) => [r.date, r]));
  const shipmentOn = new Map(shipments.map((s) => [s.date, s]));

  const create: ParsedRow[] = [];
  const skipped: ImportSkip[] = [];
  const rejected = [...parsed.errors];

  for (const row of [...parsed.rows].sort((a, b) => a.date.localeCompare(b.date))) {
    // A shipment record counts on the bin card at once, but a draft's own
    // figures do not. Importing both would raise the balance for cement whose
    // day has not been signed off, so the whole row is refused.
    const draftShipment = row.data.silo.newShipment ?? 0;
    if (row.status === "draft" && draftShipment > 0) {
      rejected.push(draftShipmentReason(row, draftShipment));
      continue;
    }

    const report = reportOn.get(row.date);
    if (report) {
      skipped.push({
        date: row.date,
        reason: report.status === "final" ? SKIP_FINAL : SKIP_DRAFT,
      });
      continue;
    }
    const shipment = shipmentOn.get(row.date);
    if (shipment && (row.data.silo.newShipment ?? 0) > 0) {
      skipped.push({ date: row.date, reason: skipShipment(shipment.amountMt) });
      continue;
    }
    create.push(row);
  }

  return {
    create,
    skipped,
    rejected,
    emptySiloDates: create
      .filter((r) => needsEmptySiloConfirmation(r.status, r.data))
      .map((r) => r.date),
    dateFormat: parsed.dateFormat,
  };
}

/** The repository calls an import may make. Creates and reads only. */
export interface ImportStore {
  listReports(): Promise<Pick<Report, "date" | "status">[]>;
  listShipments(): Promise<Pick<Shipment, "date" | "amountMt">[]>;
  createReport(input: Omit<Report, "id" | "createdAt" | "updatedAt">): Promise<unknown>;
  createShipment(input: NewShipment): Promise<unknown>;
}

export interface ImportOutcome {
  created: number;
  shipments: number;
  skipped: ImportSkip[];
  /** Rejected file rows plus anything that failed to save. */
  errors: string[];
  dateFormat?: string;
}

/**
 * Write a previewed import.
 *
 * `confirmedEmpty` must be true when any new final row is at 0.00 MT; without
 * it nothing is written. Cancelling the preview never calls this at all.
 */
export async function runImport(
  parsed: ParseResult,
  store: ImportStore,
  author: Pick<User, "id" | "name">,
  confirmedEmpty: boolean,
): Promise<ImportOutcome> {
  // Read again: the preview may be minutes old. A failed read throws, and is
  // never treated as "no existing records": that would plan every date as new.
  const [reports, shipments] = await Promise.all([
    store.listReports(),
    store.listShipments(),
  ]);
  const plan = planImport(parsed, reports, shipments);

  if (plan.emptySiloDates.length > 0 && !confirmedEmpty) {
    throw new Error(
      "The empty-silo confirmation was not given, so nothing was imported.",
    );
  }

  const outcome: ImportOutcome = {
    created: 0,
    shipments: 0,
    skipped: plan.skipped,
    errors: [...plan.rejected],
    dateFormat: plan.dateFormat,
  };

  for (const row of plan.create) {
    try {
      await store.createReport({
        date: row.date,
        status: row.status,
        data: row.data,
        createdBy: author.id,
        createdByName: author.name,
        updatedByName: author.name,
      });
      outcome.created++;
    } catch (e) {
      // Most likely a report created for this date since the re-read. The
      // unique date refused it, so nothing existing was touched.
      outcome.errors.push(
        `${row.date}: ${e instanceof Error ? e.message : "could not be saved"}`,
      );
      continue;
    }

    const amountMt = row.data.silo.newShipment ?? 0;
    if (amountMt <= 0) continue;
    try {
      await store.createShipment({
        date: row.date,
        amountMt,
        note: "Imported",
        createdBy: author.id,
        createdByName: author.name,
      });
      outcome.shipments++;
    } catch (e) {
      outcome.errors.push(
        `${row.date}: the report imported but its shipment did not — ${e instanceof Error ? e.message : "could not be saved"}`,
      );
    }
  }

  return outcome;
}
