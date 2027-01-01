import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FatalError } from "./client.ts";

export const MANIFEST = "manifest.json";

export interface FileEntry {
  bytes: number;
  sha256: string;
  /** What the content was at the source, e.g. updated_at. Unchanged means no new download. */
  version?: string;
  /** Set when a later run no longer wrote this file: it comes from an earlier export. */
  fromEarlierRun?: true;
}

export interface ResourceResult {
  /** "skipped": left out by --only or --skip. Files of an earlier run may still be there. */
  status: "ok" | "not available" | "failed" | "skipped";
  count: number;
  note?: string;
}

export interface Manifest {
  tool: "bexio-export";
  version: string;
  company: string | null;
  startedAt: string;
  finishedAt: string | null;
  complete: boolean;
  resources: Record<string, ResourceResult>;
  problems: string[];
  /** What could not be checked. Does not make the export incomplete. */
  warnings: string[];
  files: Record<string, FileEntry>;
}

/** The export folder: every write goes through here and ends up in the manifest. */
export class Store {
  readonly root: string;
  readonly manifest: Manifest;
  readonly #previous: Record<string, FileEntry>;
  #unsaved = 0;
  #saving: Promise<void> = Promise.resolve();

  private constructor(root: string, version: string, previous: Manifest | undefined) {
    this.root = root;
    this.#previous = previous?.files ?? {};
    this.manifest = {
      tool: "bexio-export",
      version,
      company: previous?.company ?? null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      complete: false,
      resources: {},
      problems: [],
      warnings: [],
      files: {},
    };
  }

  static async open(root: string, version: string): Promise<Store> {
    await mkdir(root, { recursive: true });
    const previous = await readManifest(root);
    if (!previous && (await readdir(root)).length > 0) {
      throw new FatalError(`${root} is not empty and is not an earlier export. Choose another folder.`);
    }
    // A link in a folder that came from somebody else could send private data to another place.
    const link = (await readdir(root, { recursive: true, withFileTypes: true })).find((entry) => entry.isSymbolicLink());
    if (link) throw new FatalError(`${join(link.parentPath, link.name)} is a link. An export folder must not contain links. Choose another folder.`);
    // Accounting data is private: owner only, and never committed by accident.
    await chmod(root, 0o700);
    const store = new Store(root, version, previous);
    await writeFile(join(root, ".gitignore"), "*\n", { mode: 0o600 });
    await store.save();
    return store;
  }

  /** True when an earlier run already saved this version and the file is still intact in size. */
  async keep(path: string, version: string): Promise<boolean> {
    const entry = this.#previous[path];
    if (!entry || entry.version !== version) return false;
    const size = await stat(join(this.root, path)).then((s) => s.size, () => -1);
    if (size !== entry.bytes) return false;
    this.manifest.files[path] = { bytes: entry.bytes, sha256: entry.sha256, version };
    return true;
  }

  async write(path: string, content: string | Buffer, version?: string): Promise<void> {
    const bytes = Buffer.from(content);
    await writeAtomic(join(this.root, path), bytes);
    this.manifest.files[path] = {
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...(version === undefined ? {} : { version }),
    };
    if (++this.#unsaved >= 50) await this.save();
  }

  /** Files of an earlier run stay on disk, and stay listed, so nothing disappears silently. */
  save(): Promise<void> {
    this.#unsaved = 0;
    this.#saving = this.#saving.then(() => {
      const files = { ...this.manifest.files };
      for (const [path, entry] of Object.entries(this.#previous)) {
        if (!files[path] && existsSync(join(this.root, path))) files[path] = { ...entry, fromEarlierRun: true };
      }
      return writeAtomic(join(this.root, MANIFEST), Buffer.from(JSON.stringify({ ...this.manifest, files }, null, 2) + "\n"));
    });
    return this.#saving;
  }
}

export async function readManifest(root: string): Promise<Manifest | undefined> {
  let text: string;
  try {
    text = await readFile(join(root, MANIFEST), "utf8");
  } catch {
    return undefined;
  }
  try {
    const manifest = JSON.parse(text) as Manifest;
    if (manifest.tool === "bexio-export" && typeof manifest.files === "object") return manifest;
  } catch {
    // Falls through to the error below.
  }
  throw new FatalError(`${join(root, MANIFEST)} is not a bexio-export manifest.`);
}

async function writeAtomic(path: string, bytes: Buffer): Promise<void> {
  const partial = `${path}.partial`;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(partial, bytes, { mode: 0o600 });
    await rename(partial, path);
  } catch (error) {
    // If one file cannot be written, the others cannot either.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOSPC" || code === "EDQUOT") throw new FatalError("The disk is full. Free some space, then run the same command again to continue.");
    throw error;
  }
}

/** File systems limit a name to 255 bytes, not characters. Leaves room for ".pdf" and ".partial". */
const MAX_NAME_BYTES = 243;

/**
 * Makes a name from bexio safe as one file name on macOS, Windows and Linux.
 * The ending, such as an id that keeps names apart, survives when a long name is cut.
 */
export function safeName(name: string, ending = ""): string {
  const clean = (text: string) => text.normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_");
  let safe = clean(name + ending);
  if (safe.length > 120 || Buffer.byteLength(safe) > MAX_NAME_BYTES) {
    const dot = safe.lastIndexOf(".");
    const extension = clean(ending) || (dot > 0 && safe.length - dot <= 10 ? safe.slice(dot) : "");
    let stem = safe.slice(0, Math.min(safe.length, 120) - extension.length).replace(/[\ud800-\udbff]$/, "");
    while (Buffer.byteLength(stem + extension) > MAX_NAME_BYTES) stem = Array.from(stem).slice(0, -1).join("");
    safe = stem + extension;
  }
  safe = safe.replace(/^\.+/, "_").replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) safe = `_${safe}`;
  return safe || "unnamed";
}
