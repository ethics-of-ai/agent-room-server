import { z } from "zod";
import type { LanguageServicePosition, LanguageServiceRange } from "../../domain/languageService";

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * A string schema that refuses values over `maxBytes` UTF-8 bytes with `message`. It checks
 * the byte bound only; pass a `base` such as `z.string().min(1)` for other string checks,
 * which run first.
 */
export function boundedUtf8String(maxBytes: number, message: string, base: z.ZodString = z.string()) {
  return base.refine((value) => utf8Bytes(value) <= maxBytes, message);
}

export function clampUtf8(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maxBytes) return { value, truncated: false };
  let end = maxBytes;
  // If the first excluded byte is a continuation byte, the byte ceiling split
  // one scalar. Back up to that scalar's leading byte before decoding.
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return { value: encoded.subarray(0, end).toString("utf8"), truncated: true };
}

/**
 * Where each line of a text starts, built once so each position check costs one slice
 * instead of a split of the whole document.
 */
export class TextLines {
  private readonly starts: number[] = [0];

  private constructor(readonly text: string) {
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
      this.starts.push(index + 1);
    }
  }

  static of(text: string): TextLines {
    return new TextLines(text);
  }

  get count(): number {
    return this.starts.length;
  }

  /** Line `index` without its line break. */
  line(index: number): string {
    const end = index + 1 < this.starts.length ? this.starts[index + 1] - 1 : this.text.length;
    return this.text.slice(this.starts[index], end);
  }
}

export function validPosition(text: string | TextLines, position: LanguageServicePosition): boolean {
  const lines = typeof text === "string" ? TextLines.of(text) : text;
  if (!Number.isSafeInteger(position.line) || !Number.isSafeInteger(position.character)) return false;
  if (position.line < 0 || position.line >= lines.count || position.character < 0) return false;
  const raw = lines.line(position.line);
  const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  // JavaScript string lengths count UTF-16 code units, which is exactly LSP's
  // frozen coordinate space. A surrogate pair therefore advances by two, but
  // a position between its high and low surrogates is not a text boundary.
  if (position.character > line.length) return false;
  if (position.character > 0 && position.character < line.length) {
    const previous = line.charCodeAt(position.character - 1);
    const current = line.charCodeAt(position.character);
    if (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff) return false;
  }
  return true;
}

export function comparePositions(left: LanguageServicePosition, right: LanguageServicePosition): number {
  return left.line - right.line || left.character - right.character;
}

export function validRange(text: string | TextLines, range: LanguageServiceRange): boolean {
  const lines = typeof text === "string" ? TextLines.of(text) : text;
  return validPosition(lines, range.start)
    && validPosition(lines, range.end)
    && comparePositions(range.start, range.end) <= 0;
}
