export const PROMPT_META_BLOCK = "prompt.meta";

const DATE_TOKEN = /<!date\^\d+\^\{date_short_pretty\} \{time\}\|[^>]*>/;

export function slackDate(iso: string): string {
  const seconds = Math.floor(Date.parse(iso) / 1000);
  return Number.isFinite(seconds)
    ? `<!date^${seconds}^{date_short_pretty} {time}|${iso}>`
    : iso;
}

type MetaBlock = {
  block_id?: unknown;
  elements?: { type: string; text: string }[];
};

/** A posted card's blocks with its expiry line naming `expiresAt`. */
export function withPromptExpiry(
  blocks: unknown[],
  expiresAt: string,
): unknown[] {
  return blocks.map((block) => {
    const meta = block as MetaBlock;
    if (meta.block_id !== PROMPT_META_BLOCK) return block;
    return {
      ...meta,
      elements: meta.elements?.map((element) => ({
        ...element,
        text: element.text.replace(DATE_TOKEN, () => slackDate(expiresAt)),
      })),
    };
  });
}
