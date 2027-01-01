import { type BexioClient, FatalError } from "./client.ts";
import { isRow } from "./paging.ts";

/** bexio's name for the right to see an area. Only areas that can be limited to a user's own entries. */
const RIGHTS: Record<string, string> = {
  contacts: "contact",
  items: "article",
  quotes: "kb_offer",
  orders: "kb_order",
  invoices: "kb_invoice",
  purchase_orders: "kb_article_order",
  bills: "kb_bill",
  expenses: "expense",
  projects: "project",
  timesheets: "monitoring",
  tasks: "todo",
  notes: "history",
};

/**
 * Areas where the user behind the token only sees their own entries. bexio answers those lists
 * without an error, so nothing else would show that entries of other users are missing.
 * Undefined when bexio does not tell.
 */
export async function onlyOwn(client: BexioClient): Promise<Set<string> | undefined> {
  try {
    const { body } = await client.getJson("/3.0/permissions");
    const permissions = isRow(body) ? body.permissions : undefined;
    if (!isRow(permissions)) return undefined;
    const limited = Object.entries(RIGHTS).filter(([, right]) => {
      const values = permissions[right];
      if (!isRow(values) || values.activation === "disabled") return false;
      // The documentation calls this "view" in one place and "show" in another.
      return values.view === "own" || values.show === "own";
    });
    return new Set(limited.map(([area]) => area));
  } catch (error) {
    if (error instanceof FatalError) throw error;
    return undefined;
  }
}
