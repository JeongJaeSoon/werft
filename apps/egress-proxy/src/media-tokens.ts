import type { ReadingBudget } from "./pdf-file.ts";
import { pdfTokenBound } from "./pdf-tokens.ts";

/**
 * What one image is held at, whatever size its header gives. The most visual
 * tokens it costs any Claude model is 4,784, the high-resolution tier's cap
 * (https://platform.claude.com/docs/en/build-with-claude/vision, read
 * 2026-12-29). With the line the engine writes beside it, the dearest measured
 * that day was billed at 4,910: held above that, as a call that ends
 * unanswered is charged only a quarter of the line's bytes.
 */
const MAX_IMAGE_TOKENS = 5_100;
/**
 * The longest prompt any Claude model takes; a longer one is refused and not
 * billed (https://platform.claude.com/docs/en/build-with-claude/context-windows,
 * read 2026-12-29). Files past it say no more than it.
 */
const MAX_PROMPT_TOKENS = 1_000_000;
/**
 * What the PDFs of one request may take to read, which every other request
 * waits for. The bytes keep it to about a tenth of a second. The time is
 * a second guard, far past what those take, as a file's count must not hang
 * on how busy the proxy is.
 */
const PDF_READING_BYTES = 8 * 1024 * 1024;
const PDF_READING_MS = 500;
/** What each PDF takes of those bytes, however little is in it. */
const PDF_BYTES = 1024;

/** A Claude model by its own name or a route's (`anthropic/claude-…`). */
const CLAUDE = /(?:^|[/.])claude-/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item) => typeof item === "object" && item !== null)
    : [];

function isImage(head: Buffer): boolean {
  const text = head.toString("latin1");
  return (
    text.startsWith("\x89PNG\r\n\x1a\n") ||
    text.startsWith("\xff\xd8\xff") ||
    /^GIF8[79]a/.test(text) ||
    /^RIFF.{4}WEBP/s.test(text)
  );
}

/** Null for data that is not what its block says, or that is not read here. */
function tokensOf(
  type: unknown,
  data: string,
  budget: ReadingBudget,
): number | null {
  if (!BASE64.test(data)) return null;
  if (type === "image") {
    const head = Buffer.from(data.slice(0, 16), "base64");
    return isImage(head) ? MAX_IMAGE_TOKENS : null;
  }
  if (type !== "document") return null;
  budget.bytes -= PDF_BYTES;
  return budget.bytes < 0
    ? null
    : pdfTokenBound(Buffer.from(data, "base64"), budget);
}

/**
 * The base64 blocks of a Messages request where the model is shown them, a
 * message's content or a tool result's; anywhere else base64 is text to it.
 */
export function mediaBlocks(
  messages: unknown,
): { type: unknown; data: string }[] {
  return listOf(messages)
    .flatMap(({ content }) => listOf(content))
    .flatMap((block) =>
      block.type === "tool_result" ? listOf(block.content) : [block],
    )
    .flatMap(({ type, source }) => {
      const { type: kind, data } = (source ?? {}) as Record<string, unknown>;
      return kind === "base64" && typeof data === "string"
        ? [{ type, data }]
        : [];
    });
}

/**
 * The images and PDFs a Messages request to a Claude model carries as base64:
 * the most tokens they cost, and the bytes of the request that are theirs.
 * One that cannot be read is in neither.
 */
export function mediaIn(
  model: string,
  messages: unknown,
): { tokens: number; bytes: number } {
  const media = { tokens: 0, bytes: 0 };
  if (!CLAUDE.test(model)) return media;
  const budget = {
    bytes: PDF_READING_BYTES,
    until: performance.now() + PDF_READING_MS,
  };
  for (const { type, data } of mediaBlocks(messages)) {
    const tokens = tokensOf(type, data, budget);
    if (tokens === null) continue;
    media.tokens = Math.min(media.tokens + tokens, MAX_PROMPT_TOKENS);
    media.bytes += data.length;
  }
  return media;
}
