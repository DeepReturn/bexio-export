import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { BexioClient } from "../src/client.ts";
import { fetchAll } from "../src/paging.ts";

test("a 4.0 list that ignores the page is not exported as copies of its first page", async () => {
  const all = Array.from({ length: 5 }, (_, index) => ({ id: index + 1 }));
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    // Ignores `page`: always the first two of five entries.
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: all.slice(0, 2), paging: { page: 1, item_count: all.length } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const client = new BexioClient({ token: "test", baseUrl: `http://127.0.0.1:${port}`, waitScale: 0.001 });
    await assert.rejects(fetchAll(client, "/4.0/purchase/bills", "page"), /sent the same page twice/);
    assert.equal(requests, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
