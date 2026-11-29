// =============================================================================
// Empty-silo safeguards: the finalisation gate and CSV stock validation.
//
//   npm run test:safeguards
//
// Offline, synthetic fixtures only. The CSV code imports the app's `@/` alias,
// so a resolve hook maps it onto src/ and Node runs the same TypeScript the app
// bundles. The dialogs themselves are React and are not exercised here: these
// tests cover the decisions the form and the importer act on.
// =============================================================================
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const base = resolve(SRC, specifier.slice(2));
      const file = [".ts", ".tsx", "/index.ts"]
        .map((ext) => base + ext)
        .find((f) => existsSync(f));
      if (file) return next(pathToFileURL(file).href, context);
    }
    return next(specifier, context);
  },
});

const { needsEmptySiloConfirmation, saveGate, EMPTY_SILO_MESSAGE } = await import(
  "../src/lib/reportStatus.ts"
);
const { CSV_HEADERS, parseReportsCsv, reportsToCsv } = await import(
  "../src/lib/reportCsv.ts"
);
const { emptyReportData } = await import("../src/lib/calculations.ts");

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (e) {
    failures.push({ name, message: e.message });
    console.log(`  FAIL  ${name}`);
  }
}

const silo = (currentStock) => ({ silo: { currentStock, production: 0, sales: 0 } });

console.log("\nFinalisation gate");

test("finalising at 0.00 MT asks for confirmation", () => {
  assert.equal(needsEmptySiloConfirmation("final", silo(0)), true);
  assert.equal(saveGate("final", silo(0), false), "confirm-empty-silo");
});

test("a value that shows as 0.00 also asks", () => {
  assert.equal(needsEmptySiloConfirmation("final", silo(0.004)), true);
  assert.equal(needsEmptySiloConfirmation("final", silo(-0)), true);
});

test("confirming lets a genuine zero be finalised", () => {
  assert.equal(saveGate("final", silo(0), true), "save");
});

test("cancelling writes nothing, so a draft stays a draft", () => {
  // The form's save path, reduced to its decision: a write happens only on
  // "save". Cancelling the dialog never calls save again.
  const stored = { status: "draft", data: silo(0) };
  const attempt = (status, confirmed) => {
    if (saveGate(status, stored.data, confirmed) === "save") stored.status = status;
  };
  attempt("final", false); // dialog opens; the person cancels
  assert.equal(stored.status, "draft");
  attempt("final", true); // the person confirms
  assert.equal(stored.status, "final");
});

test("a draft at zero, and a final with stock, need no confirmation", () => {
  assert.equal(saveGate("draft", silo(0), false), "save");
  assert.equal(saveGate("final", silo(0.01), false), "save");
  assert.equal(saveGate("final", silo(1234.56), false), "save");
});

test("the message asks for physical confirmation", () => {
  assert.match(EMPTY_SILO_MESSAGE, /0\.00 MT/);
  assert.match(EMPTY_SILO_MESSAGE, /physically empty/);
});

console.log("\nCSV closing stock");

const STOCK = "Silo Current Stock MT";
/** One-row CSV built from the real headers, every cell 0 unless overridden. */
const csv = (cells, { headers = CSV_HEADERS } = {}) => {
  const values = headers.map((h) => {
    if (h in cells) return cells[h];
    if (h === "Date (YYYY-MM-DD)") return "2026-07-01";
    if (h === "Status (draft/final)") return "final";
    if (h.startsWith("Weather") || h === "Remarks") return "";
    return "0";
  });
  return [headers.join(","), values.join(",")].join("\n");
};

test("a blank stock cell is rejected with a useful message", () => {
  const { rows, errors } = parseReportsCsv(csv({ [STOCK]: "" }));
  assert.equal(rows.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Line 2 \(2026-07-01\)/);
  assert.match(errors[0], /Silo Current Stock MT" is blank/);
  assert.match(errors[0], /or 0 if the silo is empty/);
});

test("a blank stock cell is rejected on a draft row too", () => {
  const { rows } = parseReportsCsv(
    csv({ [STOCK]: "  ", "Status (draft/final)": "draft" }),
  );
  assert.equal(rows.length, 0);
});

test("a missing stock column rejects the row rather than defaulting to 0", () => {
  const headers = CSV_HEADERS.filter((h) => h !== STOCK);
  const { rows, errors } = parseReportsCsv(csv({}, { headers }));
  assert.equal(rows.length, 0);
  assert.match(errors[0], /is blank/);
});

test("a non-numeric stock cell is rejected", () => {
  const { rows, errors } = parseReportsCsv(csv({ [STOCK]: "empty" }));
  assert.equal(rows.length, 0);
  assert.match(errors[0], /"empty", which is not a number/);
});

test("an explicit 0 is accepted as 0", () => {
  const { rows, errors } = parseReportsCsv(csv({ [STOCK]: "0" }));
  assert.deepEqual(errors, []);
  assert.equal(rows[0].data.silo.currentStock, 0);
  assert.equal(needsEmptySiloConfirmation(rows[0].status, rows[0].data), true);
});

test("0.00 and a thousands-separated figure are accepted", () => {
  assert.equal(parseReportsCsv(csv({ [STOCK]: "0.00" })).rows[0].data.silo.currentStock, 0);
  assert.equal(
    parseReportsCsv(csv({ [STOCK]: '"1,234.56"' })).rows[0].data.silo.currentStock,
    1234.56,
  );
});

test("one bad row does not stop the others", () => {
  const text = [
    CSV_HEADERS.join(","),
    csv({ [STOCK]: "" }).split("\n")[1],
    csv({ [STOCK]: "500", "Date (YYYY-MM-DD)": "2026-07-02" }).split("\n")[1],
  ].join("\n");
  const { rows, errors } = parseReportsCsv(text);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].date, "2026-07-02");
  assert.equal(errors.length, 1);
});

test("an export round-trips, zero stock included", () => {
  const data = emptyReportData();
  data.silo.currentStock = 0;
  const text = reportsToCsv([{ id: "x", date: "2026-07-01", status: "final", data }]);
  const { rows, errors } = parseReportsCsv(text);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].data.silo.currentStock, 0);
});

console.log("\nCSV import: create only, never overwrite");

const { planImport, runImport, SKIP_FINAL, SKIP_DRAFT } = await import(
  "../src/lib/importPlan.ts"
);

/** A CSV of several rows: [date, status, stock, newShipment]. */
const fileOf = (...rows) =>
  [
    CSV_HEADERS.join(","),
    ...rows.map(([date, status, stock, ship = "0"]) =>
      csv({
        "Date (YYYY-MM-DD)": date,
        "Status (draft/final)": status,
        [STOCK]: stock,
        "Silo New Shipment MT": ship,
      }).split("\n")[1],
    ),
  ].join("\n");

/**
 * An in-memory store recording every write. Any call outside the import's
 * create-only contract (updates, the replacing saveShipment, deletes) throws.
 */
function fakeStore({ reports = [], shipments = [] } = {}) {
  const state = { reports: [...reports], shipments: [...shipments], writes: [] };
  const allowed = {
    listReports: async () => state.reports.map((r) => ({ ...r })),
    listShipments: async () => state.shipments.map((s) => ({ ...s })),
    createReport: async (input) => {
      if (state.reports.some((r) => r.date === input.date)) {
        throw new Error("A report already exists for that date.");
      }
      state.writes.push(["createReport", input.date]);
      state.reports.push({ date: input.date, status: input.status, data: input.data });
    },
    createShipment: async (input) => {
      if (state.shipments.some((s) => s.date === input.date)) {
        throw new Error("A shipment already exists for that date.");
      }
      state.writes.push(["createShipment", input.date, input.amountMt]);
      state.shipments.push({ date: input.date, amountMt: input.amountMt });
    },
  };
  const store = new Proxy(allowed, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === "string") {
        return () => {
          throw new Error(`import called forbidden method ${key}`);
        };
      }
      return undefined;
    },
  });
  return { store, state };
}
const author = { id: "u1", name: "Tester" };
const finalReport = { date: "2026-07-01", status: "final", data: silo(500) };
const draftReport = { date: "2026-07-02", status: "draft", data: silo(400) };
const existingShipment = { date: "2026-07-03", amountMt: 8250 };
const existing = () => ({
  reports: [structuredClone(finalReport), structuredClone(draftReport)],
  shipments: [{ ...existingShipment }],
});

const atest = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (e) {
    failures.push({ name, message: e.message });
    console.log(`  FAIL  ${name}`);
  }
};

await atest("an existing final report is skipped and left unchanged", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-01", "final", "999"]));
  const plan = planImport(parsed, state.reports, state.shipments);
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.skipped, [{ date: "2026-07-01", reason: SKIP_FINAL }]);
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 0);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.reports[0], finalReport);
});

await atest("an existing draft report is skipped too, with its own reason", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-02", "final", "350"]));
  const out = await runImport(parsed, store, author, false);
  assert.deepEqual(out.skipped, [{ date: "2026-07-02", reason: SKIP_DRAFT }]);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.reports[1], draftReport);
});

await atest("a row that would add a shipment where one exists is skipped whole", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-03", "final", "10000", "9999"]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.skipped.length, 1);
  assert.match(out.skipped[0].reason, /8,250 MT is already recorded/);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.shipments, [existingShipment]);
});

await atest("a new report on a date with a shipment, and no shipment of its own, is created", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-03", "final", "10000", "0"]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 1);
  assert.equal(out.shipments, 0);
  assert.deepEqual(state.writes, [["createReport", "2026-07-03"]]);
  assert.deepEqual(state.shipments, [existingShipment]);
});

await atest("a new date is created, with its shipment", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", "800", "1000"]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 1);
  assert.equal(out.shipments, 1);
  assert.deepEqual(state.writes, [
    ["createReport", "2026-07-10"],
    ["createShipment", "2026-07-10", 1000],
  ]);
});

await atest("duplicate dates in the file reject every row for that date", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(
    fileOf(["2026-07-10", "final", "800"], ["2026-07-11", "final", "700"], ["2026-07-10", "final", "900"]),
  );
  assert.deepEqual(parsed.rows.map((r) => r.date), ["2026-07-11"]);
  assert.equal(parsed.errors.length, 2);
  assert.ok(parsed.errors.every((e) => /2026-07-10 appears more than once/.test(e)));
  const out = await runImport(parsed, store, author, false);
  assert.deepEqual(state.writes, [["createReport", "2026-07-11"]]);
  assert.equal(out.errors.length, 2);
});

await atest("explicit zero stock needs the empty-silo confirmation before any write", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(
    fileOf(["2026-07-10", "final", "0"], ["2026-07-11", "final", "700"]),
  );
  const plan = planImport(parsed, [], []);
  assert.deepEqual(plan.emptySiloDates, ["2026-07-10"]);
  await assert.rejects(runImport(parsed, store, author, false), /confirmation was not given/);
  assert.deepEqual(state.writes, []);
  const out = await runImport(parsed, store, author, true);
  assert.equal(out.created, 2);
  assert.equal(state.reports.find((r) => r.date === "2026-07-10").data.silo.currentStock, 0);
});

await atest("a draft row at zero needs no confirmation", async () => {
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "draft", "0"]));
  assert.deepEqual(planImport(parsed, [], []).emptySiloDates, []);
});

await atest("blank stock is rejected and never written", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", ""]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 0);
  assert.match(out.errors[0], /is blank/);
  assert.deepEqual(state.writes, []);
});

await atest("a mixed file creates only the new, valid rows", async () => {
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(
    fileOf(
      ["2026-07-01", "final", "999"], // existing final
      ["2026-07-02", "draft", "1"], // existing draft
      ["2026-07-03", "final", "1", "5"], // existing shipment
      ["2026-07-04", "final", ""], // blank stock
      ["2026-07-05", "final", "650"], // new
      ["2026-07-06", "final", "600", "200"], // new final, with shipment
      ["2026-07-07", "final", "1"], // duplicated
      ["2026-07-07", "final", "2"],
    ),
  );
  const plan = planImport(parsed, state.reports, state.shipments);
  assert.deepEqual(plan.create.map((r) => r.date), ["2026-07-05", "2026-07-06"]);
  assert.deepEqual(plan.skipped.map((s) => s.date), ["2026-07-01", "2026-07-02", "2026-07-03"]);
  assert.equal(plan.rejected.length, 3); // blank + both 07-07 lines
  const before = structuredClone(existing());
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 2);
  assert.equal(out.shipments, 1);
  assert.deepEqual(state.writes, [
    ["createReport", "2026-07-05"],
    ["createReport", "2026-07-06"],
    ["createShipment", "2026-07-06", 200],
  ]);
  assert.deepEqual(state.reports.slice(0, 2), before.reports);
  assert.deepEqual(state.shipments[0], before.shipments[0]);
});

await atest("cancelling after the preview writes nothing", async () => {
  // The preview is parse + read + plan. Cancelling discards it without ever
  // calling runImport, so the store must have seen reads only.
  const { store, state } = fakeStore(existing());
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", "0"], ["2026-07-11", "final", "5"]));
  const plan = planImport(parsed, await store.listReports(), await store.listShipments());
  assert.equal(plan.create.length, 2);
  // … the person presses "Cancel import" …
  assert.deepEqual(state.writes, []);
  assert.equal(state.reports.length, 2);
  assert.equal(state.shipments.length, 1);
});

await atest("a report entered after the preview is skipped at import time", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", "800"]));
  assert.equal(planImport(parsed, [], []).create.length, 1); // preview said "new"
  state.reports.push({ date: "2026-07-10", status: "draft", data: silo(1) });
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 0);
  assert.deepEqual(out.skipped, [{ date: "2026-07-10", reason: SKIP_DRAFT }]);
  assert.deepEqual(state.writes, []);
});

await atest("a failed read stops the import instead of planning every date as new", async () => {
  const writes = [];
  const failing = {
    listReports: async () => {
      throw new Error("Could not load reports.");
    },
    listShipments: async () => [],
    createReport: async () => writes.push("createReport"),
    createShipment: async () => writes.push("createShipment"),
  };
  const parsed = parseReportsCsv(fileOf(["2026-07-01", "final", "999"]));
  await assert.rejects(runImport(parsed, failing, author, false), /Could not load reports/);
  assert.deepEqual(writes, []);
});

await atest("a database refusal is reported and its shipment is not written", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", "800", "1000"]));
  const racing = {
    ...Object.fromEntries(["listReports", "listShipments", "createShipment"].map((k) => [k, store[k]])),
    createReport: async () => {
      throw new Error("A report already exists for that date.");
    },
  };
  const out = await runImport(parsed, racing, author, false);
  assert.equal(out.created, 0);
  assert.match(out.errors[0], /already exists/);
  assert.deepEqual(state.writes, []);
});

console.log("\nCSV import: draft rows with a shipment");

await atest("a draft row with a positive shipment is rejected whole", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "draft", "800", "1200"]));
  assert.equal(parsed.rows.length, 1); // the parser accepts it; the plan refuses it
  const plan = planImport(parsed, [], []);
  assert.deepEqual(plan.create, []);
  assert.equal(plan.rejected.length, 1);
  assert.match(plan.rejected[0], /^Line 2 \(2026-07-10\)/);
  assert.match(plan.rejected[0], /draft row has a New Shipment of 1,200 MT/);
  assert.match(plan.rejected[0], /Log the shipment on the Inventory page, or import the report as final/);
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 0);
  assert.equal(out.shipments, 0);
  assert.deepEqual(state.writes, []);
});

await atest("a final row with a positive shipment still imports both", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "final", "800", "1200"]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 1);
  assert.equal(out.shipments, 1);
  assert.deepEqual(state.writes, [
    ["createReport", "2026-07-10"],
    ["createShipment", "2026-07-10", 1200],
  ]);
});

await atest("a draft row with no shipment still imports", async () => {
  const { store, state } = fakeStore();
  const parsed = parseReportsCsv(fileOf(["2026-07-10", "draft", "800", "0"]));
  const out = await runImport(parsed, store, author, false);
  assert.equal(out.created, 1);
  assert.deepEqual(state.writes, [["createReport", "2026-07-10"]]);
});

console.log("\nNegative silo figures");

const {
  negativeSiloFields,
  negativeMessage,
  NON_NEGATIVE_SILO_FIELDS,
  duplicateReportInput,
} = await import("../src/lib/reportStatus.ts");

const siloOf = (over) => ({
  silo: { currentStock: 100, newShipment: 0, production: 10, sales: 5, ...over },
});
const COLUMN = {
  currentStock: "Silo Current Stock MT",
  newShipment: "Silo New Shipment MT",
  production: "Silo Production MT",
  sales: "Silo Sales MT",
};

test("a negative in each of the four fields is caught and named", () => {
  for (const { key, label } of NON_NEGATIVE_SILO_FIELDS) {
    const found = negativeSiloFields(siloOf({ [key]: -5 }));
    assert.deepEqual(found, [{ key, label, value: -5 }], key);
    assert.match(negativeMessage(found), new RegExp(`^${label} \\(-5 MT\\) is below zero`), key);
  }
});

test("several negatives are all named", () => {
  const found = negativeSiloFields(siloOf({ production: -2, sales: -1 }));
  assert.equal(
    negativeMessage(found),
    "Production (-2 MT) and Sales (-1 MT) are below zero. Correct them, or save the report as a draft for now.",
  );
});

test("zero and positive values are valid", () => {
  assert.deepEqual(negativeSiloFields(siloOf({})), []);
  assert.deepEqual(
    negativeSiloFields(siloOf({ currentStock: 0, newShipment: 0, production: 0, sales: 0 })),
    [],
  );
});

test("-0 counts as zero", () => {
  assert.deepEqual(
    negativeSiloFields(siloOf({ currentStock: -0, newShipment: -0, production: -0, sales: -0 })),
    [],
  );
});

test("-0.001 is negative", () => {
  for (const { key } of NON_NEGATIVE_SILO_FIELDS) {
    assert.equal(negativeSiloFields(siloOf({ [key]: -0.001 })).length, 1, key);
  }
});

test("a missing New Shipment or missing silo is not negative", () => {
  assert.deepEqual(negativeSiloFields({ silo: { currentStock: 5, production: 1, sales: 1 } }), []);
  assert.deepEqual(negativeSiloFields({}), []);
});

test("a negative stock is caught before it could pass as an empty silo", () => {
  // -0.001 rounds to 0.00, which on its own would ask the empty-silo
  // question; the negative check runs first in the form and blocks it.
  const data = siloOf({ currentStock: -0.001 });
  assert.equal(negativeSiloFields(data).length, 1);
  assert.equal(needsEmptySiloConfirmation("final", data), true);
});

test("CSV rejects a negative in each silo column, with line and column", () => {
  for (const [key, header] of Object.entries(COLUMN)) {
    // Stock is set to a valid 100 first; for the stock column itself the
    // second key overrides it with -5.
    const { rows, errors } = parseReportsCsv(csv({ [STOCK]: "100", [header]: "-5" }));
    assert.equal(rows.length, 0, key);
    assert.equal(errors.length, 1, key);
    assert.match(errors[0], /^Line 2 \(2026-07-01\)/, key);
    assert.match(errors[0], new RegExp(`"${header}" is -5`), key);
    assert.match(errors[0], /cannot be below zero/, key);
  }
});

test("CSV rejects negatives on draft rows too", () => {
  const { rows } = parseReportsCsv(
    csv({ [STOCK]: "100", "Silo Production MT": "-1", "Status (draft/final)": "draft" }),
  );
  assert.equal(rows.length, 0);
});

test("CSV accepts -0, 0 and positives, and rejects -0.001", () => {
  const ok = parseReportsCsv(csv({ [STOCK]: "-0", "Silo Sales MT": "0", "Silo Production MT": "12.5" }));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.rows.length, 1);
  const bad = parseReportsCsv(csv({ [STOCK]: "100", "Silo Sales MT": "-0.001" }));
  assert.equal(bad.rows.length, 0);
  assert.match(bad.errors[0], /"Silo Sales MT" is -0\.001/);
});

test("CSV keeps the zero-stock rule alongside the negative rule", () => {
  const { rows } = parseReportsCsv(csv({ [STOCK]: "0" }));
  assert.equal(rows.length, 1);
  assert.equal(needsEmptySiloConfirmation(rows[0].status, rows[0].data), true);
});

console.log("\nDuplicating a report");

const sourceReport = () => {
  const data = emptyReportData();
  data.silo = { currentStock: 4321.5, newShipment: 6000, production: 210.25, sales: 199.75 };
  data.bags50kg.godown = 340;
  data.notes = "Source remarks";
  data.weather = { morning: "sunny" };
  return {
    id: "src",
    date: "2026-07-01",
    status: "final",
    data,
    createdBy: "orig",
    createdByName: "Original Author",
    createdAt: "2026-07-01T08:00:00Z",
    updatedAt: "2026-07-01T09:00:00Z",
  };
};

test("the duplicate clears only New Shipment", () => {
  const source = sourceReport();
  const copy = duplicateReportInput(source, "2026-07-02", author);
  assert.equal(copy.data.silo.newShipment, 0);
  const expected = structuredClone(source.data);
  expected.silo.newShipment = 0;
  assert.deepEqual(copy.data, expected);
});

test("the source report is unchanged, and the copy shares nothing with it", () => {
  const source = sourceReport();
  const before = structuredClone(source);
  const copy = duplicateReportInput(source, "2026-07-02", author);
  assert.deepEqual(source, before);
  copy.data.silo.production = 1;
  copy.data.bags50kg.godown = 1;
  assert.deepEqual(source, before);
});

test("the duplicate is a draft on the new date, by the person duplicating", () => {
  const copy = duplicateReportInput(sourceReport(), "2026-07-02", author);
  assert.equal(copy.status, "draft");
  assert.equal(copy.date, "2026-07-02");
  assert.equal(copy.createdBy, "u1");
  assert.equal(copy.createdByName, "Tester");
  assert.equal(copy.updatedByName, "Tester");
  assert.equal("id" in copy, false);
});

test("a duplicate with no shipment, or no silo at all, is safe", () => {
  const noShip = sourceReport();
  delete noShip.data.silo.newShipment;
  assert.equal(duplicateReportInput(noShip, "2026-07-02", author).data.silo.newShipment, 0);
  const noSilo = sourceReport();
  delete noSilo.data.silo;
  const copy = duplicateReportInput(noSilo, "2026-07-02", author);
  assert.equal(copy.data.silo, undefined);
  assert.equal(copy.data.notes, "Source remarks");
});

console.log(`\n${passed} passed, ${failures.length} failed\n`);
for (const f of failures) console.log(`FAIL ${f.name}\n     ${f.message}\n`);
if (failures.length) process.exitCode = 1;
