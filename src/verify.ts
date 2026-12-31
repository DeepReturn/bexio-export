import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FatalError } from "./client.ts";
import { type Manifest, readManifest } from "./store.ts";

/** Compares every exported file with the checksum in the manifest. */
export async function verify(root: string): Promise<{ manifest: Manifest; checked: number; broken: string[] }> {
  const manifest = await readManifest(root);
  if (!manifest) throw new FatalError(`${root} has no manifest.json, so it is not a bexio export.`);
  const broken: string[] = [];
  const entries = Object.entries(manifest.files);
  for (const [path, entry] of entries) {
    const bytes = await readFile(join(root, path)).catch(() => undefined);
    if (!bytes) broken.push(`${path}: missing`);
    else if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) broken.push(`${path}: changed`);
  }
  return { manifest, checked: entries.length, broken };
}
