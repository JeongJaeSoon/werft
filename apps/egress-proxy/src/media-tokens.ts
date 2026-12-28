import { pdfTokenBound, type ReadingBudget } from "./pdf-tokens.ts";

/**
 * The most visual tokens one image costs any Claude model: the high-resolution
 * tier's cap, larger images being scaled down to it
 * (https://platform.claude.com/docs/en/build-with-claude/vision, read
 * 2026-12-29). An image is counted at it whatever size its header gives.
 */
const MAX_IMAGE_TOKENS = 4_784;
/**
 * The longest prompt any Claude model takes; a longer one is refused and not
 * billed (https://platform.claude.com/docs/en/build-with-claude/context-windows,
 * read 2026-12-29). A bound past it, of a long PDF, says no more than it.
 */
const MAX_PROMPT_TOKENS = 1_000_000;
/** What the PDFs of one request may take to read, so a crafted one ends soon. */
const PDF_READING_BYTES = 16 * 1024 * 1024;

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
  return type === "document"
    ? pdfTokenBound(Buffer.from(data, "base64"), budget)
    : null;
}

/**
 * The images and PDFs a Messages request to a Claude model carries as base64:
 * the most tokens they cost, and the bytes of the request that are theirs.
 * Only where the model is shown them, a message's content or a tool result's;
 * base64 anywhere else is text to it. One that cannot be read is in neither.
 */
export function mediaIn(
  model: string,
  messages: unknown,
): { tokens: number; bytes: number } {
  const media = { tokens: 0, bytes: 0 };
  if (!CLAUDE.test(model)) return media;
  const budget = { bytes: PDF_READING_BYTES };
  const blocks = listOf(messages)
    .flatMap((message) => listOf(message.content))
    .flatMap((block) =>
      block.type === "tool_result" ? listOf(block.content) : [block],
    );
  for (const { type, source } of blocks) {
    const { type: kind, data } = (source ?? {}) as Record<string, unknown>;
    if (kind !== "base64" || typeof data !== "string") continue;
    const tokens = tokensOf(type, data, budget);
    if (tokens === null) continue;
    media.tokens = Math.min(media.tokens + tokens, MAX_PROMPT_TOKENS);
    media.bytes += data.length;
  }
  return media;
}
