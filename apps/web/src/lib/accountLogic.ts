/** First grapheme of the display name, uppercased — the avatar fallback glyph. */
export function accountInitial(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toUpperCase() : "?";
}
