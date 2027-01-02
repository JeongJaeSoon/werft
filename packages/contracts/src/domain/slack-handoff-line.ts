import type { UserLocale } from "../access-control/auth.ts";
import type {
  HandoffFailure,
  HandoffMessageKind,
} from "../handoffs/handoff-words.ts";
import type { SlackNoticeName } from "./slack-notice-kinds.ts";

/** Whom the work of a line waits for, or how it ended. */
export type HandoffLineStanding =
  /** It was handed on; whether it goes on or waits is not said. */
  | "handed"
  | "receiver"
  | "giver"
  | "asker"
  /** The receiver's session waits for a person to allow or answer something. */
  | "approval"
  /** The receiver asked back, whoever its question waits for. */
  | "asked"
  /** The receiver's worker is silent, and nobody has seen it gone. */
  | "unconfirmed"
  | "done"
  | "failed"
  | "stopped";

/**
 * The line a thread has for the work its agent handed other agents, and the
 * window its button opens. `{agents}` is an agent's name, or how many there
 * are; `{agent}` a name; `{person}` who asked.
 */
export const SLACK_HANDOFF_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      head: Readonly<Record<HandoffLineStanding, string>>;
      /** In place of `done`, where some of it was not: `{count}` of them. */
      partly: string;
      /**
       * In place of both, of work the agent split into pieces and does itself:
       * into how many, and how many of them stand how.
       */
      split: Readonly<
        Record<"going" | "over" | keyof SplitCounts | "and", string>
      > & { into: readonly string[]; intoMany: string };
      /** Why it ended, after how it ended. */
      failure: Readonly<Record<HandoffFailure, string>>;
      /** Of one who asked but whose name is not known. */
      someone: string;
      someAgent: string;
      agents2: string;
      agents3: string;
      agents: string;
      oneMessage: string;
      messages: string;
      message: Readonly<Record<HandoffMessageKind, string>>;
      /** The request, where its title may be read. */
      requestOf: string;
      /** Its text was deleted with what it came from. */
      emptied: string;
      cut: string;
      earlier: string;
      see: string;
      seeOf: string;
      open: string;
      window: string;
      loading: string;
      close: string;
      notReader: string;
      answerStays: string;
      unlinked: string;
      unavailable: string;
    }
  >
> = {
  ko: {
    head: {
      handed: "{agents}에게 일을 맡김",
      receiver: "{agents}의 답을 기다리는 중",
      giver: "{agents}의 답을 기다리는 중",
      asker: "{person} 님의 답을 기다리는 중",
      approval: "{agents}에게 맡긴 일이 사람의 답을 기다리는 중",
      asked: "{agents}에게 맡긴 일에 질문이 돌아옴",
      unconfirmed: "{agents}에게 맡긴 일이 끝났는지 확인하는 중",
      done: "{agents}에게 맡긴 일 끝남",
      failed: "{agents}에게 맡긴 일을 하지 못함",
      stopped: "{agents}에게 맡긴 일이 멈춤",
    },
    partly: "{agents}에게 맡긴 일 끝남 · {count}개는 하지 못함",
    split: {
      going: "{into} 나눠서 하는 중",
      over: "{into} 나눈 일",
      into: ["둘로", "셋으로", "넷으로", "다섯으로"],
      intoMany: "{count}개로",
      done: "{count}개 마침",
      failed: "{count}개 실패",
      stopped: "{count}개 멈춤",
      atWork: "{count}개 진행 중",
      queued: "{count}개 차례를 기다림",
      and: ", ",
    },
    failure: {
      agent_unavailable: "부탁한 사람이 쓸 수 없는 에이전트입니다.",
      agent_paused: "에이전트가 멈춰 있습니다.",
      no_budget: "에이전트에 남은 예산이 없습니다.",
      budget_too_small:
        "에이전트에 예산이 조금 남아 있지만 모델을 한 번 부르기에는 모자랍니다.",
      budget_held:
        "에이전트가 하고 있는 다른 일이 남은 예산을 잡아 두고 있었습니다. 그 일이 끝난 뒤 다시 맡겨 보세요.",
      session_limit: "맡은 세션이 정해진 한도에 닿았습니다.",
      unknown_price:
        "모델의 단가를 알 수 없어 비용을 셀 수 없습니다. 워크스페이스 오너에게 알려 주세요.",
      asker_gone: "부탁한 사람이 이제 일을 맡길 수 없습니다.",
      could_not_start: "세션을 시작하지 못했습니다.",
      not_answered: "승인이나 답을 기한 안에 받지 못했습니다.",
      failed: "결과를 내지 못하고 끝났습니다.",
      stopped: "맡은 쪽이 멈췄습니다.",
      giver_stopped: "맡긴 쪽이 멈췄습니다.",
      source_deleted: "일의 바탕이 된 메시지가 삭제됐습니다.",
    },
    someone: "부탁한 사람",
    someAgent: "에이전트",
    agents2: "에이전트 둘",
    agents3: "에이전트 셋",
    agents: "에이전트 {count}개",
    oneMessage: "메시지 1개",
    messages: "메시지 {count}개",
    message: {
      request: "{agent}에게 맡김",
      question: "{agent}의 질문",
      answer: "{agent}의 답",
      decline: "{agent}의 답: 하지 못함",
      result: "{agent}의 결과",
    },
    requestOf: "{agent}에게 맡김: {title}",
    emptied: "삭제된 메시지에서 나온 내용이라 보이지 않습니다.",
    cut: "… 나머지는 세션에서 볼 수 있습니다.",
    earlier: "앞의 메시지 {count}개는 세션에서 볼 수 있습니다.",
    see: "세션 보기",
    seeOf: "{agent} 세션 보기",
    open: "주고받은 내용 보기",
    window: "주고받은 내용",
    loading: "불러오는 중입니다.",
    close: "닫기",
    notReader: "{agent}의 세션을 볼 수 있는 사람만 볼 수 있습니다.",
    answerStays: "스레드에 올라온 답은 그대로 볼 수 있습니다.",
    unlinked: "Slack 계정을 Werft에 연결하면 볼 수 있습니다.",
    unavailable: "지금은 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.",
  },
  en: {
    head: {
      handed: "Work handed to {agents}",
      receiver: "Waiting for {agents}",
      giver: "Waiting for {agents}",
      asker: "Waiting for {person}",
      approval: "Work handed to {agents} waits for a person",
      asked: "{agents} asked a question about the work",
      unconfirmed: "Checking whether the work handed to {agents} finished",
      done: "{agents} finished the work",
      failed: "{agents} could not do the work",
      stopped: "Work handed to {agents} stopped",
    },
    partly: "Work handed to {agents} is over · {count} not done",
    split: {
      going: "Doing the work in {into} pieces",
      over: "Work split into {into} pieces",
      into: ["two", "three", "four", "five"],
      intoMany: "{count}",
      done: "{count} done",
      failed: "{count} failed",
      stopped: "{count} stopped",
      atWork: "{count} in progress",
      queued: "{count} waiting in line",
      and: ", ",
    },
    failure: {
      agent_unavailable: "The person who asked cannot use the agent.",
      agent_paused: "The agent is paused.",
      no_budget: "The agent has no budget left.",
      budget_too_small:
        "The agent has a little budget left, but too little for one model call.",
      budget_held:
        "Other work the agent is doing held what is left of its budget. Hand it on again once that work ends.",
      session_limit: "The agent's session reached a limit set for it.",
      unknown_price:
        "The model's price is not known, so its cost cannot be counted. Let a workspace owner know.",
      asker_gone: "The person who asked can no longer hand on work.",
      could_not_start: "Its session could not be started.",
      not_answered: "Nobody gave the approval or answer it needed in time.",
      failed: "It ended without a result.",
      stopped: "The agent's work was stopped.",
      giver_stopped: "The agent that handed it on was stopped.",
      source_deleted: "A message the work rested on was deleted.",
    },
    someone: "the person who asked",
    someAgent: "an agent",
    agents2: "2 agents",
    agents3: "3 agents",
    agents: "{count} agents",
    oneMessage: "1 message",
    messages: "{count} messages",
    message: {
      request: "Handed to {agent}",
      question: "Question from {agent}",
      answer: "Answer from {agent}",
      decline: "Answer from {agent}: could not do it",
      result: "Result from {agent}",
    },
    requestOf: "Handed to {agent}: {title}",
    emptied: "This came from a message that was deleted, so it is not shown.",
    cut: "… The rest is in the session.",
    earlier: "{count} earlier messages are in the session.",
    see: "View session",
    seeOf: "View the session of {agent}",
    open: "View the exchange",
    window: "The exchange",
    loading: "Loading.",
    close: "Close",
    notReader: "Only people who can see the session of {agent} can see this.",
    answerStays: "You can still read the answer posted in the thread.",
    unlinked: "Connect your Slack account to Werft to see this.",
    unavailable: "Could not load this now. Try again in a moment.",
  },
  ja: {
    head: {
      handed: "{agents} に作業を依頼しました",
      receiver: "{agents} の回答を待っています",
      giver: "{agents} の回答を待っています",
      asker: "{person} さんの回答を待っています",
      approval: "{agents} に依頼した作業が人の回答を待っています",
      asked: "{agents} から質問がありました",
      unconfirmed: "{agents} に依頼した作業が終わったか確認しています",
      done: "{agents} への依頼が完了",
      failed: "{agents} は依頼された作業を完了できませんでした",
      stopped: "{agents} に依頼した作業が止まりました",
    },
    partly: "{agents} への依頼が終了 · {count}件は未完了",
    split: {
      going: "{into}に分けて進めています",
      over: "{into}に分けた作業",
      into: ["2つ", "3つ", "4つ", "5つ"],
      intoMany: "{count}個",
      done: "{count}件完了",
      failed: "{count}件失敗",
      stopped: "{count}件停止",
      atWork: "{count}件進行中",
      queued: "{count}件は順番待ち",
      and: "、",
    },
    failure: {
      agent_unavailable: "依頼した方が使えないエージェントです。",
      agent_paused: "エージェントが停止しています。",
      no_budget: "エージェントの予算が残っていません。",
      budget_too_small:
        "エージェントの予算は少し残っていますが、モデルを1回呼び出すには足りません。",
      budget_held:
        "エージェントが進めているほかの作業が残りの予算を確保していました。その作業が終わってから、もう一度依頼してください。",
      session_limit: "引き受けたセッションが、決められた上限に達しました。",
      unknown_price:
        "モデルの単価がわからず、費用を計算できません。ワークスペースオーナーに知らせてください。",
      asker_gone: "依頼した方は、もう作業を依頼できません。",
      could_not_start: "セッションを開始できませんでした。",
      not_answered: "承認や回答を期限までに受け取れませんでした。",
      failed: "結果を出せずに終わりました。",
      stopped: "依頼された側が止まりました。",
      giver_stopped: "依頼した側が止まりました。",
      source_deleted: "作業のもとになったメッセージが削除されました。",
    },
    someone: "依頼した方",
    someAgent: "エージェント",
    agents2: "2つのエージェント",
    agents3: "3つのエージェント",
    agents: "{count}個のエージェント",
    oneMessage: "メッセージ 1件",
    messages: "メッセージ {count}件",
    message: {
      request: "{agent} に依頼",
      question: "{agent} からの質問",
      answer: "{agent} の回答",
      decline: "{agent} の回答: できませんでした",
      result: "{agent} の結果",
    },
    requestOf: "{agent} に依頼: {title}",
    emptied: "削除されたメッセージから出た内容のため、表示されません。",
    cut: "… 残りはセッションで見られます。",
    earlier: "これより前のメッセージ {count}件は、セッションで見られます。",
    see: "セッションを見る",
    seeOf: "{agent} のセッションを見る",
    open: "やり取りを見る",
    window: "やり取り",
    loading: "読み込んでいます。",
    close: "閉じる",
    notReader: "{agent} のセッションを見られる人だけが見られます。",
    answerStays: "スレッドに投稿された回答は、そのまま見られます。",
    unlinked: "Slack アカウントを Werft に連携すると見られます。",
    unavailable:
      "今は読み込めませんでした。しばらくしてからもう一度押してください。",
  },
};

const filled = (text: string, words: Readonly<Record<string, string>>) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) => words[name] ?? all);

/** Of whom the line's first words are: one by name, several by how many. */
export function handoffLineAgents(
  locale: UserLocale,
  names: readonly (string | null)[],
): string {
  const words = SLACK_HANDOFF_MESSAGES[locale];
  switch (names.length) {
    case 0:
      return words.someAgent;
    case 1:
      return names[0] ?? words.someAgent;
    case 2:
      return words.agents2;
    case 3:
      return words.agents3;
    default:
      return filled(words.agents, { count: String(names.length) });
  }
}

type HandoffHead = {
  standing: HandoffLineStanding;
  agents: readonly (string | null)[];
  person: string | null;
  /** How many of several were not done. */
  notDone?: number;
};

/** How work stands: whom it waits for, or how it ended. */
export function handoffStandingText(
  locale: UserLocale,
  { standing, agents, person, notDone = 0 }: HandoffHead,
): string {
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const text =
    standing === "done" && notDone > 0 ? words.partly : words.head[standing];
  return filled(text, {
    agents: handoffLineAgents(locale, agents),
    person: person ?? words.someone,
    count: String(notDone),
  });
}

export function handoffLineTells(
  standing: HandoffLineStanding,
): SlackNoticeName {
  switch (standing) {
    case "done":
      return "handoff.done";
    case "failed":
      return "handoff.not_done";
    case "stopped":
      return "handoff.stopped";
    default:
      return "handoff.under_way";
  }
}

/** How many pieces of split work stand how. */
export type SplitCounts = Readonly<
  Record<"done" | "failed" | "stopped" | "atWork" | "queued", number>
>;

/** Work split into pieces: into how many, and how many of them stand how. */
export function splitTitle(locale: UserLocale, pieces: SplitCounts): string {
  const words = SLACK_HANDOFF_MESSAGES[locale].split;
  const { done, failed, stopped, atWork, queued } = pieces;
  const all = done + failed + stopped + atWork + queued;
  const into =
    words.into[all - 2] ?? filled(words.intoMany, { count: String(all) });
  const how = (["done", "failed", "stopped", "atWork", "queued"] as const)
    .filter((one) => pieces[one] > 0)
    .map((one) => filled(words[one], { count: String(pieces[one]) }))
    .join(words.and);
  const head = atWork + queued > 0 ? words.going : words.over;
  return `${filled(head, { into })} · ${how}`;
}

/** The line's first words: how the work stands, and how much was said. */
export function handoffLineTitle(
  locale: UserLocale,
  line: HandoffHead & { messages: number; pieces?: SplitCounts | null },
): string {
  if (line.pieces) return splitTitle(locale, line.pieces);
  const words = SLACK_HANDOFF_MESSAGES[locale];
  const head = handoffStandingText(locale, line);
  const count =
    line.messages === 1
      ? words.oneMessage
      : filled(words.messages, { count: String(line.messages) });
  return `${head} · ${count}`;
}

/** One of the line's own words, with the agent it names. */
export const handoffLineWords = (
  locale: UserLocale,
  text: string,
  words: { agent?: string | null; title?: string; count?: number },
): string =>
  filled(text, {
    agent: words.agent ?? SLACK_HANDOFF_MESSAGES[locale].someAgent,
    ...(words.title !== undefined && { title: words.title }),
    ...(words.count !== undefined && { count: String(words.count) }),
  });
