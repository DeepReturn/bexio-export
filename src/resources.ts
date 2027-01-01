import type { Query } from "./client.ts";
import type { Paging } from "./paging.ts";

/** A plain list: one endpoint in, one JSON and one CSV file out. */
export interface ListResource {
  name: string;
  path: string;
  paging: Paging;
  query?: Query;
  /** Belongs to a module or right that many accounts do not have. */
  optional?: true;
}

const byId: Query = { order_by: "id" };

export const LISTS: ListResource[] = [
  // Reference data, needed to make sense of the ids in everything else
  { name: "users", path: "/3.0/users", paging: "offset" },
  { name: "fictional_users", path: "/3.0/fictional_users", paging: "offset", optional: true },
  { name: "languages", path: "/2.0/language", paging: "offset" },
  { name: "countries", path: "/2.0/country", paging: "offset" },
  { name: "salutations", path: "/2.0/salutation", paging: "offset" },
  { name: "titles", path: "/2.0/title", paging: "offset" },
  { name: "units", path: "/2.0/unit", paging: "offset" },
  { name: "payment_types", path: "/2.0/payment_type", paging: "offset" },
  { name: "document_settings", path: "/2.0/kb_item_setting", paging: "none", optional: true },
  { name: "document_templates", path: "/3.0/document_templates", paging: "none", optional: true },

  // Accounting
  { name: "accounts", path: "/2.0/accounts", paging: "offset" },
  { name: "account_groups", path: "/2.0/account_groups", paging: "offset" },
  { name: "taxes", path: "/3.0/taxes", paging: "offset" },
  { name: "currencies", path: "/3.0/currencies", paging: "offset" },
  { name: "calendar_years", path: "/3.0/accounting/calendar_years", paging: "offset" },
  { name: "business_years", path: "/3.0/accounting/business_years", paging: "offset" },
  { name: "vat_periods", path: "/3.0/accounting/vat_periods", paging: "offset" },
  { name: "manual_entries", path: "/3.0/accounting/manual_entries", paging: "offset" },
  { name: "journal", path: "/3.0/accounting/journal", paging: "offset" },
  { name: "bank_accounts", path: "/3.0/banking/accounts", paging: "offset" },
  { name: "bank_payments", path: "/4.0/banking/payments", paging: "payments", optional: true },

  // Contacts
  { name: "contact_relations", path: "/2.0/contact_relation", paging: "offset", query: byId },
  { name: "contact_groups", path: "/2.0/contact_group", paging: "offset", query: byId },
  { name: "contact_sectors", path: "/2.0/contact_branch", paging: "offset", query: byId },

  // Items and stock
  { name: "items", path: "/2.0/article", paging: "offset", query: byId, optional: true },
  { name: "stock_locations", path: "/2.0/stock", paging: "offset", optional: true },
  { name: "stock_areas", path: "/2.0/stock_place", paging: "offset", optional: true },

  // Work
  { name: "project_types", path: "/2.0/pr_project_type", paging: "none", optional: true },
  { name: "project_statuses", path: "/2.0/pr_project_state", paging: "none", optional: true },
  { name: "business_activities", path: "/2.0/client_service", paging: "offset", optional: true },
  { name: "communication_types", path: "/2.0/communication_kind", paging: "offset", optional: true },
  { name: "timesheet_statuses", path: "/2.0/timesheet_status", paging: "none", optional: true },
  { name: "timesheets", path: "/2.0/timesheet", paging: "offset", query: byId, optional: true },
  { name: "task_priorities", path: "/2.0/todo_priority", paging: "none", optional: true },
  { name: "task_statuses", path: "/2.0/todo_status", paging: "none", optional: true },
  { name: "tasks", path: "/2.0/task", paging: "offset", query: byId, optional: true },
  { name: "notes", path: "/2.0/note", paging: "offset", optional: true },
];

/** Documents: the list only has summaries, so each one is fetched on its own. */
export interface DocumentResource {
  name: string;
  path: string;
  paging: Paging;
  /** Field that holds the lines, exported to their own CSV. */
  lines: string;
  pdf?: true;
  comments?: true;
  optional?: true;
}

export const DOCUMENTS: DocumentResource[] = [
  { name: "quotes", path: "/2.0/kb_offer", paging: "offset", lines: "positions", pdf: true, comments: true },
  { name: "orders", path: "/2.0/kb_order", paging: "offset", lines: "positions", pdf: true, comments: true },
  { name: "deliveries", path: "/2.0/kb_delivery", paging: "offset", lines: "positions", optional: true },
  { name: "invoices", path: "/2.0/kb_invoice", paging: "offset", lines: "positions", pdf: true, comments: true },
  { name: "purchase_orders", path: "/3.0/purchase_orders", paging: "offset", lines: "positions", optional: true },
  { name: "bills", path: "/4.0/purchase/bills", paging: "page", lines: "line_items", optional: true },
  { name: "expenses", path: "/4.0/expenses", paging: "page", lines: "line_items", optional: true },
];

/** Every area of an export, with the list it starts from. */
export const AREAS: Pick<ListResource, "name" | "path" | "paging" | "optional">[] = [
  ...LISTS,
  { name: "contacts", path: "/2.0/contact", paging: "offset" },
  ...DOCUMENTS,
  { name: "projects", path: "/2.0/pr_project", paging: "offset", optional: true },
  { name: "payroll", path: "/4.0/payroll/employees", paging: "none", optional: true },
  { name: "files", path: "/3.0/files", paging: "offset" },
];

/** Everything that --only and --skip accept. */
export const GROUPS = AREAS.map((area) => area.name);
