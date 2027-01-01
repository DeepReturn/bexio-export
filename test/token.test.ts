import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { BexioClient, FatalError } from "../src/client.ts";

const GOOD = "abc.DEF-123_xyz";

/** Answers every request with the Authorization header it received. */
async function sentHeader(token: string): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.headers.authorization ?? ""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const client = new BexioClient({ token, baseUrl: `http://127.0.0.1:${address.port}`, waitScale: 0.001 });
    return String((await client.getJson("/x")).body);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("harmless extras around the token are dropped", async () => {
  for (const raw of [GOOD, `  ${GOOD}\n`, `"${GOOD}"`, `'${GOOD}'`, `Bearer ${GOOD}`, ` "bearer  ${GOOD}" \r\n`]) {
    assert.equal(await sentHeader(raw), `Bearer ${GOOD}`);
  }
});

test("a token that cannot be sent is refused at once, without revealing it", () => {
  const bad = ["abc def", "abc\ndef", "abc\tdef", "abc\u2026", "\u201cabcdef\u201d", "abc\u0000def", "abc\u00e4def", "abc\u007fdef"];
  for (const raw of bad) {
    assert.throws(
      () => new BexioClient({ token: raw }),
      (error: unknown) => {
        assert.ok(error instanceof FatalError);
        assert.doesNotMatch(error.message, /abc|def/);
        return true;
      },
    );
  }
});

test("an empty token is refused", () => {
  for (const raw of ["", "  \n", '""', "Bearer "]) {
    assert.throws(() => new BexioClient({ token: raw }), /token is empty/);
  }
});
