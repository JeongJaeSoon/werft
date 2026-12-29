import {
  answerTextInputSchema,
  type ClassifierLimit,
  type McpConfirmView,
  type PendingQuestion,
  type PermissionClassifier,
  type QuestionAnswer,
  questionAnswerMismatch,
  SLACK_CUT_TURN_OUTSIDE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  SLACK_QUESTION_VIEW_CALLBACK,
  type SlackInteractionValue,
  type SlackQuestionViewMetadata,
  type SlackSaid,
  shownCommand,
  slackCutOffWords,
  spelledOut,
  THREAD_POST_REQUEST_TOOL,
  TURN_STORAGE_UNAVAILABLE_REASON,
  type UserLocale,
  writesToAgent,
} from "@werft-ai/contracts";
import type { SurfacePromptCard, ToolSummaryContext } from "@werft-ai/platform";
import { maskForReader } from "@werft-ai/system";
import {
  confirmAsked,
  confirmButtons,
  confirmLasting,
  lastingChoice,
} from "./slack-confirm-card.ts";
import type { SlackTextGuard } from "./slack-outbox-render.ts";
import { isSafeLink } from "./slack-presentation.ts";
import { PROMPT_META_BLOCK, slackDate } from "./slack-prompt-expiry.ts";
import {
  namedValue,
  summarizeToolRequest,
  summaryRows,
} from "./slack-prompt-summary.ts";
import {
  slackQuestionCard,
  slackSettledQuestion,
} from "./slack-question-card.ts";
import {
  sessionRulesNotAsked,
  sessionRulesText,
} from "./slack-session-rules.ts";
import {
  isDecidedResult,
  SLACK_SETTLED_TELLS,
  type SlackDecidedResult,
  type SlackPromptResult,
  slackSettledResult,
} from "./slack-settled-result.ts";
import { slackSigned, slackWerftSaid } from "./slack-werft-said.ts";

/** A request a session waits on that a person can settle in its thread. */
export type SlackPrompt =
  | {
      kind: "permission";
      sessionId: string;
      requestId: string;
      tool: string;
      input: unknown;
      context: ToolSummaryContext;
      /** Present, the card also offers to allow these rules for the session. */
      rememberOffer?: readonly { toolName: string; ruleContent?: string }[];
      /** Auto mode refused the call; an allow is good for one more call. */
      classifier?: PermissionClassifier;
      classifierLimit?: ClassifierLimit;
      /** The call's MCP server itself asks: its options are the card's. */
      confirm?: McpConfirmView;
      expiresAt: string;
    }
  | {
      kind: "question";
      sessionId: string;
      requestId: string;
      questions: PendingQuestion[];
      expiresAt: string;
    };

/** Where a request was settled, when the caller knows. */
export type SlackDecisionPath = "slack" | "web";

type PromptCopy = {
  permissionTitle: string;
  questionTitle: string;
  pushTitle: string;
  tool: string;
  repository: string;
  branch: string;
  commit: string;
  allow: string;
  /** Keeps the engine's proposed rules until the session ends. */
  allowSession: string;
  /** The confirm dialog's text; `{rule}` is the rules, in plain words. */
  allowSessionConfirm: string;
  /** A call auto mode refused, by its verdict. */
  classifierTitle: Record<PermissionClassifier["verdict"], string>;
  /** Said before the reason; `{count}` is how many calls were blocked. */
  classifierLimit: Record<ClassifierLimit["kind"], string>;
  /** `{reason}` is the engine's own words. */
  classifierReason: string;
  /** Said in place of the engine's words when it gave no verdict. */
  classifierUnavailableReason: string;
  /** What an allow does for such a call. */
  classifierOnce: string;
  /** Under what an agent is sent: what may be in it, and how long an allow lasts. */
  toAgent: string;
  deny: string;
  approve: string;
  reject: string;
  answer: string;
  freeText: string;
  modalTitle: string;
  submit: string;
  cancel: string;
  freeTextLabel: string;
  /** Under a question's buttons: the two ways to answer it. */
  answerHere: string;
  expires: string;
  link: string;
  answerRequired: string;
  /** A typed answer over the API's byte cap. */
  answerTooLong: string;
  loading: string;
  /** The form closed on a request this person cannot answer here. */
  unavailable: string;
  retry: string;
  /** The folded raw input's title. */
  rawInput: string;
  details: string;
  /** How a settled card ended, decided in Slack or by no one. */
  settled: Record<SlackPromptResult, string>;
  /** How a settled card ended, decided on the web. */
  settledOnWeb: Record<SlackDecidedResult, string>;
  /** A turn's notice from before the cards, once its turn waits no more. */
  done: string;
  answerOnWeb: string;
  openConsole: string;
  /** Shown when the card is pressed after someone else settled it. */
  already: Record<SlackPromptResult, string>;
};

// Product copy: plain words, no internal module names.
export const SLACK_PROMPT_MESSAGES: Readonly<Record<UserLocale, PromptCopy>> = {
  ko: {
    permissionTitle: "도구 사용 허용이 필요해요",
    questionTitle: "답이 필요한 질문이 있어요",
    pushTitle: "push 승인이 필요해요",
    tool: "도구",
    repository: "저장소",
    branch: "브랜치",
    commit: "커밋",
    allow: "허용",
    allowSession: "이 세션 동안 허용",
    allowSessionConfirm:
      "이 세션이 끝날 때까지 다음을 묻지 않고 허용해요: {rule}",
    classifierTitle: {
      blocked: "자동 모드가 막은 도구 사용이에요",
      unavailable: "자동 모드가 판단하지 못한 도구 사용이에요",
    },
    classifierLimit: {
      in_a_row: "{count}번 이어서 막혔습니다",
      in_all: "모두 {count}번 막혔습니다",
    },
    classifierReason: "자동 모드가 든 이유: {reason}",
    classifierUnavailableReason:
      "자동 모드의 분류기를 쓸 수 없어 판정하지 못했어요",
    classifierOnce:
      "허용하면 에이전트가 같은 호출을 한 번 다시 실행할 수 있어요",
    toAgent:
      "내 계정으로 본 내용이 들어 있을 수 있어요. 허용하면 이 세션에서는 이 에이전트에게 보낼 때 다시 묻지 않아요.",
    deny: "거절",
    approve: "승인",
    reject: "거절",
    answer: "답하기",
    freeText: "직접 입력",
    modalTitle: "질문에 답하기",
    submit: "보내기",
    cancel: "취소",
    freeTextLabel: "직접 입력한 답",
    answerHere: "버튼을 누르거나 이 스레드에 답을 적어 주세요",
    expires: "답하지 않으면 {time}에 만료돼요",
    link: "웹에서 열기",
    answerRequired: "답을 고르거나 입력해 주세요",
    answerTooLong: "입력한 답이 너무 길어요. 줄여서 다시 보내 주세요",
    loading: "질문을 불러오고 있어요…",
    unavailable:
      "이 요청은 여기서 답할 수 없어요. 스레드의 안내를 확인해 주세요",
    retry: "잠시 뒤 다시 제출해 주세요",
    rawInput: "입력 원본",
    details: "자세히",
    settled: {
      allowed: "허용됨",
      allowedSession: "이 세션 동안 허용됨",
      denied: "거절됨",
      answered: "답함",
      approved: "push 승인됨",
      rejected: "push 거절됨",
      expired: "만료됨",
      waitEnded: "함께 기다리던 요청이 만료되어 취소됨",
      besideDenied: "함께 기다리던 요청이 거절되어 취소됨",
      closed: "더 이상 답할 수 없어요",
      stopped: "에이전트가 긴급 정지되어 취소됨",
      workspaceStopped: "워크스페이스가 긴급 정지되어 취소됨",
      notPushed:
        "업데이트하면서 이 요청은 올라가지 않았어요. 이어서 말하면 다시 올려요",
    },
    settledOnWeb: {
      allowed: "웹에서 허용됨",
      allowedSession: "웹에서 이 세션 동안 허용됨",
      denied: "웹에서 거절됨",
      answered: "웹에서 답함",
      approved: "웹에서 push 승인됨",
      rejected: "웹에서 push 거절됨",
    },
    done: "처리됐어요",
    answerOnWeb: "이 요청은 웹에서 답해 주세요",
    openConsole: "웹 콘솔에서 확인해 주세요",
    already: {
      allowed: "이미 허용된 요청이에요",
      allowedSession: "이미 이 세션 동안 허용된 요청이에요",
      denied: "이미 거절된 요청이에요",
      answered: "이미 답한 요청이에요",
      approved: "이미 승인된 push 요청이에요",
      rejected: "이미 거절된 push 요청이에요",
      expired: "만료된 요청이에요",
      waitEnded: "함께 기다리던 요청이 만료되어 취소된 요청이에요",
      besideDenied: "함께 기다리던 요청이 거절되어 취소된 요청이에요",
      closed: "만료됐거나 더 이상 답할 수 없는 요청이에요",
      stopped: "에이전트가 긴급 정지되어 취소된 요청이에요",
      workspaceStopped: "워크스페이스가 긴급 정지되어 취소된 요청이에요",
      notPushed: "업데이트하면서 올라가지 않은 요청이에요",
    },
  },
  ja: {
    permissionTitle: "ツールの使用許可が必要です",
    questionTitle: "回答が必要な質問があります",
    pushTitle: "pushの承認が必要です",
    tool: "ツール",
    repository: "リポジトリ",
    branch: "ブランチ",
    commit: "コミット",
    allow: "許可",
    allowSession: "このセッション中は許可",
    allowSessionConfirm:
      "このセッションが終わるまで、次を確認せずに許可します: {rule}",
    classifierTitle: {
      blocked: "自動モードがブロックしたツールの使用です",
      unavailable: "自動モードが判断できなかったツールの使用です",
    },
    classifierLimit: {
      in_a_row: "{count}回続けてブロックされました",
      in_all: "合計{count}回ブロックされました",
    },
    classifierReason: "自動モードの理由: {reason}",
    classifierUnavailableReason:
      "自動モードの分類器が使えず、判定できませんでした",
    classifierOnce:
      "許可すると、エージェントは同じ呼び出しをもう一度だけ実行できます",
    toAgent:
      "自分のアカウントで見た内容が含まれている可能性があります。許可すると、このセッションではこのエージェントについて再び確認しません。",
    deny: "拒否",
    approve: "承認",
    reject: "却下",
    answer: "回答する",
    freeText: "直接入力",
    modalTitle: "質問に回答",
    submit: "送信",
    cancel: "キャンセル",
    freeTextLabel: "直接入力した回答",
    answerHere: "ボタンを押すか、このスレッドに回答を書いてください",
    expires: "回答がない場合、{time}に期限切れになります",
    link: "Webで開く",
    answerRequired: "回答を選ぶか入力してください",
    answerTooLong: "入力した回答が長すぎます。短くしてもう一度送信してください",
    loading: "質問を読み込んでいます…",
    unavailable:
      "このリクエストにはここで回答できません。スレッドの案内を確認してください",
    retry: "しばらくしてからもう一度送信してください",
    rawInput: "入力の原文",
    details: "詳細",
    settled: {
      allowed: "許可済み",
      allowedSession: "セッション中は許可",
      denied: "拒否済み",
      answered: "回答済み",
      approved: "push承認済み",
      rejected: "push却下済み",
      expired: "期限切れ",
      waitEnded: "同時に待っていたリクエストが期限切れになったため取り消し",
      besideDenied: "同時に待っていたリクエストが拒否されたため取り消し",
      closed: "もう回答できません",
      stopped: "エージェントが緊急停止されたため取り消し",
      workspaceStopped: "ワークスペースが緊急停止されたため取り消し",
      notPushed:
        "アップデートにより、このリクエストはpushされませんでした。続けて伝えると、もう一度pushします",
    },
    settledOnWeb: {
      allowed: "Webで許可済み",
      allowedSession: "Webでセッション中は許可",
      denied: "Webで拒否済み",
      answered: "Webで回答済み",
      approved: "Webでpush承認済み",
      rejected: "Webでpush却下済み",
    },
    done: "対応済みです",
    answerOnWeb: "このリクエストはWebで回答してください",
    openConsole: "Webコンソールで確認してください",
    already: {
      allowed: "すでに許可されたリクエストです",
      allowedSession: "すでにセッション中は許可されたリクエストです",
      denied: "すでに拒否されたリクエストです",
      answered: "すでに回答したリクエストです",
      approved: "すでに承認されたpushリクエストです",
      rejected: "すでに却下されたpushリクエストです",
      expired: "期限切れのリクエストです",
      waitEnded:
        "同時に待っていたリクエストが期限切れになったため取り消されたリクエストです",
      besideDenied:
        "同時に待っていたリクエストが拒否されたため取り消されたリクエストです",
      closed: "期限切れか、もう回答できないリクエストです",
      stopped: "エージェントが緊急停止されたため取り消されたリクエストです",
      workspaceStopped:
        "ワークスペースが緊急停止されたため取り消されたリクエストです",
      notPushed: "アップデートによりpushされなかったリクエストです",
    },
  },
  en: {
    permissionTitle: "A tool needs your permission",
    questionTitle: "A question needs your answer",
    pushTitle: "A push needs your approval",
    tool: "Tool",
    repository: "Repository",
    branch: "Branch",
    commit: "Commit",
    allow: "Allow",
    allowSession: "Allow for session",
    allowSessionConfirm:
      "Until this session ends, this is allowed without asking: {rule}",
    classifierTitle: {
      blocked: "Auto mode blocked a tool call",
      unavailable: "Auto mode could not judge a tool call",
    },
    classifierLimit: {
      in_a_row: "{count} calls were blocked in a row",
      in_all: "{count} calls were blocked in all",
    },
    classifierReason: "Auto mode's reason: {reason}",
    classifierUnavailableReason:
      "Auto mode's classifier was unavailable, so it gave no verdict",
    classifierOnce: "If allowed, the agent may run the same call once more",
    toAgent:
      "This may include what the agent read with your account. If you allow it, you won't be asked again about this agent in this session.",
    deny: "Deny",
    approve: "Approve",
    reject: "Reject",
    answer: "Answer",
    freeText: "Type an answer",
    modalTitle: "Answer the question",
    submit: "Send",
    cancel: "Cancel",
    freeTextLabel: "Your own answer",
    answerHere: "Press a button, or write your answer in this thread",
    expires: "Expires at {time} if no one answers",
    link: "Open on the web",
    answerRequired: "Choose or type an answer",
    answerTooLong: "Your answer is too long. Shorten it and send again",
    loading: "Loading the question…",
    unavailable:
      "This request can't be answered here. See the note in the thread",
    retry: "Please submit again in a moment",
    rawInput: "Raw input",
    details: "Details",
    settled: {
      allowed: "Allowed",
      allowedSession: "Allowed for session",
      denied: "Denied",
      answered: "Answered",
      approved: "Push approved",
      rejected: "Push rejected",
      expired: "Expired",
      waitEnded: "Cancelled: another request waiting with it expired",
      besideDenied: "Cancelled: another request waiting with it was denied",
      closed: "Can no longer be answered",
      stopped: "Cancelled: the agent was emergency-stopped",
      workspaceStopped: "Cancelled: the workspace was emergency-stopped",
      notPushed: "Not pushed because of an update. Ask again to push it",
    },
    settledOnWeb: {
      allowed: "Allowed on the web",
      allowedSession: "Allowed for session on the web",
      denied: "Denied on the web",
      answered: "Answered on the web",
      approved: "Push approved on the web",
      rejected: "Push rejected on the web",
    },
    done: "Handled",
    answerOnWeb: "Please answer this request on the web",
    openConsole: "Check it in the web console",
    already: {
      allowed: "This request was already allowed",
      allowedSession: "This request was already allowed for the session",
      denied: "This request was already denied",
      answered: "This request was already answered",
      approved: "This push request was already approved",
      rejected: "This push request was already rejected",
      expired: "This request has expired",
      waitEnded:
        "This request was cancelled because another one waiting with it expired",
      besideDenied:
        "This request was cancelled because another one waiting with it was denied",
      closed: "This request expired or can no longer be answered",
      stopped: "This request was cancelled by the agent's emergency stop",
      workspaceStopped:
        "This request was cancelled by the workspace's emergency stop",
      notPushed: "This request was not pushed because of an update",
    },
  },
};

// Slack's limits on the fields used here.
const PLAIN_TEXT_MAX = 3000;
export const BUTTON_TEXT_MAX = 75;
const OPTION_TEXT_MAX = 75;
const LABEL_MAX = 2000;
const MODAL_TITLE_MAX = 24;
const INPUT_PREVIEW_MAX = 2500;
const OPTIONS_MAX = 100;
const QUESTIONS_MAX = 10;
const CONTAINER_TITLE_MAX = 150;
const CONTAINER_BLOCKS_MAX = 10;
const CONTEXT_TEXT_MAX = 3000;
const BRANCH_MAX = 40;
// The confirm dialog's 300 characters, less the longest sentence around the rule.
const RULE_SENTENCE_MAX = 200;

const SLACK_ID = /^[A-Z0-9]{1,64}$/;

const clip = (value: string, max: number) => {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};
export const plain = (text: string, max = PLAIN_TEXT_MAX) => ({
  type: "plain_text",
  text: clip(text, max),
  emoji: false,
});
/** A checked mention of one Slack user; empty for an id that is not one. */
export const mention = (slackUserId: string) =>
  SLACK_ID.test(slackUserId) ? `<@${slackUserId}>` : "";

/** A notice's console link button, labelled `label`, when it is safe to show. */
export const consoleLink = (label: string, linkUrl: string | undefined) =>
  linkUrl !== undefined && isSafeLink(linkUrl)
    ? [
        {
          type: "button",
          action_id: SLACK_OPEN_WEB_ACTION,
          text: plain(label, BUTTON_TEXT_MAX),
          url: linkUrl,
        },
      ]
    : [];

/**
 * The notice of a cut-off turn a person goes on from: what happened, the
 * button that goes on from it, and the console link. A reason with words of
 * its own (`slackCutOffWords`) rides on the button; `continued`: no button.
 * `gaveUp`: the turn was the platform's last run of the input again, which
 * the first line says; what may remain is added whatever the reason.
 * `reachedOutside`: the turn may have done something outside, which whoever
 * goes on from it is told is looked for first.
 */
export function slackOwnershipLostNotice(input: {
  locale: UserLocale;
  sessionId: string;
  turnId: number;
  reason?: string | null | undefined;
  linkUrl?: string;
  continued?: boolean;
  gaveUp?: boolean;
  reachedOutside?: boolean;
}): SlackSaid & { blocks: unknown[] } {
  const copy = SLACK_NOTICE_MESSAGES[input.locale];
  const own = slackCutOffWords(input.locale, input.reason);
  const value: SlackInteractionValue = {
    s: input.sessionId,
    r: String(input.turnId),
    ...(own && input.reason ? { o: input.reason } : {}),
  };
  const elements = [
    ...(input.continued
      ? []
      : [
          button(
            copy.ownershipLostContinue,
            SLACK_INTERACTION_ACTIONS.turnContinue,
            JSON.stringify(value),
            "primary",
          ),
        ]),
    ...consoleLink(SLACK_PROMPT_MESSAGES[input.locale].link, input.linkUrl),
  ];
  const said = input.gaveUp
    ? copy.cutTurnGaveUp
    : (own?.said ?? copy.ownershipLost);
  const left = input.gaveUp ? copy.workerGoneNote : (own?.note ?? "");
  const note = !input.reachedOutside
    ? left
    : left === ""
      ? SLACK_CUT_TURN_OUTSIDE[input.locale].alone
      : [left, SLACK_CUT_TURN_OUTSIDE[input.locale].afterNote].join(
          input.locale === "ja" ? "" : " ",
        );
  const aside = input.continued ? copy.ownershipLostContinued : note;
  const tells = input.continued
    ? "ownershipLostContinued"
    : input.gaveUp
      ? "cutTurnGaveUp"
      : own === undefined
        ? "ownershipLost"
        : input.reason === TURN_STORAGE_UNAVAILABLE_REASON
          ? "storageUnavailable"
          : "workerGone";
  return {
    tells,
    text: note === "" ? said : `${said} ${note}`,
    blocks: [
      ...(slackWerftSaid(tells, escapeMrkdwn(said)) ?? []),
      ...(aside === "" ? [] : [{ type: "context", elements: [plain(aside)] }]),
      ...(elements.length === 0 ? [] : [{ type: "actions", elements }]),
    ],
  };
}

export function slackPromptValue(
  prompt: Pick<SlackPrompt, "sessionId" | "requestId">,
  option?: number | string,
): string {
  const value: SlackInteractionValue = {
    s: prompt.sessionId,
    r: prompt.requestId,
    ...(option === undefined ? {} : { o: String(option) }),
  };
  return JSON.stringify(value);
}

export function button(
  text: string,
  actionId: string,
  value: string,
  style?: "primary" | "danger",
  confirm?: Record<string, unknown>,
) {
  return {
    type: "button",
    action_id: actionId,
    text: plain(text, BUTTON_TEXT_MAX),
    value,
    ...(style === undefined ? {} : { style }),
    ...(confirm === undefined ? {} : { confirm }),
  };
}

/**
 * The raw input as a person reads it: an object's fields one by one, a
 * string field's own line breaks kept rather than shown as `\n`. An input
 * with nothing to list (`{}`, `""`, `null`) shows as JSON, so the card says
 * the input was empty; null only when there is no JSON form at all.
 */
function inputPreview(input: unknown, max = INPUT_PREVIEW_MAX): string | null {
  if (input === undefined) return null;
  let text: string;
  try {
    if (input === null) {
      text = "null";
    } else if (typeof input === "string") {
      text = input;
    } else if (typeof input === "object" && !Array.isArray(input)) {
      text = Object.entries(input)
        .map(([key, value]) => {
          if (typeof value !== "string") {
            return `${key}: ${JSON.stringify(value, null, 2) ?? String(value)}`;
          }
          return value.includes("\n")
            ? `${key}:\n${value}`
            : `${key}: ${value}`;
        })
        .join("\n");
    } else {
      text = JSON.stringify(input, null, 2) ?? "";
    }
    if (text === "") text = JSON.stringify(input) ?? "";
  } catch {
    return null;
  }
  return text === "" ? null : clip(spelledOut(text), max);
}

/**
 * All of an input, in pieces as long as a card's preview. Null when the card
 * would not show it as it is: the guard changes some of it, or it is longer
 * than one folded block holds.
 */
function wholeInput(input: unknown, guard?: SlackTextGuard): string[] | null {
  const text = [...(inputPreview(input, Number.POSITIVE_INFINITY) ?? "")];
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += INPUT_PREVIEW_MAX) {
    pieces.push(text.slice(at, at + INPUT_PREVIEW_MAX).join(""));
  }
  const kept = guard === undefined ? undefined : keptBy(guard);
  const asWritten = [...pieces, text.join("")].every(
    (piece) => kept === undefined || kept(piece) === piece,
  );
  return asWritten && pieces.length > 0 && pieces.length <= CONTAINER_BLOCKS_MAX
    ? pieces
    : null;
}

/** The three characters Slack reads as controls in mrkdwn. */
export const escapeMrkdwn = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A card's top-level `text`: what notifications, screen readers and clients
 * that cannot draw blocks show. Slack reads it as mrkdwn, so every piece is
 * escaped but a checked mention and a link the platform made; without a
 * link it says to look in the web console.
 */
export type SlackCardTextParts = {
  locale: UserLocale;
  title: string;
  mentionSlackUserId?: string | null;
  lines?: readonly string[];
  linkUrl?: string | null;
  /** Run over the title and lines before they are escaped. */
  guard?: SlackTextGuard;
};

export function slackCardText(parts: SlackCardTextParts): string {
  const copy = SLACK_PROMPT_MESSAGES[parts.locale];
  const who = parts.mentionSlackUserId ? mention(parts.mentionSlackUserId) : "";
  const link =
    parts.linkUrl && isSafeLink(parts.linkUrl)
      ? `<${parts.linkUrl}|${escapeMrkdwn(copy.link)}>`
      : escapeMrkdwn(copy.openConsole);
  const guard =
    parts.guard === undefined ? (text: string) => text : cutAware(parts.guard);
  return [
    `${who ? `${who} ` : ""}${escapeMrkdwn(clip(guard(parts.title), PLAIN_TEXT_MAX))}`,
    ...(parts.lines ?? [])
      .map(guard)
      .filter((line) => line !== "")
      .map((line) => escapeMrkdwn(clip(line, PLAIN_TEXT_MAX))),
    link,
  ].join("\n");
}

/**
 * The blocks with the guard over every plain text in them, where a card's
 * model text goes; its mrkdwn is the platform's own. Slack refuses an
 * empty text, so one the guard empties keeps a mark.
 */
export function guardSlackCardBlocks<T>(node: T, guard?: SlackTextGuard): T {
  if (guard === undefined) return node;
  if (Array.isArray(node)) {
    return node.map((item) => guardSlackCardBlocks(item, guard)) as T;
  }
  if (typeof node !== "object" || node === null) return node;
  const entries = Object.entries(node).map(([key, value]) => [
    key,
    guardSlackCardBlocks(value, guard),
  ]);
  const record = Object.fromEntries(entries) as Record<string, unknown>;
  if (
    (record.type === "plain_text" ||
      record.type === "text" ||
      // A question's words are the model's; so is any text Slack is told to
      // read as it stands.
      (record.type === "mrkdwn" && record.verbatim === true)) &&
    typeof record.text === "string"
  ) {
    record.text = keptBy(guard)(record.text);
  }
  return record as T;
}

/**
 * A posted card's stored text, escaped as Slack reads it; when the guard
 * would change any of it read unescaped, the platform's words alone. The
 * escapes keep apart what the guard must read whole, so it reads the text
 * as the card was drawn from.
 */
export function slackGuardedCardText(
  stored: string,
  guard: SlackTextGuard,
  card: {
    locale: UserLocale;
    kind: SlackPrompt["kind"];
    linkUrl: string | null;
  },
): string {
  const raw = stored
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  if (cutAware(guard)(raw) === raw) return stored;
  const copy = SLACK_PROMPT_MESSAGES[card.locale];
  return slackCardText({
    locale: card.locale,
    title:
      card.kind === "permission"
        ? copy.permissionTitle
        : card.kind === "question"
          ? copy.questionTitle
          : copy.pushTitle,
    linkUrl: card.linkUrl,
  });
}

// A cut leaves `…` on what it cut, which a link or id it cut through would
// read as part of it: past the whole text, the guard reads each run around a
// mark on its own.
const cutAware = (guard: SlackTextGuard) => (text: string) =>
  guard(text).split("…").map(guard).join("…");

// Slack refuses an empty text, so one the guard empties keeps a mark.
export const keptBy = (guard: SlackTextGuard) => (text: string) => {
  const kept = cutAware(guard)(text);
  return kept.trim() === "" && text.trim() !== "" ? "…" : kept;
};

/**
 * The value with its strings guarded. With `keys`, for an input shown as
 * written, its keys too, before JSON escapes them: a key the guard changes
 * takes a numbered name no other key has, so no field is lost or shown under
 * another's name. Read for its meaning (a summary), keys stay as they are.
 */
function guardedStrings(
  value: unknown,
  guard: (text: string) => string,
  keys = false,
): unknown {
  if (typeof value === "string") return guard(value);
  if (Array.isArray(value))
    return value.map((item) => guardedStrings(item, guard, keys));
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value);
  const taken = new Set(
    entries.map(([key]) => key).filter((key) => !keys || guard(key) === key),
  );
  return Object.fromEntries(
    entries.map(([key, item], index) => {
      let name = key;
      if (keys && guard(key) !== key) {
        for (let n = index + 1; name === key || taken.has(name); n += 1) {
          name = `${guard(key)} (${n})`;
        }
        taken.add(name);
      }
      return [name, guardedStrings(item, guard, keys)];
    }),
  );
}

type PermissionPrompt = Extract<SlackPrompt, { kind: "permission" }>;

/** The request with its model-written fields guarded; ids stay as they are. */
function guardedPrompt(
  prompt: PermissionPrompt,
  guard?: SlackTextGuard,
): PermissionPrompt {
  if (guard === undefined) return prompt;
  const kept = keptBy(guard);
  return {
    ...prompt,
    tool: kept(prompt.tool),
    input: guardedStrings(prompt.input, kept),
    context: guardedStrings(prompt.context, kept) as ToolSummaryContext,
    ...(prompt.classifier === undefined
      ? {}
      : {
          classifier: {
            ...prompt.classifier,
            reason: kept(prompt.classifier.reason),
          },
        }),
    ...(prompt.classifierLimit === undefined
      ? {}
      : {
          classifierLimit: {
            ...prompt.classifierLimit,
            reason: kept(prompt.classifierLimit.reason),
          },
        }),
    ...(prompt.rememberOffer === undefined
      ? {}
      : {
          rememberOffer: prompt.rememberOffer.map((rule) => ({
            toolName: kept(rule.toolName),
            ...(rule.ruleContent === undefined
              ? {}
              : { ruleContent: kept(rule.ruleContent) }),
          })),
        }),
  };
}

/** A stored request's display with its model-written fields guarded. */
function guardedDisplay(
  display: DecisionDisplay,
  guard?: SlackTextGuard,
): DecisionDisplay {
  if (guard === undefined) return display;
  const kept = keptBy(guard);
  switch (display.kind) {
    case "permission":
      return {
        ...display,
        tool: kept(display.tool),
        input: guardedStrings(display.input, kept),
        context: guardedStrings(display.context, kept) as ToolSummaryContext,
      };
    case "push":
      return {
        ...display,
        repositoryName:
          display.repositoryName === null ? null : kept(display.repositoryName),
        targetBranch: kept(display.targetBranch),
      };
  }
}

function preformatted(text: string) {
  return {
    type: "rich_text",
    elements: [
      {
        type: "rich_text_preformatted",
        elements: [{ type: "text", text }],
      },
    ],
  };
}

/** Folded by default: what a person may open, never what they decide on. */
function folded(title: string, texts: readonly string[]) {
  return {
    type: "container",
    is_collapsible: true,
    default_collapsed: true,
    title: plain(title, CONTAINER_TITLE_MAX),
    child_blocks: texts.map(preformatted),
  };
}

const summaryLine = ({
  verb,
  target,
}: {
  verb: string;
  target: string | null;
}) => (target === null ? verb : `${verb}: ${target}`);

const shortCommit = (commit: string) => commit.slice(0, 7);

/** Long branch names lose their middle, where agent branches differ least. */
function shortBranch(branch: string): string {
  const chars = [...branch];
  if (chars.length <= BRANCH_MAX) return branch;
  const head = Math.floor((BRANCH_MAX - 1) / 2);
  const tail = BRANCH_MAX - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(-tail).join("")}`;
}

/**
 * The card for a request: a fixed title, the request in plain words, the
 * raw input folded, its buttons, and when it expires. Model-written text
 * goes in a mrkdwn field in a question alone, escaped as a reply's is.
 */
export type SlackPromptMessageOptions = {
  locale: UserLocale;
  requesterSlackUserId: string | null;
  /** Whom a question may call, the requester first; the requester alone if absent. */
  mentionUserIds?: readonly string[];
  linkUrl?: string;
  /** The outbox guard over the card's text, in its conversation's scope. */
  guard?: SlackTextGuard;
  /** Drawn in a window, which takes no folded block: the raw input lies open. */
  inWindow?: true;
};

export function slackPromptMessage(
  asked: SlackPrompt,
  options: SlackPromptMessageOptions,
): { text: string; blocks: unknown[] } {
  if (asked.kind === "question") {
    const asker = options.requesterSlackUserId;
    return slackQuestionCard({
      ...asked,
      locale: options.locale,
      mentionUserIds: options.mentionUserIds ?? (asker === null ? [] : [asker]),
      guard: options.guard,
      link: linkOf(options.linkUrl ?? null),
    });
  }
  const prompt = guardedPrompt(asked, options.guard);
  const copy = SLACK_PROMPT_MESSAGES[options.locale];
  const title =
    prompt.classifier === undefined
      ? copy.permissionTitle
      : copy.classifierTitle[prompt.classifier.verdict];
  const who =
    options.requesterSlackUserId === null
      ? ""
      : mention(options.requesterSlackUserId);
  const blocks: unknown[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: slackSigned(
          "request.permission",
          `${who ? `${who} ` : ""}*${title}*`,
        ),
      },
    },
  ];
  const value = slackPromptValue(prompt);
  const link =
    options.linkUrl !== undefined && isSafeLink(options.linkUrl)
      ? options.linkUrl
      : null;
  let line: string;

  {
    const toAgent = writesToAgent(asked.tool);
    // An allow is for a text the person can read whole here.
    const whole = toAgent ? wholeInput(asked.input, options.guard) : null;
    // A post to the thread is allowed on the card that draws it as the thread
    // will (`slackThreadPostCard`), or on the web; never here.
    const post = asked.tool === THREAD_POST_REQUEST_TOOL;
    const allowable = !post && (!toAgent || whole !== null);
    // A call auto mode refused is allowed once, never for the session. What
    // is written to an agent says itself how long its allow lasts.
    const offer =
      prompt.classifier === undefined && !toAgent && !post
        ? (prompt.rememberOffer ?? [])
        : [];
    const rules = sessionRulesText(offer, options.locale);
    // Agreeing covers every offered rule, so the dialog must be able to
    // name all of them; a longer offer gets no button.
    const offered = rules !== "" && rules.length <= RULE_SENTENCE_MAX;
    const summary = summarizeToolRequest(
      prompt.tool,
      prompt.input,
      prompt.context,
      options.locale,
    );
    line = summaryLine(summary);
    const preview = inputPreview(
      options.guard === undefined
        ? prompt.input
        : guardedStrings(prompt.input, keptBy(options.guard), true),
    );
    const open = options.inWindow === true && preview !== null;
    // What the allow runs, whole and open: the line it stands for may be cut.
    // In a window the input lies open below, the command in it.
    const command = open ? null : shownCommand(prompt.tool, prompt.input);
    blocks.push(
      ...summaryRows(summary, command === null ? line : summary.verb, plain),
    );
    if (command !== null) {
      blocks.push(preformatted(clip(command.trim(), INPUT_PREVIEW_MAX)));
    }
    // What lies open below needs no first lines of it here.
    if (summary.excerpt !== null && !open) {
      blocks.push(preformatted(summary.excerpt));
    }
    const { confirm } = prompt;
    if (confirm !== undefined) {
      blocks.push(...confirmAsked(confirm, options.locale));
    }
    const refused = prompt.classifier;
    const limit = prompt.classifierLimit;
    if (refused !== undefined) {
      if (limit !== undefined) {
        const said = copy.classifierLimit[limit.kind];
        blocks.push({
          type: "section",
          text: plain(said.replace("{count}", String(limit.count))),
        });
      }
      blocks.push({
        type: "section",
        text: plain(
          refused.verdict === "blocked"
            ? copy.classifierReason.replace(
                "{reason}",
                () => limit?.reason ?? refused.reason,
              )
            : copy.classifierUnavailableReason,
        ),
      });
      blocks.push({
        type: "context",
        elements: [plain(copy.classifierOnce, CONTEXT_TEXT_MAX)],
      });
    }
    if (preview !== null) {
      const texts = whole ?? [preview];
      blocks.push(
        ...(open
          ? [
              { type: "context", elements: [plain(copy.rawInput)] },
              ...texts.map(preformatted),
            ]
          : [folded(copy.rawInput, texts)]),
      );
    }
    if (toAgent || !allowable) {
      blocks.push({
        type: "context",
        elements: [
          plain(allowable ? copy.toAgent : copy.answerOnWeb, CONTEXT_TEXT_MAX),
        ],
      });
    }
    blocks.push({
      type: "actions",
      elements: [
        ...(!allowable
          ? []
          : confirm !== undefined
            ? confirmButtons(
                confirm,
                (choice) => slackPromptValue(prompt, choice),
                options.locale,
              )
            : [
                button(
                  copy.allow,
                  SLACK_INTERACTION_ACTIONS.permissionAllow,
                  value,
                  "primary",
                ),
              ]),
        ...(!offered
          ? []
          : [
              button(
                copy.allowSession,
                SLACK_INTERACTION_ACTIONS.permissionAllowSession,
                value,
                undefined,
                {
                  title: plain(copy.allowSession, 100),
                  text: plain(
                    // A function, so `$'` or `$$` in a rule is not read as a
                    // replacement pattern.
                    copy.allowSessionConfirm.replace("{rule}", () => rules),
                    300,
                  ),
                  confirm: plain(copy.allowSession, 30),
                  deny: plain(copy.cancel, 30),
                },
              ),
            ]),
        button(
          copy.deny,
          SLACK_INTERACTION_ACTIONS.permissionDeny,
          value,
          "danger",
        ),
      ],
    });
    if (confirm !== undefined) {
      blocks.push(...confirmLasting(confirm, options.locale));
    }
    // The rules the session button keeps, in the card itself and not only in
    // the dialog behind the button.
    if (offered) {
      blocks.push({
        type: "context",
        elements: [plain(sessionRulesNotAsked(rules, options.locale), 300)],
      });
    }
  }

  blocks.push(slackPromptMeta(prompt.expiresAt, link, options.locale));
  return {
    text: slackCardText({
      locale: options.locale,
      title,
      mentionSlackUserId: options.requesterSlackUserId,
      lines: [line],
      linkUrl: link,
      ...(options.guard === undefined ? {} : { guard: options.guard }),
    }),
    blocks: guardSlackCardBlocks(blocks, options.guard),
  };
}

/** A link button: Slack opens the URL and sends a press nothing acts on. */
const SLACK_OPEN_WEB_ACTION = "prompt.open_web";

/** Under an open card: until when it can be answered, and where else. */
export const slackPromptMeta = (
  expiresAt: string,
  link: string | null,
  locale: UserLocale,
) => {
  const copy = SLACK_PROMPT_MESSAGES[locale];
  const text = [
    copy.expires.replace("{time}", slackDate(expiresAt)),
    ...(link === null ? [] : [`<${link}|${copy.link}>`]),
  ].join(" · ");
  return {
    type: "context",
    block_id: PROMPT_META_BLOCK,
    elements: [{ type: "mrkdwn", text }],
  };
};

type DecisionDisplay = Exclude<
  SurfacePromptCard["display"],
  { kind: "question" }
>;

/** A permission or push in one line, as a settled card keeps it. */
function settledSummary(display: DecisionDisplay, locale: UserLocale): string {
  if (display.kind === "push") {
    return `${display.repositoryName ?? display.repositoryId} ← ${shortCommit(display.gitCommit)} · ${shortBranch(display.targetBranch)}`;
  }
  const summary = summarizeToolRequest(
    display.tool,
    display.input,
    display.context,
    locale,
  );
  const lasting = lastingChoice(display.confirm, display.choice);
  return [
    summaryLine(summary),
    ...(summary.folder === undefined ? [] : [namedValue(summary.folder)]),
    ...(lasting === null ? [] : [spelledOut(lasting)]),
  ].join("\n");
}

type SlackCard = { text: string; blocks: unknown[] };

export const linkOf = (url: string | null) =>
  url !== null && isSafeLink(url) ? url : null;

export const linkElements = (link: string | null, locale: UserLocale) =>
  link === null
    ? []
    : [
        {
          type: "mrkdwn",
          text: `<${link}|${escapeMrkdwn(SLACK_PROMPT_MESSAGES[locale].link)}>`,
        },
      ];

/**
 * The settled card, drawn from the request as stored rather than from a
 * pressed message, so the press and the redraw of a card settled elsewhere
 * draw the same blocks: how it ended and where (`웹에서 허용됨`), the
 * decider's mention, the request and the web link. A question keeps its
 * full text with the answer under it. Null while the request is open.
 */
export function slackSettledCard(
  card: SurfacePromptCard,
  guard?: SlackTextGuard,
): SlackCard | null {
  // Stored as it was asked: hidden here, before a part of it is cut.
  const display = maskForReader(card.display, card.locale);
  if (display.kind === "question") {
    return slackSettledQuestion({ ...card, display }, guard);
  }
  const drawn = settledCard(
    { ...card, display: guardedDisplay(display, guard) },
    guard,
  );
  return drawn === null
    ? null
    : { text: drawn.text, blocks: guardSlackCardBlocks(drawn.blocks, guard) };
}

function settledCard(
  card: SurfacePromptCard & { display: DecisionDisplay },
  guard: SlackTextGuard | undefined,
): SlackCard | null {
  const result = slackSettledResult(card.display);
  if (result === null) return null;
  const copy = SLACK_PROMPT_MESSAGES[card.locale];
  const decided = isDecidedResult(result);
  // A decision whose path was not recorded reads as Slack's, unnamed.
  const via: SlackDecisionPath = card.decidedVia ?? "slack";
  const decider =
    decided &&
    card.deciderSlackUserId !== null &&
    SLACK_ID.test(card.deciderSlackUserId)
      ? card.deciderSlackUserId
      : null;
  const label =
    decided && via === "web"
      ? copy.settledOnWeb[result as SlackDecidedResult]
      : copy.settled[result];
  // Platform copy, escaped, with only a checked mention.
  const head = `*${escapeMrkdwn(label)}*${decider === null ? "" : ` · ${mention(decider)}`}`;
  const link = linkOf(card.linkUrl);
  const summary = settledSummary(card.display, card.locale);
  return {
    text: `${head}${slackCardText({ locale: card.locale, title: "", lines: [summary], linkUrl: link, ...(guard === undefined ? {} : { guard }) })}`,
    blocks: [
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: slackSigned(SLACK_SETTLED_TELLS[result], head),
          },
          ...(summary === "" ? [] : [plain(summary, CONTEXT_TEXT_MAX)]),
          ...linkElements(link, card.locale),
        ],
      },
    ],
  };
}

/** A turn's notice from before the cards, once its turn waits no more. */
export function slackDoneCard(
  locale: UserLocale,
  linkUrl: string | null,
): SlackCard {
  const copy = SLACK_PROMPT_MESSAGES[locale];
  const link = linkOf(linkUrl);
  return {
    text: slackCardText({ locale, title: copy.done, linkUrl: link }),
    blocks: [
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: slackSigned(
              "request.granted",
              `*${escapeMrkdwn(copy.done)}*`,
            ),
          },
          ...linkElements(link, locale),
        ],
      },
    ],
  };
}

const VALUE_ACTION = "v";
const choiceBlock = (index: number) => `q${index}`;
const textBlock = (index: number) => `q${index}.text`;

function guardedQuestions(
  questions: PendingQuestion[],
  guard: (text: string) => string,
): PendingQuestion[] {
  return questions.map((question) => ({
    ...question,
    prompt: guard(question.prompt),
    options: question.options.map((option) => ({
      ...option,
      label: guard(option.label),
    })),
  }));
}

/** The modal for a question request; null when it has too many to show. */
export function slackQuestionView(
  asked: PendingQuestion[],
  metadata: SlackQuestionViewMetadata,
  locale: UserLocale,
  guard?: SlackTextGuard,
): Record<string, unknown> | null {
  const shown = maskForReader(asked, locale);
  const questions =
    guard === undefined ? shown : guardedQuestions(shown, keptBy(guard));
  if (questions.length === 0 || questions.length > QUESTIONS_MAX) return null;
  const copy = SLACK_PROMPT_MESSAGES[locale];
  const blocks: unknown[] = [];
  for (const [index, question] of questions.entries()) {
    if (question.options.length > OPTIONS_MAX) return null;
    if (question.options.length > 0) {
      blocks.push({
        type: "input",
        block_id: choiceBlock(index),
        optional: question.allow_free_text,
        label: plain(question.prompt, LABEL_MAX),
        element: {
          type: question.multi_select ? "multi_static_select" : "static_select",
          action_id: VALUE_ACTION,
          options: question.options.map((option, optionIndex) => ({
            text: plain(option.label, OPTION_TEXT_MAX),
            value: String(optionIndex),
          })),
        },
      });
    }
    if (question.allow_free_text) {
      blocks.push({
        type: "input",
        block_id: textBlock(index),
        optional: question.options.length > 0,
        label: plain(
          question.options.length > 0 ? copy.freeTextLabel : question.prompt,
          LABEL_MAX,
        ),
        element: {
          type: "plain_text_input",
          action_id: VALUE_ACTION,
          multiline: true,
        },
      });
    }
  }
  return {
    type: "modal",
    callback_id: SLACK_QUESTION_VIEW_CALLBACK,
    private_metadata: JSON.stringify(metadata),
    title: plain(copy.modalTitle, MODAL_TITLE_MAX),
    submit: plain(copy.submit, MODAL_TITLE_MAX),
    close: plain(copy.cancel, MODAL_TITLE_MAX),
    blocks: guardSlackCardBlocks(blocks, guard),
  };
}

/** A modal that only says something: while loading, or why it cannot ask. */
export function slackNoticeView(
  text: string,
  locale: UserLocale,
): Record<string, unknown> {
  const copy = SLACK_PROMPT_MESSAGES[locale];
  return {
    type: "modal",
    title: plain(copy.modalTitle, MODAL_TITLE_MAX),
    close: plain(copy.cancel, MODAL_TITLE_MAX),
    blocks: [{ type: "section", text: plain(text) }],
  };
}

type ViewValues = Record<string, Record<string, unknown>>;

function selectedIndexes(state: unknown): number[] {
  const element = state as {
    selected_option?: { value?: unknown } | null;
    selected_options?: { value?: unknown }[] | null;
  } | null;
  const picked = [
    ...(element?.selected_option ? [element.selected_option] : []),
    ...(element?.selected_options ?? []),
  ];
  return picked.map((option) =>
    typeof option.value === "string" && /^\d{1,3}$/.test(option.value)
      ? Number(option.value)
      : -1,
  );
}

/**
 * The answers a submitted modal gives, or the message to show under the
 * block that needs fixing. The options are those of the request as stored,
 * so a value the modal never offered cannot become an answer.
 */
export function slackQuestionAnswers(
  questions: PendingQuestion[],
  values: ViewValues,
  locale: UserLocale,
):
  | { ok: true; answers: QuestionAnswer[] }
  | { ok: false; errors: Record<string, string> } {
  const copy = SLACK_PROMPT_MESSAGES[locale];
  const answers: QuestionAnswer[] = [];
  const errors: Record<string, string> = {};
  for (const [index, question] of questions.entries()) {
    const picked = selectedIndexes(values[choiceBlock(index)]?.[VALUE_ACTION]);
    const selected = picked.map((at) => question.options[at]?.option_id);
    const typed = (
      values[textBlock(index)]?.[VALUE_ACTION] as
        | { value?: unknown }
        | undefined
    )?.value;
    const freeText =
      typeof typed === "string" && typed.trim() !== "" ? typed.trim() : null;
    const where =
      question.options.length > 0 ? choiceBlock(index) : textBlock(index);
    if (selected.some((id) => id === undefined)) {
      errors[where] = copy.answerRequired;
      continue;
    }
    if (selected.length === 0 && freeText === null) {
      errors[where] = copy.answerRequired;
      continue;
    }
    if (
      freeText !== null &&
      !answerTextInputSchema.safeParse(freeText).success
    ) {
      errors[textBlock(index)] = copy.answerTooLong;
      continue;
    }
    answers.push({
      question_id: question.question_id,
      selected_option_ids: selected as string[],
      ...(freeText === null ? {} : { free_text: freeText }),
    });
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const mismatch = questionAnswerMismatch(questions, answers);
  if (mismatch !== null) {
    return {
      ok: false,
      errors: {
        [questions[0]?.options.length ? choiceBlock(0) : textBlock(0)]:
          copy.answerRequired,
      },
    };
  }
  return { ok: true, answers };
}
