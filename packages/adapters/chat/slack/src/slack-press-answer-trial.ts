import type { SlackEphemeralBlockActionsPayload } from "@werft-ai/contracts";
import { isCodeChannelTrial } from "./slack-code-channel-trial.ts";
import type { SlackBotSender } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { button, plain } from "./slack-prompts.ts";

// Whether a card one person alone sees in a thread turns into one line, or
// goes, where it stood is not known until one looks. The code channel trial's
// agent shows such a card on request and answers its press; no other does.

const REPLACE = "press_answer_trial.replace";
const REPLACE_NAMING_THREAD = "press_answer_trial.replace_naming_thread";
const DELETE = "press_answer_trial.delete";

const REPLACED = "예시 카드가 이 한 줄로 바뀌었어요.";

const CARDS: Record<string, { text: string; buttons: [string, string][] }> = {
  "카드 바꾸기": {
    text: "예시 카드예요. 누르면 한 줄로 바뀝니다.",
    buttons: [
      ["바꾸기", REPLACE],
      ["바꾸기 (스레드 적음)", REPLACE_NAMING_THREAD],
    ],
  },
  "카드 지우기": {
    text: "예시 카드예요. 누르면 사라집니다.",
    buttons: [["지우기", DELETE]],
  },
};

/**
 * Shows the card a mention asked for to whoever asked alone, in the mention's
 * thread. False when the post asks for none, which then goes on as any other.
 */
export async function tryPressCard(
  deps: {
    slack: Partial<Pick<SlackBotSender, "postEphemeral">>;
    logger: SlackInboxLogger;
  },
  asked: {
    agentId: string;
    userId: string;
    channelId: string;
    threadTs: string;
    eventType: string;
    mentioned: boolean;
    fromBot: boolean;
    text: string;
    botToken: string;
  },
): Promise<boolean> {
  if (!isCodeChannelTrial(asked.agentId) || asked.fromBot || !asked.mentioned) {
    return false;
  }
  const request = asked.text.trim();
  const card = Object.hasOwn(CARDS, request) ? CARDS[request] : undefined;
  if (card === undefined) return false;
  // A mention comes as two events; the other is the same request.
  if (asked.eventType !== "app_mention") return true;
  const sent = await deps.slack.postEphemeral?.(asked.botToken, {
    channelId: asked.channelId,
    userId: asked.userId,
    threadTs: asked.threadTs,
    text: card.text,
    blocks: [
      { type: "section", text: plain(card.text) },
      {
        type: "actions",
        elements: card.buttons.map(([label, action]) =>
          button(label, action, "trial"),
        ),
      },
    ],
  });
  const answer = sent?.body as { ok?: boolean; error?: string } | undefined;
  if (answer?.ok !== true) {
    deps.logger.warn("Slack press answer trial card refused", {
      code: answer?.error ?? "no answer",
    });
  }
  return true;
}

/** What a press of the trial's card sends Slack; null for any other press. */
export function pressAnswerOf(
  agentId: string,
  payload: SlackEphemeralBlockActionsPayload,
): Record<string, unknown> | null {
  if (!isCodeChannelTrial(agentId)) return null;
  const replaced = {
    replace_original: true,
    response_type: "ephemeral",
    text: REPLACED,
  };
  switch (payload.actions[0]?.action_id) {
    case REPLACE:
      return replaced;
    case REPLACE_NAMING_THREAD:
      return { ...replaced, thread_ts: payload.container.thread_ts };
    case DELETE:
      return { delete_original: true };
    default:
      return null;
  }
}

/**
 * Sends the answer to the address the press came with, only ever Slack's own,
 * and keeps in the log what Slack said to it.
 */
export async function answerTrialPress(
  payload: SlackEphemeralBlockActionsPayload,
  answer: Record<string, unknown>,
  logger: SlackInboxLogger,
  send: typeof fetch = fetch,
): Promise<void> {
  const { response_url } = payload;
  const url = typeof response_url === "string" ? URL.parse(response_url) : null;
  if (url?.origin !== "https://hooks.slack.com") {
    throw new Error("Not an address of Slack's");
  }
  const response = await send(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(answer),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  logger.info("Slack press answer trial answered", {
    sent: Object.keys(answer),
    http_status: response.status,
    said: (await response.text()).slice(0, 200),
  });
}
