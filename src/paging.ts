import type { BexioClient, Json, Query, Row } from "./client.ts";

/**
 * How a list endpoint is paged:
 * - offset: limit/offset, bare array (2.0 and 3.0 endpoints)
 * - page: page/limit, { data, paging } (4.0 purchase endpoints)
 * - payments: page/per-page, bare array (4.0 banking payments)
 * - none: everything in one answer
 */
export type Paging = "offset" | "page" | "payments" | "none";

const MAX_LIMIT = 2000;
/** bexio's default page size. */
const DEFAULT_LIMIT = 500;

export async function fetchAll(
  client: BexioClient,
  path: string,
  paging: Paging,
  query: Query = {},
  /** Trust a short page to be the last one. Saves a request where lists are always small. */
  small = false,
): Promise<Row[]> {
  switch (paging) {
    case "offset":
      return fetchByOffset(client, path, query, small);
    case "page":
      return fetchEnvelope(client, path, query);
    case "payments":
      return fetchPayments(client, path, query);
    case "none":
      return toRows((await client.getJson(path, query)).body, path);
  }
}

/** Only the first entry, to find out whether a list can be read at all. */
export async function fetchFirst(client: BexioClient, path: string, paging: Paging): Promise<Row[]> {
  const query: Record<Paging, Query> = {
    offset: { limit: 1 },
    page: { limit: 1 },
    payments: { "per-page": 1 },
    none: {},
  };
  return toRows((await client.getJson(path, query[paging])).body, path);
}

/** How often a list is read from the start when it changes while it is being read. */
const MAX_ATTEMPTS = 3;

async function fetchByOffset(client: BexioClient, path: string, query: Query, small: boolean): Promise<Row[]> {
  for (let attempt = 1; ; attempt++) {
    const rows = await fetchByOffsetOnce(client, path, query, small);
    if (rows !== undefined) return rows;
    if (attempt >= MAX_ATTEMPTS) {
      throw new Error(`${path} kept changing while it was read, ${MAX_ATTEMPTS} attempts`);
    }
  }
}

/** Undefined when the announced total changed between two pages: entries have moved, so some were skipped or doubled. */
async function fetchByOffsetOnce(client: BexioClient, path: string, query: Query, small: boolean): Promise<Row[] | undefined> {
  const rows: Row[] = [];
  let previous = "";
  let total: number | undefined;
  for (;;) {
    const { body, headers } = await client.getJson(path, { ...query, limit: MAX_LIMIT, offset: rows.length });
    const batch = toRows(body, path);
    const text = JSON.stringify(batch);
    const announced = totalCount(headers);
    if (announced !== undefined && total !== undefined && announced !== total) return undefined;
    // An endpoint that ignores the offset would send the same page forever.
    if (batch.length === 0 || text === previous) break;
    previous = text;
    rows.push(...batch);
    total = announced ?? total;
    if (total === undefined ? small && batch.length < DEFAULT_LIMIT : rows.length >= total) break;
  }
  checkCount(path, rows.length, total);
  return rows;
}

async function fetchEnvelope(client: BexioClient, path: string, query: Query): Promise<Row[]> {
  const rows: Row[] = [];
  // Leave the page out of the first request, so that the API says where its numbering starts.
  let page: number | undefined;
  let previous = "";
  for (;;) {
    const { body } = await client.getJson(path, { ...query, limit: DEFAULT_LIMIT, ...(page === undefined ? {} : { page }) });
    const paging = isRow(body) && isRow(body.paging) ? body.paging : undefined;
    const batch = toRows(body, path);
    const text = JSON.stringify(batch);
    // An endpoint that ignores the page would otherwise fill the list with copies of one page.
    if (batch.length > 0 && text === previous) throw new Error(`${path} sent the same page twice`);
    previous = text;
    rows.push(...batch);
    const total = typeof paging?.item_count === "number" ? paging.item_count : undefined;
    if (batch.length === 0 || total === undefined || rows.length >= total) {
      checkCount(path, rows.length, total);
      if (total === undefined && batch.length >= DEFAULT_LIMIT) {
        throw new Error(`${path} did not say how many entries there are`);
      }
      return rows;
    }
    page = (typeof paging?.page === "number" ? paging.page : (page ?? 1)) + 1;
  }
}

async function fetchPayments(client: BexioClient, path: string, query: Query): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  // The first page is 0. If an API version starts at 1, pages 0 and 1 are the same and deduplicated.
  for (let page = 0; ; page++) {
    const { body, headers } = await client.getJson(path, { ...query, "per-page": MAX_LIMIT, page });
    const batch = toRows(body, path);
    total = totalCount(headers) ?? total;
    for (const row of batch) {
      const text = JSON.stringify(row);
      if (!seen.has(text)) rows.push(row);
      seen.add(text);
    }
    if (total !== undefined && rows.length >= total) break;
    if (batch.length === 0 || (page > 0 && batch.length < DEFAULT_LIMIT)) break;
  }
  checkCount(path, rows.length, total);
  return rows;
}

export function toRows(body: Json, path: string): Row[] {
  const list = isRow(body) && Array.isArray(body.data) ? body.data : body;
  if (list === null) return [];
  if (!Array.isArray(list)) throw new Error(`${path} did not answer with a list`);
  return list.map((item) => (isRow(item) ? item : { value: item }));
}

export function isRow(value: Json | undefined): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function totalCount(headers: Headers): number | undefined {
  const raw = headers.get("x-total-count");
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

function checkCount(path: string, got: number, expected: number | undefined): void {
  if (expected !== undefined && got < expected) {
    throw new Error(`${path} announced ${expected} entries but sent ${got}`);
  }
}
