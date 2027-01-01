import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store, safeName } from "../src/store.ts";

test("a long name in CJK or emoji still fits the 255 bytes a file system allows", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "bexio-export-store-"));
  t.after(() => rm(parent, { recursive: true }));
  const store = await Store.open(join(parent, "out"), "test");
  for (const original of [`${"請求書".repeat(35)}.pdf`, `${"📄".repeat(70)}.pdf`, `${"ä".repeat(119)}.pdf`]) {
    const name = safeName(original);
    // ".partial" is added while writing, so the name itself has to stay below the limit.
    assert.ok(Buffer.byteLength(`${name}.partial`) <= 255, `${Buffer.byteLength(name)} bytes`);
    assert.ok(name.endsWith(".pdf"));
    assert.equal(Buffer.from(name).toString(), name);
    assert.ok(original.startsWith(name.slice(0, -4)));
    await store.write(join("files", name), "content");
    assert.equal(await readFile(join(store.root, "files", name), "utf8"), "content");
  }
  assert.equal(safeName(`${"a".repeat(200)}.pdf`), `${"a".repeat(116)}.pdf`);
  assert.equal(safeName("Rechnung 1.pdf"), "Rechnung 1.pdf");
});

test("cut names stay apart by their id", () => {
  for (const long of ["A".repeat(130), "請求書".repeat(40)]) {
    const names = [1, 2].map((id) => safeName(long, `_${id}_reminder_3`));
    assert.notEqual(names[0], names[1]);
    for (const name of names) {
      assert.ok(name.endsWith("_reminder_3"));
      assert.ok(Buffer.byteLength(`${name}.pdf.partial`) <= 255);
    }
  }
  assert.equal(safeName("RE-00001", "_1"), "RE-00001_1");
});
