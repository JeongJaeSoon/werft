/**
 * `text` cut to at most `max` UTF-16 units, never inside a surrogate pair:
 * PostgreSQL refuses a JSON string that ends in half of one. A surrogate that
 * stands alone anywhere in the text, which a server's JSON can carry, becomes
 * U+FFFD for the same reason.
 */
export function cutText(text: string, max: number): string {
  let cut = "";
  for (const point of text) {
    if (cut.length + point.length > max) break;
    const unit = point.charCodeAt(0);
    cut +=
      point.length === 1 && unit >= 0xd800 && unit <= 0xdfff
        ? String.fromCharCode(0xfffd)
        : point;
  }
  return cut;
}
