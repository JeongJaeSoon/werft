import type {
  SurfaceConversationScope,
  SurfaceOutboxBody,
} from "@werft-ai/platform";
import { slackPostAgain } from "./outbox-delivery.ts";
import { slackAiLabelText } from "./slack-ai-label.ts";
import { unescapeSlackText } from "./slack-entities.ts";

// Slack gives an emoji back by its name, so which one it is cannot be told.
const EMOJI =
  /(?:[0-9#*]\uFE0F?\u20E3|\p{Regional_Indicator}|\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\uFE0F\u200D]|:100:|:(?=[^:]*[a-z])[a-z0-9_+'-]+:)+/gu;
const ANY_EMOJI = "\uFFFC";
/** What Slack makes of a bare address in a post. */
const AUTO_LINK = /<(?:mailto:|tel:|https?:\/\/)([^|>]+)\|\1>/g;

/** A post's text with what Slack writes its own way made one. */
const asOne = (text: string) =>
  unescapeSlackText(text.replace(AUTO_LINK, "$1").replace(/[<>]/g, ""))
    .replace(/\s+/g, "")
    .replace(EMOJI, ANY_EMOJI);

/** The post's own words, without what Werft puts above and under them. */
function wordsIn(text: string, { locale }: SurfaceOutboxBody): string[] {
  const label = slackAiLabelText(locale);
  const at = text.lastIndexOf("\n\n");
  const last = text.slice(at + 2).split("\n");
  const line = last.at(-1) ?? "";
  const footed =
    at !== -1 &&
    last.length <= 2 &&
    [label, "Werft"].some(
      (said) => line === said || line.startsWith(`${said} · `),
    );
  const whole = footed ? [text, text.slice(0, at)] : [text];
  return whole.flatMap((said) => [
    said,
    said.replace(/^(?:&gt;|>) [^\n]*\n\n/, ""),
  ]);
}

/**
 * Whether a post's text says what the answer does, every word and mark of it;
 * an answer of no words but emoji is never told. The line under a post may
 * carry the answer's link in its place.
 */
export async function slackSaysAnswer(
  body: SurfaceOutboxBody,
  at: { channelId: string; conversationScope: SurfaceConversationScope | null },
): Promise<(text: string) => boolean> {
  const { link_url: _, ...unlinked } = body;
  const ways = await Promise.all(
    [body, unlinked].map(async (said) =>
      asOne(
        (
          await slackPostAgain(
            { kind: "reply", body: said, ...at },
            null,
            undefined,
          )
        ).text,
      ),
    ),
  );
  const answer = new Set(
    ways.filter((way) => way.replaceAll(ANY_EMOJI, "") !== ""),
  );
  return (text) => wordsIn(text, body).some((said) => answer.has(asOne(said)));
}
