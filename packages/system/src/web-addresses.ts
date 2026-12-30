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

/** Every text and number in a JSON value, and the names it is under. */
export function textsIn(value: unknown): { values: string[]; names: string[] } {
  const values: string[] = [];
  const names: string[] = [];
  const left: { value: unknown; within: number }[] = [{ value, within: 0 }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const { value: one, within } = next;
    if (typeof one === "number") values.push(String(one));
    else if (typeof one === "string") {
      values.push(one);
      const inner = within < MAX_JSON_WITHIN ? jsonIn(one) : undefined;
      if (inner !== undefined) left.push({ value: inner, within: within + 1 });
    } else if (typeof one === "object" && one !== null) {
      for (const [name, held] of Object.entries(one)) {
        if (!Array.isArray(one)) names.push(name);
        left.push({ value: held, within });
      }
    }
  }
  return { values, names };
}

/** The text, and it with its escapes read back once, twice, and so on. */
function readBack(text: string): string[] {
  const reads = [text];
  for (let read = text; reads.length <= 5; reads.push(read)) {
    const next = read.replace(/(?:%[0-9a-f]{2})+/gi, (escaped) => {
      try {
        return decodeURIComponent(escaped);
      } catch {
        return escaped;
      }
    });
    if (next === read) break;
    read = next;
  }
  return reads;
}

/** Escapes read back, however often a text was escaped, and in one case. */
function plain(text: string): string {
  const read = readBack(text.replaceAll("+", " ")).at(-1) ?? "";
  return read.normalize("NFC").trim().toLowerCase();
}

const digest = (kind: string, text: string) =>
  createHash("sha256").update(`${kind}\n${text}`).digest("base64url");

/**
 * An address as it is still known by once a tool or a page has written it its
 * own way: its host, and of the rest the letters and digits, in one case and
 * with their escapes read back.
 */
function lettersOf(address: string): string {
  const url = new URL(address);
  const rest = plain(url.pathname + url.search).replace(/[^\p{L}\p{N}]+/gu, "");
  return rest === "" ? url.host : `${url.host}/${rest}`;
}

/**
 * What an address is compared by: `exact`, its host and each value behind its
 * `?` are digests; `letters` is a text, as its beginnings are compared too.
 */
export type WebAddressDigests = {
  address: string;
  exact: string;
  letters: string;
  host: string;
  values: readonly string[];
};

/** Of an address in `webAddressOf`'s spelling. */
export function webAddressDigests(address: string): WebAddressDigests {
  const url = new URL(address);
  const query = url.search.slice(1);
  const behind = [
    query,
    ...query.split("&").map((part) => part.slice(part.indexOf("=") + 1)),
  ].map(plain);
  return {
    address,
    exact: digest("address", address),
    letters: lettersOf(address),
    host: digest("host", url.hostname),
    values: [...new Set(behind)]
      .filter((value) => value !== "")
      .map((value) => digest("value", value)),
  };
}

/** The `exact` of each address this one goes on from, by how it is spelled. */
export function addressesWithin(address: string): Map<string, string> {
  const within = new Map<string, string>();
  const hash = createHash("sha256").update("address\n");
  let read = 0;
  const upTo = (end: number) => {
    hash.update(address.slice(read, end));
    read = end;
    within.set(hash.copy().digest("base64url"), address.slice(0, end));
  };
  for (const { index } of address.matchAll(
    /(?:%[0-9A-F]{2})+|[^A-Za-z0-9%]/g,
  )) {
    if (index < "https://".length) continue;
    if (index > read) upTo(index);
    if (address[index] !== "%") upTo(index + 1);
  }
  if (read < address.length) upTo(address.length);
  return within;
}

/** What went into a tool: the addresses in it, and a digest of each value. */
export type GivenDigests = {
  addresses: readonly string[];
  values: readonly string[];
};

const STARTS = /^https?:\/\//i;
/** A bare name whose path is escaped, as one stands behind another's `?`. */
const ESCAPED_BARE =
  /(?<![\p{L}\p{N}_@/.:%-])(?:[a-z0-9-]+\.)+[a-z]{2,}%[^\s<>"'`|\\^{}&=]*/giu;

/** A bare name as another's value, up to the next of its values. */
const BARE_BEHIND =
  /(?<=[?&=])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"'`|\\^{}&]*)?/giu;

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  colon: ":",
  period: ".",
  sol: "/",
};

/** The text as one that takes its formatting and entities away shows it. */
const unmarked = (text: string) =>
  text
    .replace(
      /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|colon|period|sol));/gi,
      (written, hex, decimal, name) => {
        if (name !== undefined) return NAMED[name.toLowerCase()] ?? written;
        const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
        return code <= 0x10ffff ? String.fromCodePoint(code) : written;
      },
    )
    .replace(/[*_~`\\\u00ad\u200b-\u200d\u2060\ufeff]/g, "");

/**
 * Every address the assistant wrote in these texts, whoever shows them: one
 * with formatting inside it, which a reader may be shown without.
 */
export function writtenAddressesIn(texts: readonly string[]): Set<string> {
  const written = addressesInside(texts);
  const others = texts
    .map((text) => ({ text, shown: unmarked(text) }))
    .flatMap(({ text, shown }) => (shown === text ? [] : [shown]));
  if (others.length === 0) return written;
  const known = new Set([...written].map(lettersOf));
  for (const one of addressesInside(others)) {
    if (!known.has(lettersOf(one))) written.add(one);
  }
  return written;
}

/**
 * The addresses in these texts, one inside another's path or query too,
 * escaped or not: a server may hand back that one alone.
 */
function addressesInside(texts: readonly string[]): Set<string> {
  const written = new Set<string>();
  const add = (text: string) => {
    for (const one of webAddressesIn(text, { bare: true })) written.add(one);
  };
  const left = [...texts];
  for (const text of texts) {
    add(text);
    const parts = text.split(/(?=https?:\/\/)/i);
    // One glued behind another; the first of them runs on, and is found above.
    for (const [at, part] of parts.entries()) {
      if (GLUE.test(parts[at - 1]?.slice(-1) ?? "")) add(part);
    }
    for (const [raw] of text.matchAll(BARE_BEHIND)) add(raw);
  }
  for (let text = left.pop(); text !== undefined; text = left.pop()) {
    // An escaped one ends where the value it stands in does.
    const pieces = text.split(/[?&]/);
    if (pieces.length > 1) for (const piece of pieces) left.push(piece);
    // Read back no further than where one shows: its own escapes are its own.
    for (const read of pieces.length > 1 ? [text] : readBack(text)) {
      const parts = read.split(/(?=https?:\/\/)/i);
      const inner = STARTS.test(text) ? parts.slice(1) : parts;
      if (inner.length === 0 || (parts.length === 1 && !STARTS.test(read))) {
        continue;
      }
      for (const part of inner) {
        // One that stands as it is was found above, with what follows it.
        if (read !== text && STARTS.test(part)) add(part);
        if (part !== text) left.push(part);
      }
      break;
    }
    for (const [raw] of text.matchAll(ESCAPED_BARE)) {
      add(readBack(raw).find((read) => !/^[a-z0-9.-]+%/i.test(read)) ?? raw);
    }
  }
  return written;
}

export function givenDigests(input: unknown): GivenDigests {
  const { values, names } = textsIn(input);
  return {
    addresses: [...writtenAddressesIn([...values, ...names])],
    values: [...new Set(values.map(plain))]
      .filter((value) => value !== "")
      .map((value) => digest("value", value)),
  };
}
