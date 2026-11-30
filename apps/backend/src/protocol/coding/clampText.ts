/** The longest free-text field a live coding event or a stored checklist carries. */
export const MAX_TEXT_LENGTH = 1_000;

/**
 * Cuts on a code-point boundary. The text travels inside a whole JSON payload,
 * and a lone surrogate would make that payload invalid UTF-8 for strict
 * decoders.
 */
export function clampText(value: string, maxLength = MAX_TEXT_LENGTH): string {
  if (value.length <= maxLength) return value;
  const cut = value.slice(0, maxLength);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
