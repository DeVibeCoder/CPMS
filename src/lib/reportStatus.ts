import type { Report, ReportData, ReportStatus } from "@/types";

/**
 * Report status rules.
 *
 * A finalised report is a record, not a draft: it is what was signed off and
 * what the cement bin card carried forward, so it cannot be edited in place.
 * When the figures turn out to be wrong the way back is to revert it to draft —
 * an explicit, visible act — fix it, and finalise again.
 *
 * Centralised here so the guard on the edit route, the disabled Edit button and
 * the form's own check can never drift apart.
 */

export function isLocked(report: Pick<Report, "status">): boolean {
  return report.status === "final";
}

export function canEdit(report: Pick<Report, "status">): boolean {
  return !isLocked(report);
}

/** Message shown wherever an edit is refused. */
export const LOCKED_MESSAGE =
  "This report is final and cannot be edited. Revert it to draft first if the figures need correcting.";

/**
 * True when finalising this report would sign off an empty silo.
 *
 * The bin card takes a finalised 0.00 MT as the real closing balance. A blank
 * Current Stock field also saves as 0, so a forgotten entry would look exactly
 * like an empty silo. Every route that finalises a report asks for an explicit
 * confirmation when this is true. Drafts move no stock, so they need none.
 */
export function needsEmptySiloConfirmation(
  status: ReportStatus,
  data: Pick<ReportData, "silo">,
): boolean {
  const stock = Number(data.silo?.currentStock);
  return status === "final" && Number.isFinite(stock) && Math.round(stock * 100) === 0;
}

/**
 * What a save should do next: write it, or ask about the empty silo first.
 *
 * `confirmedEmpty` is true only once the person has accepted the confirmation.
 * Cancelling never reaches a save, so nothing is written and a draft stays a
 * draft.
 */
export function saveGate(
  status: ReportStatus,
  data: Pick<ReportData, "silo">,
  confirmedEmpty: boolean,
): "save" | "confirm-empty-silo" {
  return needsEmptySiloConfirmation(status, data) && !confirmedEmpty
    ? "confirm-empty-silo"
    : "save";
}

export const EMPTY_SILO_TITLE = "Confirm the silo is empty";
export const EMPTY_SILO_MESSAGE =
  "The closing silo stock is recorded as 0.00 MT. Please confirm that the silo is physically empty before finalising.";

// -----------------------------------------------------------------------------
// Negative silo figures.
//
// None of these four can be below zero: a silo cannot hold, receive, produce
// from or sell a negative amount. The bin card would quietly mis-handle one: a
// negative production adds stock, and a negative Current Stock is ignored in
// favour of the sum, so Inventory and the Dashboard would disagree with no
// variance to show it. Zero is valid in every field, and -0 counts as zero.
//
// The report form refuses to *finalise* with a negative. A draft may still be
// saved with one so the morning's other figures are not lost, but it cannot be
// finalised until the figure is corrected. CSV import rejects the row outright,
// draft or final, because an imported draft has had nobody look at it.
// -----------------------------------------------------------------------------

/** The silo figures that must not be negative, with the form's labels. */
export const NON_NEGATIVE_SILO_FIELDS = [
  { key: "currentStock", label: "Current Stock" },
  { key: "newShipment", label: "New Shipment" },
  { key: "production", label: "Production" },
  { key: "sales", label: "Sales" },
] as const;

export type SiloFieldKey = (typeof NON_NEGATIVE_SILO_FIELDS)[number]["key"];

/**
 * The silo fields holding a negative number, in report order. A missing or
 * non-numeric value is not negative (other checks deal with it); -0 is zero.
 */
export function negativeSiloFields(
  data: Pick<ReportData, "silo">,
): { key: SiloFieldKey; label: string; value: number }[] {
  return NON_NEGATIVE_SILO_FIELDS.flatMap(({ key, label }) => {
    const value = data.silo?.[key];
    return typeof value === "number" && Number.isFinite(value) && value < 0
      ? [{ key, label, value }]
      : [];
  });
}

/** "Production (-5 MT) and Sales (-1 MT)". */
export function describeNegatives(
  fields: { label: string; value: number }[],
): string {
  const parts = fields.map((f) => `${f.label} (${f.value} MT)`);
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export const NEGATIVE_TITLE = "Negative figures cannot be finalised";
export const negativeMessage = (fields: { label: string; value: number }[]) =>
  `${describeNegatives(fields)} ${fields.length === 1 ? "is" : "are"} below zero. Correct ${fields.length === 1 ? "it" : "them"}, or save the report as a draft for now.`;

// -----------------------------------------------------------------------------
// Duplicating a report.
// -----------------------------------------------------------------------------

/**
 * The new report a duplicate creates: a draft on `newDate` with a deep copy of
 * the source's figures, except New Shipment, which is set to 0.
 *
 * A shipment belongs to the date the cement arrived. Copied onto another date
 * and finalised, it would be counted by the bin card a second time, with no
 * shipment record behind it. The source report is never changed.
 */
export function duplicateReportInput(
  source: Pick<Report, "data">,
  newDate: string,
  author: { id: string; name: string },
): Omit<Report, "id" | "createdAt" | "updatedAt"> {
  const data: ReportData = structuredClone(source.data);
  if (data.silo) data.silo.newShipment = 0;
  return {
    date: newDate,
    status: "draft",
    data,
    createdBy: author.id,
    createdByName: author.name,
    updatedByName: author.name,
  };
}
