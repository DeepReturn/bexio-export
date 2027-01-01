import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BexioClient } from "../src/client.ts";
import { Exporter, type ExportOptions } from "../src/exporter.ts";
import { Store } from "../src/store.ts";
import { type MockOptions, sampleData, startMock } from "./mock-bexio.ts";

async function setup(t: TestContext, options: MockOptions = {}, data = sampleData()) {
  const mock = await startMock(options, data);
  const parent = await mkdtemp(join(tmpdir(), "bexio-export-test-"));
  const out = join(parent, "out");
  t.after(async () => {
    await mock.close();
    await rm(parent, { recursive: true });
  });
  const run = async (extra: Partial<ExportOptions> = {}) => {
    const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
    const store = await Store.open(out, "test");
    await new Exporter(client, store, { pdfs: true, delimiter: ";", log: () => {}, ...extra }).run();
    return store.manifest;
  };
  const exists = (path: string) => access(join(out, path)).then(() => true, () => false);
  return { mock, out, run, exists };
}

const lastYear = new Date().getFullYear() - 1;
function withLastYear() {
  const data = sampleData();
  data.lists["/3.0/accounting/calendar_years"]!.push({ id: 2, start: `${lastYear}-01-01` });
  return data;
}

test("--only payroll still exports the absences of earlier years", async (t) => {
  const { out, run, exists } = await setup(t, {}, withLastYear());
  const manifest = await run({ only: ["payroll"] });
  assert.deepEqual(manifest.problems, []);
  const absences = JSON.parse(await readFile(join(out, "json", "employee_absences.json"), "utf8")) as { year: number }[];
  assert.ok(absences.some((row) => row.year === lastYear));
  assert.equal(manifest.resources.calendar_years?.status, "skipped");
  assert.equal(await exists("json/calendar_years.json"), false);
});

test("--only payroll reports a problem when the years cannot be loaded", async (t) => {
  const { run } = await setup(t, { fail: (path) => (path === "/3.0/accounting/calendar_years" ? 404 : undefined) }, withLastYear());
  const manifest = await run({ only: ["payroll"] });
  assert.equal(manifest.complete, false);
  assert.equal(manifest.resources.payroll?.status, "failed");
  assert.ok(manifest.problems.some((problem) => problem.includes("calendar_years")));
});

test("--only journal still writes the readable journal", async (t) => {
  const { out, run, exists } = await setup(t);
  const manifest = await run({ only: ["journal"] });
  assert.deepEqual(manifest.problems, []);
  const readable = await readFile(join(out, "csv", "journal_readable.csv"), "utf8");
  assert.match(readable, /CHF/);
  assert.equal(manifest.resources.accounts?.status, "skipped");
  assert.equal(manifest.resources.currencies?.status, "skipped");
  assert.equal(await exists("csv/accounts.csv"), false);
  assert.equal(await exists("json/currencies.json"), false);
});

test("--only journal reports a problem when the accounts cannot be loaded", async (t) => {
  const { run, exists } = await setup(t, { fail: (path) => (path === "/2.0/accounts" ? 404 : undefined) });
  const manifest = await run({ only: ["journal"] });
  assert.equal(manifest.complete, false);
  assert.ok(manifest.problems.some((problem) => problem.includes("accounts")));
  assert.equal(await exists("csv/journal_readable.csv"), false);
});

test("a needed list that already failed is not asked for again", async (t) => {
  const { mock, run } = await setup(t, { fail: (path) => (path === "/3.0/accounting/calendar_years" ? 404 : undefined) });
  const manifest = await run();
  assert.equal(mock.requests.filter((request) => request.path === "/3.0/accounting/calendar_years").length, 1);
  assert.equal(manifest.problems.length, 1);
});

test("two invoices with the same long number both keep their PDF", async (t) => {
  const data = sampleData();
  for (const invoice of data.lists["/2.0/kb_invoice"]!) invoice.document_nr = "A".repeat(130);
  const { run } = await setup(t, {}, data);
  const manifest = await run({ only: ["invoices"] });
  assert.equal(Object.keys(manifest.files).filter((path) => path.startsWith("documents/invoices/")).length, 7);
});
