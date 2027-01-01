import type { Json, Row } from "./client.ts";
import { isRow } from "./paging.ts";

export function toCsv(rows: Row[], delimiter: string): string {
  const flat = rows.map((row) => flatten(row));
  const columns = [...new Set(flat.flatMap((row) => Object.keys(row)))];
  const lines = [columns.map(guardFormula), ...flat.map((row) => columns.map((column) => row[column] ?? ""))];
  // Excel needs the byte order mark to read umlauts correctly.
  return "\uFEFF" + lines.map((cells) => cells.map((cell) => escape(cell, delimiter)).join(delimiter)).join("\r\n") + "\r\n";
}

function flatten(row: Row, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [key, value] of Object.entries(row)) {
    if (isRow(value)) flatten(value, `${prefix}${key}.`, out);
    else out[prefix + key] = cellText(value);
  }
  return out;
}

function cellText(value: Json): string {
  if (value === null) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return guardFormula(typeof value === "string" ? value : JSON.stringify(value));
}

/** Text such as a contact name must not run as a formula when the file is opened in a spreadsheet. */
function guardFormula(text: string): string {
  const risky = /^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && !/^[+-][\d\s().,/-]*$/.test(text));
  return risky ? `'${text}` : text;
}

function escape(cell: string, delimiter: string): string {
  return cell.includes(delimiter) || /["\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}
