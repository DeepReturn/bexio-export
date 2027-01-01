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

/** A 2.0 list that honours limit/offset and announces its length; `afterRequest` may change it between pages. */
async function withOffsetList(
  list: { id: number }[],
  afterRequest: (requests: number) => void,
  run: (client: BexioClient, requests: () => number) => Promise<void>,
  announce = true,
): Promise<void> {
  let requests = 0;
  const server = createServer((request, response) => {
    const params = new URL(request.url ?? "/", "http://localhost").searchParams;
    const offset = Number(params.get("offset") ?? 0);
    const limit = Number(params.get("limit") ?? 500);
    response.setHeader("Content-Type", "application/json");
    if (announce) response.setHeader("X-Total-Count", String(list.length));
    response.end(JSON.stringify(list.slice(offset, offset + limit)));
    afterRequest(++requests);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const client = new BexioClient({ token: "test", baseUrl: `http://127.0.0.1:${port}`, waitScale: 0.001 });
    await run(client, () => requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const entries = (length: number) => Array.from({ length }, (_, index) => ({ id: index + 1 }));

test("an entry deleted between two pages does not leave a silent gap", async () => {
  const list = entries(4001);
  await withOffsetList(
    list,
    // Somebody deletes the first entry after the first page was read.
    (requests) => void (requests === 1 && list.shift()),
    async (client, requests) => {
      const rows = await fetchAll(client, "/2.0/contact", "offset");
      assert.deepEqual(rows, list);
      assert.equal(rows.length, 4000);
      // Page 1, page 2 (total changed), then both pages again.
      assert.equal(requests(), 4);
    },
  );
});

test("a list that keeps changing fails after three attempts", async () => {
  const list = entries(9000);
  await withOffsetList(
    list,
    () => void list.shift(),
    async (client, requests) => {
      await assert.rejects(fetchAll(client, "/2.0/contact", "offset"), /kept changing while it was read, 3 attempts/);
      assert.equal(requests(), 6);
    },
  );
});

test("an unchanged list needs no additional requests, with or without a total", async () => {
  const list = entries(4001);
  await withOffsetList(list, () => {}, async (client, requests) => {
    assert.deepEqual(await fetchAll(client, "/2.0/contact", "offset"), list);
    assert.equal(requests(), 3);
  });
  await withOffsetList(list, () => {}, async (client, requests) => {
    assert.deepEqual(await fetchAll(client, "/2.0/contact", "offset"), list);
    // Without a total only an empty page ends the list.
    assert.equal(requests(), 4);
  }, false);
});
