import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { check } from "../src/check.ts";
import { BexioClient, FatalError } from "../src/client.ts";
import { Exporter, type ExportOptions } from "../src/exporter.ts";
import { Store } from "../src/store.ts";
import { verify } from "../src/verify.ts";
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
    mock.requests.length = 0;
    const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
    const store = await Store.open(out, "test");
    await new Exporter(client, store, { pdfs: true, delimiter: ";", log: () => {}, ...extra }).run();
    return store.manifest;
  };
  const json = async (name: string) => JSON.parse(await readFile(join(out, "json", `${name}.json`), "utf8")) as Record<string, unknown>[];
  const text = (path: string) => readFile(join(out, path), "utf8");
  return { mock, parent, out, run, json, text };
}

test("exports everything and only ever sends GET", async (t) => {
  const { mock, out, run, json, text } = await setup(t);
  const manifest = await run({ payslipsFrom: `${new Date().getFullYear()}-01` });
  assert.deepEqual(manifest.problems, []);
  assert.equal(manifest.complete, true);
  assert.ok(mock.requests.every((r) => r.method === "GET" && r.authorization === "Bearer secret-token"));

  assert.equal((await json("invoices")).length, 7);
  assert.ok((await json("invoices"))[0]!.positions, "invoices include their lines");
  assert.deepEqual((await json("contacts")).map((c) => c.is_archived), [false, false, false, true]);
  assert.deepEqual((await json("invoice_payments")).map((p) => p.invoice_id), [1]);
  assert.equal((await json("bill_payments")).length, 3);
  assert.equal((await json("order_repetitions"))[0]!.order_id, 1);
  assert.equal((await json("employee_absences"))[0]!.employee_id, "e-1");
  assert.equal((await json("file_usage"))[0]!.document_nr, "LR-1");
  assert.match(await text("csv/journal_readable.csv"), /1;2026-10-05;1020;Bank;3400;Dienstleistungsertrag;Zahlung 1;100\.5;CHF/);
  assert.match(await text("csv/invoices_lines.csv"), /1;RE-00001;/);
  assert.match(await text("documents/invoices/RE-00001_1.pdf"), /^%PDF/);
  assert.match(await text("documents/reminders/RE-00001_1_reminder_9.pdf"), /^%PDF/);
  assert.match(await text(`documents/payslips/Muster_Mia_e-1/${new Date().getFullYear()}-01.pdf`), /^%PDF/);
  assert.match(await text("files/2025/1_Quittung.pdf"), /receipt/);

  const result = await verify(out);
  assert.deepEqual(result.broken, []);
  for (const path of Object.keys(manifest.files)) assert.doesNotMatch(await text(path), /secret-token/);
  assert.doesNotMatch(await text("manifest.json"), /secret-token/);
});

test("reads every page even when the server sends short pages", async (t) => {
  const { run, json } = await setup(t, { maxPage: 2 });
  await run();
  assert.equal((await json("journal")).length, 12);
  assert.equal((await json("invoices")).length, 7);
  assert.equal((await json("bills")).length, 3);
});

test("fails a list that is shorter than bexio announced", async (t) => {
  const { run } = await setup(t, { headers: { "X-Total-Count": "9999" } });
  const manifest = await run({ only: ["journal"] });
  assert.equal(manifest.resources.journal!.status, "failed");
  assert.equal(manifest.complete, false);
});

test("a file name from bexio cannot leave the export folder", async (t) => {
  const { parent, out, run, json } = await setup(t);
  await run({ only: ["files"] });
  assert.deepEqual(await readdir(parent), ["out"]);
  const saved = (await json("files"))[1]!.exported_to as string;
  assert.match(saved, /^files\/2026\/2_[^/]+\.txt$/);
  assert.equal(await readFile(join(out, saved), "utf8"), "hello");
});

test("spreadsheet formulas in names are defused, phone numbers are not", async (t) => {
  const { run, json, text } = await setup(t);
  await run({ only: ["contacts"] });
  const csv = await text("csv/contacts.csv");
  assert.match(csv, /"'=HYPERLINK\(""http/);
  assert.match(csv, /;\+41 31 000 00 00;/);
  assert.equal((await json("contacts"))[1]!.name_1, '=HYPERLINK("http://example.com")', "JSON keeps the original");
});

test("the second run downloads only what changed or is damaged", async (t) => {
  const { mock, out, run } = await setup(t);
  await run();
  mock.data.lists["/2.0/kb_invoice"]![1]!.updated_at = "2026-12-01 09:00:00";
  await truncate(join(out, "documents/invoices/RE-00003_3.pdf"), 3);
  const manifest = await run();
  const downloads = mock.requests.map((r) => r.path).filter((p) => /\/pdf$|\/download$/.test(p)).sort();
  assert.deepEqual(downloads, ["/2.0/kb_invoice/2/pdf", "/2.0/kb_invoice/3/pdf"]);
  assert.equal(manifest.complete, true);
  assert.deepEqual((await verify(out)).broken, []);
});

test("files deleted in bexio stay in the export", async (t) => {
  const { mock, out, run, text } = await setup(t);
  await run();
  mock.data.lists["/2.0/kb_invoice"]!.pop();
  await run();
  const manifest = JSON.parse(await text("manifest.json"));
  assert.equal(manifest.files["documents/invoices/RE-00007_7.pdf"].fromEarlierRun, true);
  assert.deepEqual((await verify(out)).broken, []);
});

test("a missing module is noted, a missing core right is a problem", async (t) => {
  const { run } = await setup(t, { fail: (path) => (/payroll|\/kb_invoice$/.test(path) ? 403 : undefined) });
  const manifest = await run();
  assert.equal(manifest.resources.payroll!.status, "not available");
  assert.equal(manifest.resources.invoices!.status, "failed");
  assert.equal(manifest.complete, false);
  assert.equal(manifest.problems.length, 1);
});

test("one broken PDF is reported and the rest is saved", async (t) => {
  const { run, text } = await setup(t, { fail: (path) => (path === "/2.0/kb_invoice/2/pdf" ? 422 : undefined) });
  const manifest = await run();
  assert.match(manifest.problems.join("\n"), /RE-00002_2\.pdf.*422/);
  assert.equal(manifest.problems.length, 1);
  assert.match(await text("documents/invoices/RE-00003_3.pdf"), /^%PDF/);
});

test("a cut-off file is reported and not saved", async (t) => {
  const data = sampleData();
  data.lists["/3.0/files"]![0]!.size_in_bytes = 999_999;
  const { out, run } = await setup(t, {}, data);
  const manifest = await run({ only: ["files"] });
  assert.match(manifest.problems.join(), /expected 999999 bytes/);
  await assert.rejects(stat(join(out, "files/2025/1_Quittung.pdf")));
});

test("server errors are retried", async (t) => {
  const { run } = await setup(t, { fail: (_path, attempt) => (attempt === 1 ? 503 : undefined) });
  assert.equal((await run()).complete, true);
});

test("waits after a rate limit and carries on", async (t) => {
  const { run } = await setup(t, {
    headers: { "RateLimit-Reset": "1" },
    // Several requests run at once here, and all are rejected together.
    fail: (path, attempt) => (/kb_invoice\/\d$/.test(path) && attempt === 1 ? 429 : undefined),
  });
  assert.equal((await run()).complete, true);
});

test("stops when the rate limit never clears", async (t) => {
  const { mock, run } = await setup(t, { headers: { "RateLimit-Reset": "0" }, fail: () => 429 });
  await assert.rejects(run(), FatalError);
  assert.equal(mock.requests.length, 4);
});

test("an expired token stops the export at once", async (t) => {
  const { mock, run } = await setup(t, { fail: () => 401 });
  await assert.rejects(run(), /token/);
  assert.equal(mock.requests.length, 1);
});

test("a token that expires halfway leaves the earlier tables as they were", async (t) => {
  let expired = false;
  const { mock, run, json } = await setup(t, { fail: (path) => (expired && /kb_invoice\/\d/.test(path) ? 401 : undefined) });
  await run({ only: ["invoices"] });
  expired = true;
  await assert.rejects(run({ only: ["invoices"] }), /rejected the token/);
  assert.ok((await json("invoices"))[0]!.positions, "the invoice lines of the first run are still there");
  assert.ok(mock.requests.filter((r) => /kb_invoice\/\d/.test(r.path)).length <= 4, "no further documents are asked for");
});

test("refuses a folder with other content or another company", async (t) => {
  const { mock, parent, run } = await setup(t);
  await writeFile(join(parent, "photo.jpg"), "x");
  await assert.rejects(Store.open(parent, "test"), /not empty/);
  await run({ only: ["users"] });
  mock.data.lists["/2.0/company_profile"]![0]!.name = "Andere AG";
  await assert.rejects(run(), /Muster GmbH.*Andere AG/);
});

test("a lost connection stops the export instead of failing every document", async (t) => {
  let down = false;
  const { mock, run } = await setup(t, { down: () => down, fail: (path) => ((down ||= path === "/2.0/kb_invoice/1"), undefined) });
  await assert.rejects(run({ only: ["invoices"] }), /internet connection/);
  // The first document still arrives, and the four running after it fail. The other two are never asked for.
  assert.ok(new Set(mock.requests.map((r) => r.path).filter((p) => /kb_invoice\/\d/.test(p))).size <= 5);
});

test("one unreachable document does not stop the export", async (t) => {
  const { run } = await setup(t, { down: (path) => path === "/2.0/kb_invoice/2/pdf" });
  const manifest = await run({ only: ["invoices"] });
  assert.equal(manifest.problems.length, 1);
  assert.match(manifest.problems[0]!, /RE-00002_2\.pdf.*could not be reached/);
});

test("areas left out by --only are recorded as skipped", async (t) => {
  const { run } = await setup(t);
  const manifest = await run({ only: ["users"] });
  assert.equal(manifest.resources.users!.status, "ok");
  assert.equal(manifest.resources.invoices!.status, "skipped");
});

test("a user who only sees their own entries does not get a complete export", async (t) => {
  const data = sampleData();
  data.permissions = {
    kb_invoice: { activation: "enabled", edit: "own", view: "own" },
    contact: { activation: "enabled", edit: "own", show: "own" },
    project: { activation: "disabled", edit: "own", view: "own" },
  };
  const { mock, run, json } = await setup(t, {}, data);
  const manifest = await run();
  assert.equal(manifest.complete, false);
  assert.deepEqual(manifest.problems.map((p) => p.split(":")[0]), ["contacts", "invoices"]);
  assert.equal((await json("invoices")).length, 7, "what can be seen is still saved");

  const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
  const limited: string[] = [];
  const { blocked } = await check(client, (name, access) => { if (access === "only own entries") limited.push(name); });
  assert.deepEqual([limited.sort(), blocked], [["contacts", "invoices"], 2]);
});

test("progress counts up to the total", async (t) => {
  const { run } = await setup(t);
  const seen: string[] = [];
  await run({ only: ["invoices"], onProgress: (what, done, total) => seen.push(`${what} ${done}/${total}`) });
  assert.ok(seen.includes("invoices 7/7"));
  assert.ok(seen.includes("invoices PDFs 7/7"));
});

test("check tells missing modules from missing core rights and reads one entry per area", async (t) => {
  const { mock } = await setup(t, { fail: (path) => (/payroll|kb_invoice/.test(path) ? 403 : undefined) });
  const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
  const seen: Record<string, string> = {};
  const result = await check(client, (name, access) => (seen[name] = access));
  assert.deepEqual(result, { company: "Muster GmbH", blocked: 1, rightsKnown: true });
  assert.equal(seen.payroll, "not available");
  assert.equal(seen.invoices, "failed");
  assert.equal(seen.contacts, "ok");
  assert.equal(new Set(mock.requests.map((r) => r.path)).size, mock.requests.length);
});

test("the token is never sent over plain http to another host", () => {
  assert.throws(() => new BexioClient({ token: "x", baseUrl: "http://example.com" }), /https/);
});

test("command line: exit codes, verify and private file rights", async (t) => {
  const { mock, out } = await setup(t);
  const cli = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const { BEXIO_TOKEN: _token, ...clean } = process.env;
      const child = spawn(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args], {
        env: { ...clean, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", (code) => resolve({ code, output }));
    });
  const env = { BEXIO_TOKEN: "secret-token", BEXIO_API_URL: mock.url };

  assert.match((await cli(["--out", out])).output, /No token/);
  assert.match((await cli(["--only", "invoice", "--out", out], env)).output, /does not know "invoice"\. Similar names: invoices\./);
  assert.match((await cli(["--outt", out], env)).output, /^Unknown option "--outt"\. Run the same command with --help/);
  const first = await cli(["--out", out], env);
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /✓ invoices: 7/);
  assert.match(first.output, /Payslips are NOT saved/);
  const checked = await cli(["check"], env);
  assert.equal(checked.code, 0, checked.output);
  assert.match(checked.output, /belongs to "Muster GmbH"\. Nothing was saved/);
  if (process.platform !== "win32") {
    assert.equal((await stat(out)).mode & 0o777, 0o700);
    assert.equal((await stat(join(out, "json/contacts.json"))).mode & 0o777, 0o600);
  }
  assert.equal((await cli(["verify", out])).code, 0);

  // A file name can come from whoever sent the file.
  mock.data.lists["/3.0/files"]!.push({ id: 3, name: "a\u001b]0;title\u0007\u001b[2J\nb.pdf", size_in_bytes: 999, created_at: "2026-01-01" });
  const hostile = await cli(["--out", out], env);
  assert.equal(hostile.code, 2);
  assert.match(hostile.output, /file 3 \(a\?]0;title\?\?\[2J\?b\.pdf\)/);
  assert.equal((await cli(["verify", out])).code, 2);
  mock.data.lists["/2.0/company_profile"]![0]!.name = "Muster\u001b[2J GmbH";
  assert.match((await cli(["check"], env)).output, /belongs to "Muster\?\[2J GmbH"/);
  mock.data.lists["/2.0/company_profile"]![0]!.name = "Muster GmbH";
  await writeFile(join(out, "json/invoices.json"), "[]");
  const broken = await cli(["verify", out]);
  assert.equal(broken.code, 2);
  assert.match(broken.output, /json\/invoices\.json: changed/);
});
