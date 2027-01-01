import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../src/csv.ts";

test("a column heading that a spreadsheet would run as a formula gets a leading '", () => {
  const csv = toCsv([{ id: 1, "=HYPERLINK(\"http://x\")": "a", extra: { "@sum": "b", "+41 44 123": "c" } }], ";");
  const [head, row] = csv.replace("\uFEFF", "").split("\r\n");
  assert.equal(head, "id;\"'=HYPERLINK(\"\"http://x\"\")\";extra.@sum;extra.+41 44 123");
  assert.equal(row, "1;a;b;c");
});

test("risky text is guarded and phone numbers stay untouched", () => {
  const csv = toCsv([{ name: "=1+1", phone: "+41 44 123 45 67" }], ";");
  assert.equal(csv, "\uFEFFname;phone\r\n'=1+1;+41 44 123 45 67\r\n");
});
