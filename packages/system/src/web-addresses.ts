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
  let kept = found;
  for (;;) {
    const last = kept.at(-1) ?? "";
    if (!TRAILING.test(last)) return kept;
    const opener = OPENED_BY[last];
    // `/wiki/A_(b)`: the bracket is the address's own.
    if (
      opener !== undefined &&
      kept.split(opener).length >= kept.split(last).length
    ) {
      return kept;
    }
    kept = kept.slice(0, -1);
  }
}

/**
 * The web addresses a text holds, as `webAddressOf` spells them. A particle
 * may stand right after one (`https://a.example/b를`), so one that runs on
 * past ASCII is read both ways. `bare`: a name with no scheme counts too.
 */
export function webAddressesIn(
  text: string,
  { bare = false }: { bare?: boolean } = {},
): Set<string> {
  const found = new Set<string>();
  const add = (raw: string) => {
    for (const one of [raw, raw.replaceAll("&amp;", "&")]) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the ASCII range
      for (const cut of [one, /^[\x00-\x7f]*/.exec(one)?.[0] ?? ""]) {
        const address = webAddressOf(withoutTrailing(cut));
        if (address !== null) found.add(address);
      }
    }
  };
  for (const [raw] of text.matchAll(WITH_SCHEME)) add(raw);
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
 * What an address is compared by, without the address: `exact` to the
 * character, `loose` whatever its escapes and case, its host, and each value
 * behind its `?`.
 */
export type WebAddressDigests = {
  exact: string;
  loose: string;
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
    exact: digest("address", address),
    loose: digest("loose", plain(address.slice("https://".length))),
    host: digest("host", url.hostname),
    values: [...new Set(behind)]
      .filter((value) => value !== "")
      .map((value) => digest("value", value)),
  };
}

/** What went into a tool: the addresses in it, and each of its values. */
export type GivenDigests = {
  addresses: readonly Omit<WebAddressDigests, "values">[];
  values: readonly string[];
};

const STARTS = /^https?:\/\//i;
/** A bare name whose path is escaped, as one stands behind another's `?`. */
const ESCAPED_BARE =
  /(?<![\p{L}\p{N}_@/.:%-])(?:[a-z0-9-]+\.)+[a-z]{2,}%[^\s<>"'`|\\^{}&=]*/giu;

/**
 * Every address the assistant wrote in these texts, one inside another's path
 * or query too, escaped or not: a server may hand back that one alone.
 */
export function writtenAddressesIn(texts: readonly string[]): Set<string> {
  const written = new Set<string>();
  const add = (text: string) => {
    for (const one of webAddressesIn(text, { bare: true })) written.add(one);
  };
  const left = [...texts];
  for (const text of texts) add(text);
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
        if (STARTS.test(part)) add(part);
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
    addresses: [...writtenAddressesIn([...values, ...names])].map((address) => {
      const { exact, loose, host } = webAddressDigests(address);
      return { exact, loose, host };
    }),
    values: [...new Set(values.map(plain))]
      .filter((value) => value !== "")
      .map((value) => digest("value", value)),
  };
}
