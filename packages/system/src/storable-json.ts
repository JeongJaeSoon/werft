const NUL = String.fromCharCode(0);
/** What stands for a character PostgreSQL cannot hold. */
export const REPLACEMENT = String.fromCharCode(0xfffd);
// Under the u flag a pair is one code point, so only an unpaired surrogate matches.
const UNPAIRED_SURROGATE = /\p{Surrogate}/gu;
const storableText = (text: string) =>
  text.replace(UNPAIRED_SURROGATE, REPLACEMENT).replaceAll(NUL, REPLACEMENT);

/**
 * A `JSON.parse` reviver. PostgreSQL holds a NUL in neither text nor jsonb,
 * jsonb refuses an unpaired surrogate, and a model can put either in anything
 * a worker reports: stored as sent, the write fails and the turn with it.
 * Every string and key gets the replacement character instead.
 */
export function storable(_key: string, value: unknown): unknown {
  if (typeof value === "string") return storableText(value);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const entries = Object.entries(value);
  return entries.some(([key]) => storableText(key) !== key)
    ? Object.fromEntries(
        entries.map(([key, held]) => [storableText(key), held]),
      )
    : value;
}
