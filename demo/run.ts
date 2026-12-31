/** Runs a real export against an invented company, so you can see the result without a bexio account. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { startMock } from "../test/mock-bexio.ts";

const mock = await startMock();
const child = spawn(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "--out", "demo-output"], {
  env: { ...process.env, BEXIO_TOKEN: "demo", BEXIO_API_URL: mock.url },
  stdio: "inherit",
});
child.on("close", async (code) => {
  await mock.close();
  process.exitCode = code ?? 1;
});
