import type { SlackBlockActionsPayload } from "@werft-ai/contracts";
import { hashToken, messageOf } from "@werft-ai/platform";
import type { SlackBotApi, SlackBotSender } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { button, plain } from "./slack-prompts.ts";

// Whether Slack folds what a reader opened when the app edits the message is
// not known until one looks. One agent posts examples on request and edits
// each once; no other agent does either.

/** The trial's one agent, as the head of its id's hash. */
export const planBlockTrial = { agent: "8d59aefa2e55e9a4" };

export const planTrialDigest = (agentId: string): string =>
  Buffer.from(hashToken(agentId.toLowerCase())).toString("hex").slice(0, 16);

const isTrial = (agentId: string): boolean =>
  planTrialDigest(agentId) === planBlockTrial.agent;

/** Long enough to open the block, or the window, before the edit comes. */
export const PLAN_TRIAL_EDIT_MS = 20_000;
export const PLAN_TRIAL_OPEN = "plan_trial.open";

type Change = "text" | "button" | "nothing";
type Example =
  | { plan: Change; sameId: boolean }
  /** Two sections, the second with Slack's `expand`; its edit is the button. */
  | { section: number };

const EXAMPLES: Record<string, Example> = {
  "계획 블록 글": { plan: "text", sameId: false },
  "계획 블록 단추": { plan: "button", sameId: false },
  "계획 블록 그대로": { plan: "nothing", sameId: false },
  "계획 블록 글 같은 ID": { plan: "text", sameId: true },
  "계획 블록 단추 같은 ID": { plan: "button", sameId: true },
  "계획 블록 그대로 같은 ID": { plan: "nothing", sameId: true },
  "글 블록 600자": { section: 600 },
  "글 블록 2500자": { section: 2_500 },
};

const FILLER =
  "이 글은 접힘을 보려고 넣은 예시입니다. 지난주에 들어온 문의를 종류별로 나누고, 많이 나온 것부터 까닭과 고칠 방법을 적었습니다. ";
const long = (chars: number, head = ""): string =>
  (head + FILLER.repeat(Math.ceil(chars / FILLER.length))).slice(0, chars);

const richText = (text: string) => ({
  type: "rich_text",
  elements: [{ type: "rich_text_section", elements: [{ type: "text", text }] }],
});

const press = (label: string) => ({
  type: "actions",
  elements: [button(label, PLAN_TRIAL_OPEN, "trial")],
});

const BUTTON = "주고받은 내용 보기";
const BUTTON_EDITED = "주고받은 내용 보기 (바뀜)";

function blocksOf(example: Example, edited: boolean): unknown[] {
  if ("section" in example) {
    // As the agent's own answers are sent.
    const text = (head: string) => ({
      type: "mrkdwn",
      text: long(example.section, head),
      verbatim: true,
    });
    return [
      { type: "section", text: text("[지금 꼴] ") },
      { type: "section", text: text("[expand] "), expand: true },
      press(edited ? BUTTON_EDITED : BUTTON),
    ];
  }
  const change = edited ? example.plan : "nothing";
  const task = (id: string, title: string, status: string, text: string) => ({
    task_id: id,
    title,
    status,
    details: richText(text),
  });
  return [
    {
      type: "plan",
      block_id: edited && !example.sameId ? "plan_trial:2" : "plan_trial:1",
      title: "예시 에이전트에게 일을 맡겼어요",
      tasks: [
        task("1", "부탁: 문의 정리", "complete", long(1_000)),
        task("2", "질문: 어느 기간인가요?", "complete", long(300)),
        change === "text"
          ? task("3", "답: 지난주예요", "complete", long(600, "[바뀐 글] "))
          : task("3", "답을 쓰는 중", "in_progress", long(300)),
      ],
    },
    press(change === "button" ? BUTTON_EDITED : BUTTON),
  ];
}

/**
 * Posts the example a mention asked for and edits it once, a while later. A
 * refusal by Slack is said in the thread as it came. False when the post asks
 * for none, which then goes on as any other.
 */
export async function tryPlanBlock(
  deps: {
    slack: SlackBotApi & Partial<Pick<SlackBotSender, "postMessage">>;
    logger: SlackInboxLogger;
  },
  asked: {
    agentId: string;
    channelId: string;
    threadTs: string;
    eventType: string;
    mentioned: boolean;
    fromBot: boolean;
    text: string;
    botToken: string;
  },
  later: (work: () => Promise<void>) => void = (work) => {
    setTimeout(() => void work(), PLAN_TRIAL_EDIT_MS);
  },
): Promise<boolean> {
  if (!isTrial(asked.agentId) || asked.fromBot || !asked.mentioned) {
    return false;
  }
  const request = asked.text.trim();
  const example = Object.hasOwn(EXAMPLES, request)
    ? EXAMPLES[request]
    : undefined;
  if (example === undefined) return false;
  // A mention comes as two events; the other is the same request.
  if (asked.eventType !== "app_mention") return true;
  const { channelId, threadTs, botToken } = asked;
  const post = (text: string, blocks?: unknown[]) =>
    deps.slack.postMessage?.(botToken, {
      channelId,
      threadTs,
      text,
      ...(blocks === undefined ? {} : { blocks }),
    });
  const refused = async (step: string, why: string) => {
    deps.logger.warn("Slack plan block trial refused", { step, why });
    await post(`${step}: ${why}`);
  };
  const posted = await post(request, blocksOf(example, false));
  const answer = posted?.body as { ok?: boolean; ts?: string; error?: string };
  const ts = answer?.ts;
  if (answer?.ok !== true || ts === undefined) {
    await refused("chat.postMessage", answer?.error ?? "no answer");
    return true;
  }
  later(async () => {
    try {
      await deps.slack.updateMessage?.(botToken, {
        channelId,
        ts,
        text: request,
        blocks: blocksOf(example, true),
      });
      deps.logger.info("Slack plan block trial edited", { ts, request });
    } catch (error) {
      await refused("chat.update", messageOf(error)).catch(() => {});
    }
  });
  return true;
}

/** Opens the example's window; false for any other agent or button. */
export async function tryPlanWindow(
  deps: {
    slack: Required<Pick<SlackBotApi, "openView">>;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  },
  agentId: string,
  app: { workspaceId: string; slackAppId: string },
  payload: SlackBlockActionsPayload,
): Promise<boolean> {
  if (!isTrial(agentId) || payload.actions[0]?.action_id !== PLAN_TRIAL_OPEN) {
    return false;
  }
  const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
  if (botToken === null) return false;
  await deps.slack.openView(botToken, {
    triggerId: payload.trigger_id,
    view: {
      type: "modal",
      title: plain("주고받은 내용"),
      close: plain("닫기"),
      blocks: [richText(long(2_500)), richText(long(2_500, "[끝 글] "))],
    },
  });
  return true;
}
