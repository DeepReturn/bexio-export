import { ApiError, type BexioClient, FatalError, type Json, type Row, describe } from "./client.ts";
import { toCsv } from "./csv.ts";
import { fetchAll, isRow } from "./paging.ts";
import { onlyOwn } from "./permissions.ts";
import { DOCUMENTS, type DocumentResource, LISTS } from "./resources.ts";
import { type Store, safeName } from "./store.ts";

export interface ExportOptions {
  only?: string[];
  skip?: string[];
  pdfs: boolean;
  /** First month of payslips to download, as YYYY-MM. Payslips are left out without it. */
  payslipsFrom?: string;
  /** Download PDFs and files again even if they did not change. */
  refresh?: boolean;
  delimiter: string;
  log: (message: string) => void;
  /** Called while a long area is running. */
  onProgress?: (what: string, done: number, total: number) => void;
}

const CONCURRENCY = 4;

export class Exporter {
  readonly #client: BexioClient;
  readonly #store: Store;
  readonly #options: ExportOptions;

  constructor(client: BexioClient, store: Store, options: ExportOptions) {
    this.#client = client;
    this.#store = store;
    this.#options = options;
  }

  /** Areas where the user only sees their own entries. */
  #limited: Set<string> | undefined;

  async run(): Promise<void> {
    const { manifest } = this.#store;
    try {
      await this.#company();
      this.#limited = await onlyOwn(this.#client);
      if (!this.#limited) this.#options.log("- could not find out whether this user sees all entries or only their own");
      for (const list of LISTS) {
        await this.#resource(list.name, list.optional, async () => {
          const rows = await fetchAll(this.#client, list.path, list.paging, list.query);
          await this.#table(list.name, rows);
          return rows.length;
        });
      }
      await this.#readableJournal();
      await this.#resource("contacts", undefined, () => this.#contacts());
      for (const document of DOCUMENTS) {
        await this.#resource(document.name, document.optional, () => this.#documents(document));
      }
      await this.#resource("projects", true, () => this.#projects());
      await this.#resource("payroll", true, () => this.#payroll());
      await this.#resource("files", undefined, () => this.#files());
      manifest.finishedAt = new Date().toISOString();
      manifest.complete = manifest.problems.length === 0;
    } finally {
      await this.#store.save();
    }
  }

  /** Also the first request, so a bad token fails before anything else happens. */
  async #company(): Promise<void> {
    let rows: Row[];
    try {
      rows = await fetchAll(this.#client, "/2.0/company_profile", "none");
    } catch (error) {
      if (error instanceof FatalError) throw error;
      this.#problem("company_profile", error);
      return;
    }
    const name = rows[0]?.name;
    const { manifest } = this.#store;
    if (typeof name === "string") {
      if (manifest.company !== null && manifest.company !== name) {
        throw new FatalError(`This folder holds the export of "${manifest.company}", but the token belongs to "${name}". Choose another folder.`);
      }
      manifest.company = name;
    }
    await this.#table("company_profile", rows);
    manifest.resources.company_profile = { status: "ok", count: rows.length };
  }

  async #resource(name: string, optional: true | undefined, work: () => Promise<number>): Promise<void> {
    const { only, skip, log } = this.#options;
    if ((only && !only.includes(name)) || skip?.includes(name)) {
      this.#store.manifest.resources[name] = { status: "skipped", count: 0 };
      return;
    }
    const { resources, problems } = this.#store.manifest;
    const before = problems.length;
    try {
      const count = await work();
      if (this.#limited?.has(name)) {
        problems.push(`${name}: this bexio user only sees their own entries. Entries of other users are missing.`);
      }
      const failed = problems.length - before;
      resources[name] = failed ? { status: "failed", count, note: `${failed} problem(s)` } : { status: "ok", count };
      log(`${failed ? "!" : "✓"} ${name}: ${count}${failed ? ` (${failed} problems)` : ""}`);
    } catch (error) {
      if (error instanceof FatalError) throw error;
      if (optional && error instanceof ApiError && error.isNoAccess) {
        resources[name] = { status: "not available", count: 0, note: error.message };
        log(`- ${name}: not available in this account (HTTP ${error.status})`);
        return;
      }
      this.#problem(name, error);
      resources[name] = { status: "failed", count: 0, note: describe(error) };
      log(`! ${name}: ${describe(error)}`);
    }
  }

  async #table(name: string, rows: Row[]): Promise<void> {
    await this.#store.write(`json/${name}.json`, JSON.stringify(rows, null, 2) + "\n");
    await this.#store.write(`csv/${name}.csv`, toCsv(rows, this.#options.delimiter));
    this.#tables.set(name, rows);
  }
  readonly #tables = new Map<string, Row[]>();

  /**
   * A list another area needs. When --only or --skip left it out it is fetched for use in memory only:
   * it is not written and stays "skipped". A failed fetch is a problem of the area that needs it.
   */
  async #needed(name: string, what: string): Promise<Row[] | undefined> {
    const known = this.#tables.get(name) ?? this.#borrowed.get(name);
    if (known) return known;
    // It was asked for and failed, so it is already listed as a problem.
    if (this.#store.manifest.resources[name]?.status !== "skipped") return undefined;
    const list = LISTS.find((entry) => entry.name === name);
    if (!list) return undefined;
    try {
      const rows = await fetchAll(this.#client, list.path, list.paging, list.query);
      this.#borrowed.set(name, rows);
      return rows;
    } catch (error) {
      if (error instanceof FatalError) throw error;
      this.#problem(`${what}, ${name} could not be loaded`, error);
      return undefined;
    }
  }
  readonly #borrowed = new Map<string, Row[]>();

  /** The journal only has account ids. This adds the numbers and names other software needs. */
  async #readableJournal(): Promise<void> {
    const journal = this.#tables.get("journal");
    if (!journal) return;
    const accounts = await this.#needed("accounts", "journal_readable: not written");
    const currencies = await this.#needed("currencies", "journal_readable: not written");
    if (!accounts || !currencies) return;
    const account = new Map(accounts.map((row) => [row.id, row]));
    const currency = new Map(currencies.map((row) => [row.id, row.name ?? null]));
    const rows = journal.map((entry): Row => {
      const debit = account.get(entry.debit_account_id ?? null);
      const credit = account.get(entry.credit_account_id ?? null);
      return {
        id: entry.id ?? null,
        date: typeof entry.date === "string" ? entry.date.slice(0, 10) : null,
        debit_account: debit?.account_no ?? null,
        debit_name: debit?.name ?? null,
        credit_account: credit?.account_no ?? null,
        credit_name: credit?.name ?? null,
        description: entry.description ?? null,
        amount: entry.amount ?? null,
        currency: currency.get(entry.currency_id ?? null) ?? null,
        base_currency_amount: entry.base_currency_amount ?? null,
        base_currency: currency.get(entry.base_currency_id ?? null) ?? null,
        source: entry.ref_class ?? null,
        source_id: entry.ref_id ?? null,
      };
    });
    await this.#store.write("csv/journal_readable.csv", toCsv(rows, this.#options.delimiter));
  }

  async #contacts(): Promise<number> {
    const path = "/2.0/contact";
    const active = await fetchAll(this.#client, path, "offset", { order_by: "id" });
    const withArchived = await fetchAll(this.#client, path, "offset", { order_by: "id", show_archived: true });
    // Merged, so the result is the same whether the flag adds archived contacts or shows only them.
    const activeIds = new Set(active.map((row) => row.id));
    const contacts = [
      ...active.map((row) => ({ ...row, is_archived: false })),
      ...withArchived.filter((row) => !activeIds.has(row.id)).map((row) => ({ ...row, is_archived: true })),
    ];
    await this.#table("contacts", contacts);
    await this.#children("contact_additional_addresses", "contact_id", contacts, (id) => `${path}/${id}/additional_address`);
    return contacts.length;
  }

  async #documents(resource: DocumentResource): Promise<number> {
    const { name, path } = resource;
    const summaries = await fetchAll(this.#client, path, resource.paging);
    const documents = await this.#pool(name, summaries, async (summary) => {
      const id = idOf(summary);
      try {
        const { body } = await this.#client.getJson(`${path}/${id}`);
        if (!isRow(body)) throw new Error(`${path}/${id} did not answer with a document`);
        return body;
      } catch (error) {
        if (error instanceof FatalError) throw error;
        this.#problem(`${name} ${id}: saved without its lines`, error);
        return summary;
      }
    });
    await this.#table(name, documents);
    const lines = documents.flatMap((document) =>
      rowsIn(document[resource.lines]).map((line) => ({ document_id: document.id ?? null, document_nr: document.document_nr ?? document.document_no ?? null, ...line })),
    );
    if (documents.some((document) => resource.lines in document)) {
      await this.#store.write(`csv/${name}_lines.csv`, toCsv(lines, this.#options.delimiter));
    }

    if (resource.comments) await this.#children(`${name}_comments`, "document_id", documents, (id) => `${path}/${id}/comment`);
    if (name === "orders") await this.#orderRepetitions(documents);
    if (name === "bills") await this.#outgoingPayments(documents);
    if (resource.pdf && this.#options.pdfs) {
      await this.#pool(`${name} PDFs`, documents, (document) =>
        this.#pdf(`documents/${name}/${fileStem(document)}.pdf`, `${path}/${idOf(document)}/pdf`, String(document.updated_at ?? "")),
      );
    }
    if (name === "invoices") {
      await this.#children("invoice_payments", "invoice_id", documents, (id) => `${path}/${id}/payment`);
      await this.#reminders(documents);
    }
    return documents.length;
  }

  async #orderRepetitions(orders: Row[]): Promise<void> {
    const recurring = orders.filter((order) => order.is_recurring === true);
    const rows = await pool(recurring, async (order) => {
      const id = idOf(order);
      return this.#attempt<Row[]>(`orders ${id}: repetition`, [], async () => {
        const { body } = await this.#client.getJson(`/2.0/kb_order/${id}/repetition`);
        return isRow(body) ? [{ order_id: order.id ?? null, ...body }] : [];
      });
    });
    await this.#table("order_repetitions", rows.flat());
  }

  async #outgoingPayments(bills: Row[]): Promise<void> {
    const rows = await this.#pool("bill_payments", bills, (bill) => {
      const id = String(bill.id);
      return this.#attempt<Row[]>(`bills ${id}: payments`, [], () =>
        fetchAll(this.#client, "/4.0/purchase/outgoing-payments", "page", { bill_id: id }),
      );
    });
    await this.#table("bill_payments", rows.flat());
  }

  async #reminders(invoices: Row[]): Promise<void> {
    const reminders = await this.#children("invoice_reminders", "invoice_id", invoices, (id) => `/2.0/kb_invoice/${id}/kb_reminder`, "none");
    if (!this.#options.pdfs) return;
    const byId = new Map(invoices.map((invoice) => [invoice.id ?? null, invoice]));
    await this.#pool("reminder PDFs", reminders, (reminder) => {
      const id = idOf(reminder);
      const invoiceId = reminder.invoice_id ?? null;
      return this.#pdf(
        `documents/reminders/${fileStem(byId.get(invoiceId)!, `_reminder_${id}`)}.pdf`,
        `/2.0/kb_invoice/${encodeURIComponent(String(invoiceId))}/kb_reminder/${id}/pdf`,
        // Reminders have no updated_at, so any change in their data counts as a new version.
        JSON.stringify(reminder),
      );
    });
  }

  async #projects(): Promise<number> {
    const projects = await fetchAll(this.#client, "/2.0/pr_project", "offset", { order_by: "id" });
    await this.#table("projects", projects);
    await this.#children("project_milestones", "project_id", projects, (id) => `/3.0/projects/${id}/milestones`);
    await this.#children("project_packages", "project_id", projects, (id) => `/3.0/projects/${id}/packages`);
    return projects.length;
  }

  async #payroll(): Promise<number> {
    const employees = await fetchAll(this.#client, "/4.0/payroll/employees", "none");
    await this.#table("employees", employees);

    const years = new Set<number>();
    const calendarYears = await this.#needed("calendar_years", "employee_absences: only the current year was exported");
    for (const row of calendarYears ?? []) {
      const year = Number(String(row.start ?? "").slice(0, 4));
      if (year > 1900) years.add(year);
    }
    years.add(new Date().getFullYear());
    const jobs = employees.flatMap((employee) => [...years].map((year) => ({ employee, year })));
    const absences = await this.#pool("employee_absences", jobs, ({ employee, year }) =>
      this.#attempt<Row[]>(`employee ${idOf(employee)}: absences ${year}`, [], async () => {
        const rows = await fetchAll(this.#client, `/4.0/payroll/employees/${idOf(employee)}/absences`, "none", { businessYear: year });
        return rows.map((row) => ({ employee_id: employee.id ?? null, year, ...row }));
      }),
    );
    await this.#table("employee_absences", absences.flat());

    if (this.#options.payslipsFrom) await this.#payslips(employees, this.#options.payslipsFrom);
    return employees.length;
  }

  async #payslips(employees: Row[], from: string): Promise<void> {
    const jobs = employees.flatMap((employee) => monthsSince(from).map((month) => ({ employee, ...month })));
    await this.#pool("payslips", jobs, async ({ employee, year, month }) => {
      const id = idOf(employee);
      const label = `${year}-${String(month).padStart(2, "0")}`;
      const who = safeName(`${employee.last_name ?? ""}_${employee.first_name ?? ""}`, `_${employee.id}`);
      await this.#pdf(`documents/payslips/${who}/${label}.pdf`, `/4.0/payroll/employees/${id}/paystub-pdf-download/${year}/${month}`, label, true, "application/pdf");
    });
  }

  async #files(): Promise<number> {
    const files = await fetchAll(this.#client, "/3.0/files", "offset", { archived_state: "all", order_by: "id" });
    const saved = await this.#pool("files", files, async (file): Promise<Row> => {
      const id = idOf(file);
      const path = filePath(file);
      const version = `${file.uuid ?? ""}/${file.size_in_bytes ?? ""}`;
      const ok = await this.#attempt(`file ${id} (${file.name})`, false, async () => {
        if (!this.#options.refresh && (await this.#store.keep(path, version))) return true;
        const { bytes } = await this.#client.getBytes(`/3.0/files/${id}/download`);
        if (typeof file.size_in_bytes === "number" && file.size_in_bytes !== bytes.length) {
          throw new Error(`expected ${file.size_in_bytes} bytes but received ${bytes.length}`);
        }
        await this.#store.write(path, bytes, version);
        return true;
      });
      return { ...file, exported_to: ok ? path : null };
    });
    await this.#table("files", saved);

    // Which invoice, bill or booking each file is attached to
    const usages = await this.#pool("file_usage", files.filter((file) => file.is_referenced === true), (file) =>
      this.#attempt<Row[]>(`file ${idOf(file)}: usage`, [], async () => {
        const { body } = await this.#client.getJson(`/3.0/files/${idOf(file)}/usage`);
        const rows = Array.isArray(body) ? body.filter(isRow) : isRow(body) ? [body] : [];
        return rows.map((row) => ({ file_id: file.id ?? null, file_uuid: file.uuid ?? null, ...row }));
      }),
    );
    await this.#table("file_usage", usages.flat());
    return files.length;
  }

  /** Fetches a list below each parent and saves all of them as one table. */
  async #children(
    name: string,
    parentKey: string,
    parents: Row[],
    path: (id: string) => string,
    paging: "offset" | "none" = "offset",
  ): Promise<Row[]> {
    const rows = await this.#pool(name, parents, (parent) =>
      this.#attempt<Row[]>(`${name} of ${idOf(parent)}`, [], async () => {
        const children = await fetchAll(this.#client, path(idOf(parent)), paging, {}, true);
        return children.map((child) => ({ [parentKey]: parent.id ?? null, ...child }));
      }),
    );
    const flat = rows.flat();
    await this.#table(name, flat);
    return flat;
  }

  async #pdf(path: string, url: string, version: string, mayBeMissing = false, accept = "application/json"): Promise<void> {
    await this.#attempt(path, undefined, async () => {
      if (version && !this.#options.refresh && (await this.#store.keep(path, version))) return;
      let answer: Buffer;
      try {
        answer = (await this.#client.getBytes(url, {}, accept)).bytes;
      } catch (error) {
        if (mayBeMissing && error instanceof ApiError && error.status === 404) return;
        throw error;
      }
      await this.#store.write(path, decodePdf(answer), version);
    });
  }

  #pool<T, R>(what: string, items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
    let done = 0;
    return pool(items, async (item) => {
      const result = await work(item);
      this.#options.onProgress?.(what, ++done, items.length);
      return result;
    });
  }

  /** One broken document must not stop the export, but it must show up in the result. */
  async #attempt<T>(what: string, fallback: T, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FatalError) throw error;
      this.#problem(what, error);
      return fallback;
    }
  }

  #problem(what: string, error: unknown): void {
    this.#store.manifest.problems.push(`${what}: ${describe(error)}`);
  }
}

/** bexio sends most PDFs as JSON with base64 content, and some as the plain file. */
export function decodePdf(answer: Buffer): Buffer {
  const isPdf = (bytes: Buffer) => bytes.subarray(0, 1024).includes("%PDF-");
  if (isPdf(answer)) return answer;
  let content: unknown;
  try {
    content = (JSON.parse(answer.toString("utf8")) as { content?: unknown }).content;
  } catch {
    // Not JSON either; reported below.
  }
  const decoded = Buffer.from(typeof content === "string" ? content : "", "base64");
  if (!isPdf(decoded)) throw new Error("the answer is not a PDF");
  return decoded;
}

function idOf(row: Row): string {
  if (typeof row.id !== "number" && typeof row.id !== "string") throw new Error("an entry has no id");
  return encodeURIComponent(String(row.id));
}

function fileStem(document: Row, suffix = ""): string {
  return safeName(String(document.document_nr || "draft"), `_${document.id}${suffix}`);
}

function filePath(file: Row): string {
  const extension = typeof file.extension === "string" ? file.extension.replace(/^\./, "") : "";
  let name = String(file.name ?? "file");
  if (extension && !name.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) name += `.${extension}`;
  const year = /^\d{4}/.exec(String(file.created_at ?? ""))?.[0] ?? "undated";
  return `files/${year}/${safeName(`${file.id}_${name}`)}`;
}

function rowsIn(value: Json | undefined): Row[] {
  return Array.isArray(value) ? value.filter(isRow) : [];
}

export function monthsSince(from: string, now = new Date()): { year: number; month: number }[] {
  const months = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  while (year < now.getFullYear() || (year === now.getFullYear() && month <= now.getMonth() + 1)) {
    months.push({ year, month });
    if (++month > 12) [year, month] = [year + 1, 1];
  }
  return months;
}

/** Runs the work a few at a time and keeps the order. Waits for running work before failing. */
async function pool<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length && !failure) {
        const index = next++;
        try {
          results[index] = await work(items[index]!);
        } catch (error) {
          failure ??= { error };
        }
      }
    }),
  );
  if (failure) throw failure.error;
  return results;
}
