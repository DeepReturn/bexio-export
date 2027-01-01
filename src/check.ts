import { ApiError, type BexioClient, FatalError, describe } from "./client.ts";
import { fetchFirst } from "./paging.ts";
import { onlyOwn } from "./permissions.ts";
import { AREAS } from "./resources.ts";

export type Access = "ok" | "only own entries" | "not available" | "failed";

/** Asks every area for a single entry, to show what the token can read before a long export. */
export async function check(
  client: BexioClient,
  report: (name: string, access: Access, detail?: string) => void,
): Promise<{ company: string | null; blocked: number; rightsKnown: boolean }> {
  // A wrong token fails here. Anything else is left for the export itself to report.
  let company: string | null = null;
  try {
    const name = (await fetchFirst(client, "/2.0/company_profile", "none"))[0]?.name;
    if (typeof name === "string") company = name;
  } catch (error) {
    if (error instanceof FatalError) throw error;
  }
  let blocked = 0;
  const limited = await onlyOwn(client);
  for (const area of AREAS) {
    try {
      await fetchFirst(client, area.path, area.paging);
      if (limited?.has(area.name)) {
        blocked++;
        report(area.name, "only own entries");
      } else report(area.name, "ok");
    } catch (error) {
      if (error instanceof FatalError) throw error;
      if (area.optional && error instanceof ApiError && error.isNoAccess) {
        report(area.name, "not available", `HTTP ${error.status}`);
      } else {
        blocked++;
        report(area.name, "failed", describe(error));
      }
    }
  }
  return { company, blocked, rightsKnown: limited !== undefined };
}
