/** One line that counts up while a long area is running. Silent when the output goes to a file. */
export class Progress {
  readonly #out: NodeJS.WriteStream;
  #shown = false;
  #lastAt = 0;

  constructor(out: NodeJS.WriteStream) {
    this.#out = out;
  }

  update(what: string, done: number, total: number): void {
    const now = Date.now();
    if (!this.#out.isTTY || now - this.#lastAt < 200) return;
    this.#lastAt = now;
    this.#out.write(`\r\x1b[K  ${what}: ${done} of ${total}`);
    this.#shown = true;
  }

  clear(): void {
    if (this.#shown) this.#out.write("\r\x1b[K");
    this.#shown = false;
  }
}
