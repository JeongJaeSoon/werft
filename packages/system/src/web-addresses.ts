import { createHash } from "node:crypto";

/** A longer address is none: no page's own is. */
const MAX_ADDRESS_LENGTH = 4_096;

/**
 * A web address in the one spelling two are compared in: read over TLS, as a
 * page is, and without the fragment, which no request carries. Null for
 * anything that is none, or that names a user.
 */
export function webAddressOf(raw: string): string | null {
  if (raw.length > MAX_ADDRESS_LENGTH) return null;
  const url = URL.parse(raw);
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname === ""
  ) {
    return null;
  }
  url.protocol = "https:";
  url.hash = "";
  return url.href.length > MAX_ADDRESS_LENGTH ? null : url.href;
}

const WITH_SCHEME = /https?:\/\/[^\s<>"'`|\\^{}]+/gi;
// A name of two labels or more, not in the middle of a word or a path.
const BARE =
  /(?<![\p{L}\p{N}_@/.:%-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"'`|\\^{}]*)?/giu;
const TRAILING = /[.,;:!?*_~)\]。、，！？」』）】》]+$/u;
const OPENED_BY: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

/** The address without the punctuation of the sentence it stands in. */
function withoutTrailing(found: string): string {
  const seen: Record<string, number> = { "(": 0, ")": 0, "[": 0, "]": 0 };
  for (const one of found) if (one in seen) seen[one] = (seen[one] ?? 0) + 1;
  let end = found.length;
  for (; end > 0; end -= 1) {
    const last = found.charAt(end - 1);
    if (!TRAILING.test(last)) break;
    const opener = OPENED_BY[last];
    if (opener === undefined) continue;
    // `/wiki/A_(b)`: the bracket is the address's own.
    if ((seen[opener] ?? 0) >= (seen[last] ?? 0)) break;
    seen[last] = (seen[last] ?? 0) - 1;
  }
  return found.slice(0, end);
}

/** The address up to a bracket that closes one it did not open. */
function withinBrackets(found: string): string {
  const open: Record<string, number> = { "(": 0, "[": 0 };
  for (let at = 0; at < found.length; at += 1) {
    const one = found.charAt(at);
    if (one in open) open[one] = (open[one] ?? 0) + 1;
    const opener = OPENED_BY[one];
    if (opener === undefined) continue;
    if (open[opener] === 0) return found.slice(0, at);
    open[opener] = (open[opener] ?? 0) - 1;
  }
  return found;
}

/** What an address stands behind as a part of another. */
const GLUE = /[/=?&#]/;

/** Addresses run together, apart; one behind another's `/` or `=` is part of it. */
function apart(run: string): string[] {
  const found: string[] = [];
  for (const piece of run.split(/(?=https?:\/\/)/i)) {
    if (found.length > 0 && !GLUE.test(found.at(-1)?.slice(-1) ?? "")) {
      found.push(piece);
    } else found.push((found.pop() ?? "") + piece);
  }
  return found;
}

/**
 * The web addresses a text holds, as `webAddressOf` spells them. A particle
 * may stand right after one (`https://a.example/b를`), so one that runs on
 * past ASCII, or past the bracket it stands in, is read both ways. `bare`: a
 * name with no scheme counts too.
 */
export function webAddressesIn(
  text: string,
  { bare = false }: { bare?: boolean } = {},
): Set<string> {
  const found = new Set<string>();
  const add = (raw: string) => {
    for (const one of new Set([raw, raw.replaceAll("&amp;", "&")])) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the ASCII range
      for (const cut of [one, /^[\x00-\x7f]*/.exec(one)?.[0] ?? ""]) {
        for (const read of [cut, withinBrackets(cut)]) {
          const address = webAddressOf(withoutTrailing(read));
          if (address !== null) found.add(address);
        }
      }
    }
  };
  for (const [run] of text.matchAll(WITH_SCHEME)) {
    for (const raw of apart(run)) add(raw);
  }
  if (bare) {
    for (const [raw] of text.matchAll(BARE)) add(`https://${raw}`);
  }
  return found;
}

/** A text that is JSON itself, as many tools answer, is read as its values. */
function jsonIn(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** JSON within JSON is followed this far. */
const MAX_JSON_WITHIN = 3;

/** Every text in a JSON value. */
export function textsIn(value: unknown): string[] {
  const texts: string[] = [];
  const left: { value: unknown; within: number }[] = [{ value, within: 0 }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const { value: one, within } = next;
    if (typeof one === "string") {
      texts.push(one);
      const inner = within < MAX_JSON_WITHIN ? jsonIn(one) : undefined;
      if (inner !== undefined) left.push({ value: inner, within: within + 1 });
    } else if (typeof one === "object" && one !== null) {
      for (const held of Object.values(one)) left.push({ value: held, within });
    }
  }
  return texts;
}

/**
 * What an address in `webAddressOf`'s spelling is compared by: a digest, so
 * that nothing keeps the address itself.
 */
export const webAddressDigest = (address: string): string =>
  createHash("sha256").update(`address\n${address}`).digest("base64url");
