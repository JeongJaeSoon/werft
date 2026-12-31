import { webAddressOf } from "@werft-ai/system/web-addresses";

/** A page's text as the model is given it; what follows is left out. */
export const WEB_PAGE_TEXT_CHARS = 50_000;

/** The kinds of content read as text; anything else is not. */
const TEXT_TYPES =
  /^(?:text\/[\w.+-]+|application\/(?:[\w.+-]+\+)?(?:json|xml|javascript|yaml|x-ndjson))$/;
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

/** Elements whose content is no text of the page. */
const UNREAD = "script, style, noscript, template, svg, iframe, object";
/** Elements that begin and end a line. */
const BLOCKS =
  "address, article, aside, blockquote, br, dd, div, dl, dt, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, title, tr, ul";

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  middot: "·",
  bull: "•",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  times: "×",
  yen: "¥",
  euro: "€",
  pound: "£",
};

/** The rewriter hands on a text and an attribute as the page wrote them. */
function decoded(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi,
    (written, hex, decimal, name) => {
      if (name !== undefined) return ENTITIES[name] ?? written;
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );
}

/** An address as it can stand in a text and be read back whole. */
const inText = (address: string) =>
  address.replace(/['"`|\\^{}<>()[\]]/g, (one) => {
    const code = one.charCodeAt(0).toString(16).toUpperCase();
    return `%${code}`;
  });

/** The address `href` leads to from `base`; null where no page is. */
function linkOf(href: string, base: string): string | null {
  const url = URL.parse(decoded(href).trim(), base);
  return url === null ? null : webAddressOf(inText(url.href));
}

function htmlText(html: string, address: string): string {
  const lines: string[] = [];
  let line = "";
  let unread = 0;
  let asWritten = 0;
  let base = address;
  let raw = "";
  const flush = () => {
    const words = decoded(raw);
    line += asWritten > 0 ? words : words.replace(/\s+/g, " ");
    raw = "";
  };
  const endLine = () => {
    flush();
    if (line.trim() !== "") {
      lines.push(asWritten > 0 ? line.trimEnd() : line.trim());
    }
    line = "";
  };
  // One with no end tag (`<br>`) has no end to wait for.
  const atEnd = (
    element: HTMLRewriterTypes.Element,
    then: () => void,
  ): boolean => {
    if (element.selfClosing || !element.canHaveContent) return false;
    element.onEndTag(then);
    return true;
  };
  new HTMLRewriter()
    .on("base[href]", {
      element(element) {
        const href = element.getAttribute("href") ?? "";
        base = URL.parse(decoded(href), address)?.href ?? base;
      },
    })
    .on(UNREAD, {
      element(element) {
        flush();
        if (
          atEnd(element, () => {
            unread -= 1;
          })
        ) {
          unread += 1;
        }
      },
    })
    .on(BLOCKS, {
      element(element) {
        endLine();
        const pre = element.tagName === "pre";
        const ends = atEnd(element, () => {
          endLine();
          if (pre) asWritten -= 1;
        });
        if (pre && ends) asWritten += 1;
      },
    })
    .on("td, th", {
      element(element) {
        atEnd(element, () => {
          raw += " ";
        });
      },
    })
    .on("a[href]", {
      element(element) {
        const link = linkOf(element.getAttribute("href") ?? "", base);
        if (link === null || unread > 0) return;
        flush();
        if (
          atEnd(element, () => {
            flush();
            line += `](${link})`;
          })
        ) {
          line += "[";
        }
      },
    })
    .onDocument({
      text(chunk) {
        if (unread === 0) raw += chunk.text;
        if (chunk.lastInTextNode) flush();
      },
    })
    .transform(html);
  endLine();
  return lines.join("\n");
}

/** The charset the answer or the head of the page names; UTF-8 for none. */
function decode(body: Uint8Array, type: string, html: boolean): string {
  const head = html
    ? new TextDecoder("latin1").decode(body.subarray(0, 1_024))
    : "";
  const named =
    /;\s*charset="?([\w.:-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?\s*([\w.:-]+)/i.exec(head)?.[1] ??
    "utf-8";
  try {
    // biome-ignore lint/suspicious/noExplicitAny: Bun's list of labels is shorter than what it reads
    return new TextDecoder(named as any).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

/**
 * The text of an address's answer, with each link's address beside its
 * words; null for content that is no text.
 */
export function webPageText(answer: {
  address: string;
  type: string;
  body: Uint8Array;
}): { text: string; cut: boolean } | null {
  const mime = (answer.type.split(";")[0] ?? "").trim().toLowerCase();
  if (!HTML_TYPES.has(mime) && !TEXT_TYPES.test(mime)) return null;
  const html = HTML_TYPES.has(mime);
  const written = decode(answer.body, answer.type, html);
  const text = html ? htmlText(written, answer.address) : written.trim();
  if (text.length <= WEB_PAGE_TEXT_CHARS) return { text, cut: false };
  // Back to a space, so that no address is cut into another.
  const kept = text.slice(0, WEB_PAGE_TEXT_CHARS);
  return { text: kept.replace(/\S*$/, "").trimEnd(), cut: true };
}
