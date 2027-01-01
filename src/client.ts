/** Read-only bexio API client. It has no way to send anything other than GET. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Row = { [key: string]: Json };
export type Query = Record<string, string | number | boolean>;

/** The API answered with an error status that affects this request only. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, path: string, detail: string) {
    super(`${path} answered HTTP ${status}${detail ? `: ${detail}` : ""}`);
    this.status = status;
  }

  /** The module is not booked, or the user behind the token may not see it. */
  get isNoAccess(): boolean {
    return this.status === 403 || this.status === 404;
  }
}

/** Nothing further can succeed (bad token, blocked, cancelled): stop the whole export. */
export class FatalError extends Error {}

export interface ClientOptions {
  token: string;
  baseUrl?: string;
  signal?: AbortSignal;
  onWait?: (seconds: number) => void;
  /** Multiplies every wait. Tests set it to a small value. */
  waitScale?: number;
}

const DEFAULT_BASE_URL = "https://api.bexio.com";
const TIMEOUT_MS = 120_000;
const MAX_TRANSIENT_RETRIES = 3;
/** bexio may block a client that keeps calling after a 429, so give up early. */
const MAX_RATE_LIMIT_HITS = 3;
const RATE_LIMIT_RESERVE = 6;
const MAX_WAIT_SECONDS = 3600;

export class BexioClient {
  requests = 0;
  readonly #options: ClientOptions;
  readonly #baseUrl: string;
  readonly #token: string;
  #pauseUntil = 0;
  #consecutiveRateLimits = 0;
  #lastRateLimitAt = 0;

  constructor(options: ClientOptions) {
    this.#token = cleanToken(options.token);
    this.#options = options;
    this.#baseUrl = checkBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  }

  async getJson(path: string, query: Query = {}): Promise<{ body: Json; headers: Headers }> {
    const { bytes, headers } = await this.getBytes(path, query, "application/json");
    if (bytes.length === 0) return { body: null, headers };
    try {
      return { body: JSON.parse(bytes.toString("utf8")) as Json, headers };
    } catch {
      throw new Error(`${path} did not answer with JSON`);
    }
  }

  async getBytes(
    path: string,
    query: Query = {},
    accept = "application/json, text/plain, */*",
  ): Promise<{ bytes: Buffer; headers: Headers }> {
    const url = new URL(this.#baseUrl + path);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));

    for (let failures = 0; ; ) {
      await this.#waitForTurn();
      let status: number;
      let headers: Headers;
      let bytes: Buffer;
      const startedAt = performance.now();
      try {
        this.requests++;
        const signals = [AbortSignal.timeout(TIMEOUT_MS)];
        if (this.#options.signal) signals.push(this.#options.signal);
        const response = await fetch(url, {
          headers: { Accept: accept, Authorization: `Bearer ${this.#token}` },
          signal: AbortSignal.any(signals),
        });
        status = response.status;
        headers = response.headers;
        bytes = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        this.#throwIfCancelled();
        if (++failures > MAX_TRANSIENT_RETRIES) {
          // Without this, a lost connection would fail every remaining document one by one.
          if (!(await this.#online())) {
            throw new FatalError("bexio can no longer be reached. Check your internet connection, then run the same command again to continue.");
          }
          throw new Error(`${path} could not be reached: ${describe(error)}`);
        }
        await this.#sleep(2 ** failures);
        continue;
      }

      if (status === 429) {
        // Requests that were already running when the limit hit all fail together: count them once.
        if (startedAt > this.#lastRateLimitAt) this.#consecutiveRateLimits++;
        this.#lastRateLimitAt = performance.now();
        if (this.#consecutiveRateLimits > MAX_RATE_LIMIT_HITS) {
          throw new FatalError("bexio keeps rejecting requests because of its rate limit. Try again later.");
        }
        this.#pause((resetSeconds(headers) ?? 60) + 1);
        continue;
      }
      this.#consecutiveRateLimits = 0;
      const remaining = Number(headers.get("ratelimit-remaining") ?? NaN);
      if (remaining <= RATE_LIMIT_RESERVE) this.#pause((resetSeconds(headers) ?? 5) + 1);

      if (status === 401) {
        throw new FatalError(
          "bexio rejected the token. It may have expired: personal access tokens last 60 days. " +
            "Create a new one at https://developer.bexio.com/pat",
        );
      }
      if (status >= 500 && ++failures <= MAX_TRANSIENT_RETRIES) {
        await this.#sleep(2 ** failures);
        continue;
      }
      if (status < 200 || status > 299) throw new ApiError(status, path, errorDetail(bytes));
      return { bytes, headers };
    }
  }

  /** Any answer at all counts, whatever its status. Sent without the token. */
  async #online(): Promise<boolean> {
    try {
      const response = await fetch(this.#baseUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      await response.body?.cancel();
      return true;
    } catch {
      return false;
    }
  }

  #pause(seconds: number): void {
    if (seconds > MAX_WAIT_SECONDS) {
      throw new FatalError(`bexio asks to wait ${Math.ceil(seconds / 60)} minutes. Try again later.`);
    }
    const until = Date.now() + seconds * 1000 * (this.#options.waitScale ?? 1);
    if (until > this.#pauseUntil) {
      this.#pauseUntil = until;
      this.#options.onWait?.(seconds);
    }
  }

  async #waitForTurn(): Promise<void> {
    this.#throwIfCancelled();
    for (let wait; (wait = this.#pauseUntil - Date.now()) > 0; ) await this.#delay(wait);
  }

  #sleep(seconds: number): Promise<void> {
    return this.#delay(seconds * 1000 * (this.#options.waitScale ?? 1));
  }

  async #delay(ms: number): Promise<void> {
    const signal = this.#options.signal;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    });
    this.#throwIfCancelled();
  }

  #throwIfCancelled(): void {
    if (this.#options.signal?.aborted) throw new FatalError("Cancelled.");
  }
}

/**
 * The token is pasted at a hidden prompt, so a slip cannot be seen. Harmless extras are dropped.
 * Anything else that cannot be sent in a header is refused here, because fetch would fail on it
 * in a way that looks like a lost connection. The messages never contain any part of the token.
 */
function cleanToken(raw: string): string {
  let token = raw.trim().replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  token = token.replace(/^bearer(\s+|$)/i, "").replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  if (!token) throw new FatalError("The bexio token is empty.");
  if (/\s/.test(token)) {
    throw new FatalError("The bexio token contains a space or a line break. Copy it again in one piece, without anything around it.");
  }
  if (/[^\x21-\x7e]/.test(token)) {
    throw new FatalError("The bexio token contains a character that cannot be part of a token. Copy it again, without anything around it.");
  }
  return token;
}

function checkBaseUrl(value: string): string {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new FatalError("The API address must use https.");
  return value.replace(/\/+$/, "");
}

function resetSeconds(headers: Headers): number | undefined {
  const raw = headers.get("ratelimit-reset") ?? headers.get("retry-after");
  const value = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(value) || value < 0) return undefined;
  // Some servers send a point in time instead of a number of seconds.
  return value > 1e9 ? Math.max(0, value - Date.now() / 1000) : value;
}

function errorDetail(bytes: Buffer): string {
  try {
    const body = JSON.parse(bytes.toString("utf8")) as { message?: unknown };
    return typeof body.message === "string" ? body.message.slice(0, 200) : "";
  } catch {
    return "";
  }
}

export function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

/** Names come from other people, such as the sender of a file. They must not be able to control the terminal. */
export function plain(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}
