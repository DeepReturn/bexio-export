#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { check } from "./check.ts";
import { BexioClient, FatalError, describe, plain } from "./client.ts";
import { Exporter } from "./exporter.ts";
import { Progress } from "./progress.ts";
import { RIGHTS_UNKNOWN } from "./permissions.ts";
import { GROUPS } from "./resources.ts";
import { type Manifest, Store } from "./store.ts";
import { verify } from "./verify.ts";

const HELP = `bexio-export: save all your bexio data to your own computer. Read-only, unofficial.

Usage
  npx github:DeepReturn/bexio-export [command] [options]

Commands
  (none)             export into a folder, or update an earlier export
  check              show what your token can read, without saving anything
  verify [folder]    check that no exported file is missing or changed

Options
  -o, --out <folder>        where to save (default: bexio-data)
      --only <a,b>          export only these
      --skip <a,b>          leave these out
      --no-pdf              leave out the PDFs of quotes, orders, invoices and reminders
      --payslips-from <m>   also download payslips from this month on, such as 2024-01
      --refresh             download every PDF and file again, even if unchanged
      --delimiter <c>       CSV delimiter (default: ;)
  -h, --help
  -v, --version

Token
  Create one at https://developer.bexio.com/pat and paste it when asked,
  or set the BEXIO_TOKEN environment variable. It is never saved.

Names for --only and --skip
  ${wrap(GROUPS)}

Exit codes
  0 complete, 1 stopped, 2 finished with problems (listed in manifest.json)
`;

const SEE_HELP = "Run the same command with --help to see everything you can use.";

function wrap(names: string[]): string {
  const lines = [""];
  for (const name of names) {
    if (lines.at(-1)!.length + name.length > 72) lines.push("");
    lines[lines.length - 1] += (lines.at(-1) ? ", " : "") + name;
  }
  return lines.join(",\n  ");
}

function parseCommand() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        out: { type: "string", short: "o", default: "bexio-data" },
        only: { type: "string" },
        skip: { type: "string" },
        "no-pdf": { type: "boolean", default: false },
        "payslips-from": { type: "string" },
        refresh: { type: "boolean", default: false },
        delimiter: { type: "string", default: ";" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    // Node's own message explains a way around that only confuses here.
    const option = /^Unknown option '([^']+)'/.exec(describe(error))?.[1];
    throw new FatalError(option ? `Unknown option "${option}". ${SEE_HELP}` : describe(error));
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseCommand();
  const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  if (values.help) return print(HELP);
  if (values.version) return print(version);

  if (positionals[0] === "verify" && positionals.length <= 2) return runVerify(resolve(positionals[1] ?? values.out));
  const checkOnly = positionals[0] === "check" && positionals.length === 1;
  if (positionals.length > 0 && !checkOnly) throw new FatalError(`Unknown command "${positionals.join(" ")}". ${SEE_HELP}`);

  const only = names(values.only, "--only");
  const skip = names(values.skip, "--skip");
  const payslipsFrom = values["payslips-from"];
  if (payslipsFrom !== undefined && !/^(19|20)\d\d-(0[1-9]|1[0-2])$/.test(payslipsFrom)) {
    throw new FatalError("--payslips-from needs a month such as 2024-01.");
  }
  if (!/^[;,\t|]$/.test(values.delimiter)) throw new FatalError("--delimiter must be ; , | or a tab.");

  const cancel = new AbortController();
  process.once("SIGINT", () => {
    console.error("\nStopping. Run the same command again to continue.");
    cancel.abort();
  });

  const progress = new Progress(process.stderr);
  const client = new BexioClient({
    token: process.env.BEXIO_TOKEN ?? (await askToken()),
    ...(process.env.BEXIO_API_URL ? { baseUrl: process.env.BEXIO_API_URL } : {}),
    signal: cancel.signal,
    onWait: (seconds) => {
      progress.clear();
      console.error(`  waiting ${Math.ceil(seconds)}s for bexio's rate limit`);
    },
  });
  if (checkOnly) return runCheck(client);
  const folder = resolve(values.out);
  const store = await Store.open(folder, version);
  await new Exporter(client, store, {
    ...(only ? { only } : {}),
    ...(skip ? { skip } : {}),
    ...(payslipsFrom ? { payslipsFrom } : {}),
    pdfs: !values["no-pdf"],
    refresh: values.refresh,
    delimiter: values.delimiter,
    log: (message) => {
      progress.clear();
      console.log(plain(message));
    },
    onProgress: (what, done, total) => progress.update(what, done, total),
  }).run();

  const { problems, warnings, files } = store.manifest;
  console.log(`\nSaved ${Object.keys(files).length} files to ${folder}`);
  for (const note of notes(store.manifest, payslipsFrom !== undefined)) console.log(note);
  for (const warning of warnings) console.error(`Warning: ${warning}`);
  if (problems.length === 0) return 0;
  console.error(`\n${problems.length} problem(s), so this export is not complete:`);
  for (const problem of problems.slice(0, 20)) console.error(`  ${plain(problem)}`);
  if (problems.length > 20) console.error(`  ... and ${problems.length - 20} more in manifest.json`);
  return 2;
}

async function runCheck(client: BexioClient): Promise<number> {
  const signs = { ok: "✓", "only own entries": "!", "not available": "-", failed: "!" };
  const { company, blocked, rightsKnown } = await check(client, (name, access, detail) =>
    console.log(`${signs[access]} ${name}${access === "ok" ? "" : `: ${access}${detail ? ` (${plain(detail)})` : ""}`}`),
  );
  console.log(`\nThe token works${company ? ` and belongs to "${plain(company)}"` : ""}. Nothing was saved.`);
  if (!rightsKnown) console.error(`Warning: ${RIGHTS_UNKNOWN}`);
  if (blocked === 0) return 0;
  console.error(`${blocked} area(s) marked with ! cannot be read or only in part, so an export would not be complete.`);
  return 2;
}

/** What is not in the export although nothing went wrong, so that nobody finds out too late. */
function notes(manifest: Manifest, payslips: boolean): string[] {
  const withStatus = (status: string) =>
    Object.entries(manifest.resources).filter(([, result]) => result.status === status).map(([name]) => name);
  const unavailable = withStatus("not available");
  const skipped = withStatus("skipped");
  const payroll = manifest.resources.payroll;
  return [
    ...(unavailable.length
      ? [`Not available with this token: ${unavailable.join(", ")}.\n  If your company uses any of these, export with a user who has full rights.`]
      : []),
    ...(skipped.length ? [`Left out by your options: ${skipped.length} area(s), marked "skipped" in manifest.json.`] : []),
    ...(payroll?.status === "ok" && payroll.count > 0 && !payslips
      ? ["Payslips are NOT saved. To get them, run the same command with --payslips-from and your first month with salaries, such as 2024-01."]
      : []),
  ];
}

async function runVerify(folder: string): Promise<number> {
  const { manifest, checked, broken } = await verify(folder);
  for (const line of broken) console.error(`! ${plain(line)}`);
  console.log(`${checked - broken.length} of ${checked} files are intact.`);
  // Exports of older versions have no warnings.
  for (const warning of manifest.warnings ?? []) console.error(`Warning: ${plain(warning)}`);
  if (!manifest.complete) console.error("The export itself did not finish without problems. See manifest.json.");
  return broken.length > 0 || !manifest.complete ? 2 : 0;
}

function names(value: string | undefined, option: string): string[] | undefined {
  if (value === undefined) return undefined;
  const list = value.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = list.filter((name) => !GROUPS.includes(name));
  if (list.length === 0 || unknown.length > 0) {
    const similar = GROUPS.filter((name) => unknown.some((wrong) => wrong.length >= 4 && name.startsWith(wrong.toLowerCase().slice(0, 4))));
    const hint = similar.length ? ` Similar names: ${similar.join(", ")}.` : "";
    throw new FatalError(`${option} does not know "${unknown.join(", ")}".${hint} ${SEE_HELP}`);
  }
  return list;
}

async function askToken(): Promise<string> {
  if (!process.stdin.isTTY) throw new FatalError("No token. Set the BEXIO_TOKEN environment variable.");
  process.stderr.write("bexio token (hidden, from https://developer.bexio.com/pat): ");
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({ input: process.stdin, output: muted, terminal: true });
  prompt.once("SIGINT", () => process.exit(1));
  const token = await prompt.question("");
  prompt.close();
  process.stderr.write("\n");
  return token;
}

function print(text: string): number {
  console.log(text);
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (error: unknown) => {
    console.error(plain(describe(error)));
    process.exitCode = 1;
  },
);
