import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Row = Record<string, unknown>;

export interface MockOptions {
  /** Return a status to answer with it instead of the data. */
  fail?: (path: string, attempt: number) => number | undefined;
  /** Return true to cut the connection without an answer. */
  down?: (path: string) => boolean;
  headers?: Record<string, string>;
  /** Largest page the server is willing to send. */
  maxPage?: number;
}

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);

/** An invented company. Nothing here comes from a real account. */
export function sampleData() {
  const invoices = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1,
    document_nr: `RE-0000${i + 1}`,
    title: i === 0 ? "Beratung; Köniz" : "Webseite",
    contact_id: (i % 3) + 1,
    total: `${(i + 1) * 100}.00`,
    updated_at: "2026-11-01 10:00:00",
  }));
  return {
    lists: {
      "/2.0/company_profile": [{ id: 1, name: "Muster GmbH", city: "Bern" }],
      "/3.0/users": [{ id: 1, firstname: "Mia", lastname: "Muster" }],
      "/2.0/accounts": [
        { id: 10, account_no: "1020", name: "Bank" },
        { id: 11, account_no: "3400", name: "Dienstleistungsertrag" },
      ],
      "/3.0/currencies": [{ id: 1, name: "CHF" }],
      "/3.0/accounting/calendar_years": [{ id: 1, start: `${new Date().getFullYear()}-01-01` }],
      "/3.0/accounting/journal": Array.from({ length: 12 }, (_, i) => ({
        id: i + 1,
        date: "2026-10-05T00:00:00+02:00",
        debit_account_id: 10,
        credit_account_id: 11,
        description: `Zahlung ${i + 1}`,
        amount: 100.5,
        currency_id: 1,
        base_currency_id: 1,
        base_currency_amount: 100.5,
        ref_class: "KbInvoice",
        ref_id: i + 1,
      })),
      "/2.0/contact": [
        { id: 1, name_1: "Käse & Co", phone_fixed: "+41 31 000 00 00" },
        { id: 2, name_1: '=HYPERLINK("http://example.com")', phone_fixed: "" },
        { id: 3, name_1: "Beispiel AG", phone_fixed: null },
      ] as Row[],
      "/2.0/kb_offer": [{ id: 1, document_nr: "AN-00001", updated_at: "2026-10-01 08:00:00" }],
      "/2.0/kb_order": [{ id: 1, document_nr: "AU-00001", is_recurring: true, updated_at: "2026-10-02 08:00:00" }],
      "/2.0/kb_invoice": invoices as Row[],
      "/2.0/pr_project": [{ id: 1, name: "Relaunch" }],
      "/3.0/files": [
        { id: 1, uuid: "u1", name: "Quittung.pdf", extension: "pdf", size_in_bytes: 0, created_at: "2025-03-01T00:00:00", is_referenced: true },
        { id: 2, uuid: "u2", name: "../../../etc/passwd", extension: "txt", size_in_bytes: 0, created_at: "2026-03-01T00:00:00", is_referenced: false },
      ] as Row[],
    } as Record<string, Row[]>,
    archivedContacts: [{ id: 4, name_1: "Ehemalig AG" }] as Row[],
    bills: [
      { id: "b-1", document_no: "LR-1", lastname_company: "Druckerei", gross: 50 },
      { id: "b-2", document_no: "LR-2", lastname_company: "Strom AG", gross: 80 },
      { id: "b-3", document_no: "LR-3", lastname_company: "Post", gross: 9 },
    ] as Row[],
    employees: [{ id: "e-1", first_name: "Mia", last_name: "Muster" }] as Row[],
    permissions: { contact: { activation: "enabled", edit: "all", view: "all" } } as Record<string, Row>,
    fileBytes: { "1": pdf("receipt"), "2": Buffer.from("hello") } as Record<string, Buffer>,
  };
}

export async function startMock(options: MockOptions = {}, data = sampleData()) {
  for (const file of data.lists["/3.0/files"] ?? []) {
    file.size_in_bytes ||= data.fileBytes[String(file.id)]?.length ?? 0;
  }
  const requests: { method: string; path: string; authorization: string | undefined }[] = [];
  const attempts = new Map<string, number>();

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://mock");
    const path = url.pathname;
    requests.push({ method: request.method ?? "", path, authorization: request.headers.authorization });
    const attempt = (attempts.get(path) ?? 0) + 1;
    attempts.set(path, attempt);

    if (options.down?.(path)) return request.socket.destroy();

    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { ...options.headers, ...headers });
      response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    const failure = options.fail?.(path, attempt);
    if (failure) return send(failure, { error_code: failure, message: "mock failure" });

    const number = (name: string, fallback: number) => Number(url.searchParams.get(name) ?? fallback);
    const slice = (rows: Row[]) => {
      const offset = number("offset", 0);
      return rows.slice(offset, offset + Math.min(number("limit", 500), options.maxPage ?? 2000));
    };
    const envelope = (rows: Row[]) => {
      const size = Math.min(number("limit", 500), options.maxPage ?? 500);
      const page = number("page", 1);
      const count = Math.ceil(rows.length / size);
      return { data: rows.slice((page - 1) * size, page * size), paging: { page, page_size: size, page_count: count, item_count: rows.length } };
    };

    if (path === "/2.0/contact" && url.searchParams.get("show_archived") === "true") {
      return send(200, slice([...data.lists[path]!, ...data.archivedContacts]));
    }
    if (path === "/3.0/permissions") return send(200, { components: [], permissions: data.permissions });
    // bexio documents this one as a plain PDF, unlike the PDFs of invoices and quotes.
    if (/paystub-pdf-download/.test(path) && request.headers.accept !== "application/pdf") return send(406, { message: "not acceptable" });
    const list = data.lists[path];
    if (list) return send(200, slice(list));
    if (path === "/4.0/purchase/bills") return send(200, envelope(data.bills));
    if (path === "/4.0/expenses") return send(200, envelope([]));
    if (path === "/4.0/payroll/employees") return send(200, { data: data.employees });
    if (path === "/4.0/purchase/outgoing-payments") return send(200, envelope([{ id: `p-${url.searchParams.get("bill_id")}`, bill_id: url.searchParams.get("bill_id") }]));

    let match;
    if ((match = /^\/2\.0\/(kb_\w+)\/(\d+)$/.exec(path))) {
      const document = data.lists[`/2.0/${match[1]}`]?.find((row) => String(row.id) === match![2]);
      if (document) return send(200, { ...document, positions: [{ id: 1, type: "KbPositionCustom", text: "Arbeit", amount: "1" }] });
    }
    if ((match = /^\/4\.0\/purchase\/bills\/(.+)$/.exec(path))) {
      const bill = data.bills.find((row) => row.id === match![1]);
      if (bill) return send(200, { ...bill, line_items: [{ position: 1, amount: bill.gross, booking_account_id: 11 }] });
    }
    if (/\/\d+\/pdf$/.test(path)) {
      const bytes = pdf(path);
      return send(200, { name: "x.pdf", size: bytes.length, mime: "application/pdf", content: bytes.toString("base64") });
    }
    if (/\/kb_invoice\/1\/payment$/.test(path)) return send(200, [{ id: 5, value: "100.00" }]);
    if (/\/kb_invoice\/1\/kb_reminder$/.test(path)) return send(200, [{ id: 9, title: "Mahnung", reminder_level: 1 }]);
    if (path === "/2.0/kb_order/1/repetition") return send(200, { start: "2026-01-01", repetition: { type: "monthly" } });
    if ((match = /^\/3\.0\/files\/(\d+)\/download$/.exec(path))) return send(200, data.fileBytes[match[1]!] ?? Buffer.alloc(0));
    if (/^\/3\.0\/files\/\d+\/usage$/.test(path)) return send(200, [{ id: 1, ref_class: "KbBill", document_nr: "LR-1" }]);
    if (/paystub-pdf-download\/\d+\/1$/.test(path)) return send(200, pdf("payslip"));
    if (/paystub-pdf-download/.test(path)) return send(404, { message: "none" });
    if (/absences$/.test(path)) return send(200, { data: [{ id: "a-1", reason: "VACATION" }] });
    return send(200, []);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    data,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
