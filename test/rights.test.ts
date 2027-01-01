import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { check } from "../src/check.ts";
import { BexioClient } from "../src/client.ts";
import { Exporter } from "../src/exporter.ts";
import { onlyOwn } from "../src/permissions.ts";
import { Store } from "../src/store.ts";
import { sampleData, startMock } from "./mock-bexio.ts";

async function folder(t: TestContext) {
  const parent = await mkdtemp(join(tmpdir(), "bexio-export-rights-"));
  t.after(() => rm(parent, { recursive: true }));
  return parent;
}

test("says so when bexio does not tell what the user may see", async (t) => {
  const mock = await startMock({ fail: (path) => (path === "/3.0/permissions" ? 403 : undefined) });
  t.after(() => mock.close());
  const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
  assert.equal((await check(client, () => {})).rightsKnown, false);

  const store = await Store.open(join(await folder(t), "out"), "test");
  await new Exporter(client, store, { only: ["users"], pdfs: false, delimiter: ";", log: () => {} }).run();
  assert.match(store.manifest.warnings.join(), /only their own/);
  const verified = spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "verify", store.root], { encoding: "utf8" });
  assert.equal(verified.status, 0);
  assert.match(verified.stderr, /Warning: bexio did not say/);
});

test("a right with an unknown value does not count as full access", async (t) => {
  const data = sampleData();
  data.permissions = {
    kb_invoice: { activation: "enabled", view: "team" },
    contact: { activation: "enabled", show: "all" },
  };
  const mock = await startMock({}, data);
  t.after(() => mock.close());
  const client = new BexioClient({ token: "secret-token", baseUrl: mock.url, waitScale: 0.001 });
  assert.deepEqual([...(await onlyOwn(client))!], ["invoices"]);
});

test("refuses an earlier export that contains a link", async (t) => {
  const parent = await folder(t);
  const out = join(parent, "out");
  await mkdir(join(parent, "elsewhere"));
  await Store.open(out, "test");
  // A junction needs no special rights on Windows.
  await symlink(join(parent, "elsewhere"), join(out, "json"), "junction");
  await assert.rejects(Store.open(out, "test"), /is a link/);
  assert.deepEqual(await readdir(join(parent, "elsewhere")), []);
});
