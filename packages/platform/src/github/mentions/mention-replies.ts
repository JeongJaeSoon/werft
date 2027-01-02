import type { UserLocale } from "@werft-ai/contracts";
import { breakReferences } from "../../action/index.ts";

/** What the platform says itself where a comment called the App. */
export type MentionReply =
  | "not_linked"
  | "no_agent_use"
  | "unknown_agent"
  | "which_agent"
  | "session_stopped"
  | "late"
  | "stopped"
  | "all_stopped"
  | "all_stopped_issue"
  | "some_stopped"
  | "nothing_to_stop"
  | "nothing_to_stop_issue"
  | "not_stopped"
  | "no_answer"
  | "cannot_work"
  | "failed";

const WORDS: Record<UserLocale, Record<MentionReply, string>> = {
  ko: {
    not_linked:
      "GitHub 계정이 Werft에 연결되어 있지 않아 이 일을 맡지 못했습니다. Werft 콘솔의 내 계정에서 GitHub를 연결한 뒤 다시 불러 주세요.",
    no_agent_use:
      "이 에이전트를 쓸 권한이 없어 이 일을 맡지 못했습니다. 에이전트 관리자나 오너에게 사용 권한을 요청해 주세요.",
    unknown_agent: "그 이름의 에이전트를 찾지 못했습니다.",
    which_agent:
      "어느 에이전트를 부르셨는지 정하지 못했습니다. 이름을 붙여 다시 불러 주세요.",
    session_stopped:
      "이 일을 맡은 세션은 지금 멈춰 있어 새 부탁을 받지 않습니다. Werft에서 세션을 다시 이어 간 뒤 불러 주세요.",
    late: "부르신 지 하루가 넘어 이 일을 하지 않았습니다. 지금도 필요하면 다시 불러 주세요.",
    stopped: "하던 일을 멈췄습니다.",
    all_stopped: "이 PR에서 하던 일을 모두 멈췄습니다.",
    all_stopped_issue: "이 이슈에서 하던 일을 모두 멈췄습니다.",
    some_stopped:
      "일부만 멈췄습니다. 여기서 멈추지 못한 일은 Werft의 세션에서 멈춰 주세요.",
    nothing_to_stop: "지금 이 PR에서 하고 있는 일이 없습니다.",
    nothing_to_stop_issue: "지금 이 이슈에서 하고 있는 일이 없습니다.",
    not_stopped:
      "여기서는 이 일을 멈추지 못했습니다. Werft의 세션에서 멈춰 주세요.",
    no_answer:
      "여기에 답을 남기지 못했습니다. 다르게 물어봐 주시거나, Werft에서 이 에이전트에게 물어봐 주세요.",
    cannot_work:
      "지금은 이 에이전트가 일할 수 없어 부탁하신 일을 하지 못했습니다. 에이전트 관리자나 오너가 Werft 콘솔에서 이 에이전트의 예산과 모델 연결을 확인해 주세요.",
    failed:
      "이 일을 끝내지 못했습니다. 어디까지 했는지는 Werft의 세션에서 볼 수 있습니다.",
  },
  en: {
    not_linked:
      "Your GitHub account is not linked in Werft, so this was not taken on. Link GitHub under your account in the Werft console, then call again.",
    no_agent_use:
      "You may not use this agent, so this was not taken on. Ask one of its managers or a workspace owner for access to it.",
    unknown_agent: "There is no agent of that name.",
    which_agent:
      "It is not clear which agent you mean. Call again with its name.",
    session_stopped:
      "The session that has this work is stopped and takes no new request. Resume it in Werft, then call again.",
    late: "This was not done: more than a day had passed since you called. Call again if you still want it.",
    stopped: "The work here has been stopped.",
    all_stopped: "All work on this pull request has been stopped.",
    all_stopped_issue: "All work on this issue has been stopped.",
    some_stopped:
      "Only some of the work here has been stopped. Stop the rest in its session in Werft.",
    nothing_to_stop: "No work is going on for this pull request right now.",
    nothing_to_stop_issue: "No work is going on for this issue right now.",
    not_stopped:
      "This work could not be stopped from here. Stop it in its session in Werft.",
    no_answer:
      "No answer could be left here. Try asking in another way, or ask this agent in Werft.",
    cannot_work:
      "This agent cannot work right now, so this was not done. One of its managers or a workspace owner can check its budget and model connection in the Werft console.",
    failed:
      "This could not be finished. The session in Werft shows how far it got.",
  },
  ja: {
    not_linked:
      "GitHub アカウントが Werft に連携されていないため、この作業を引き受けられませんでした。Werft コンソールの自分のアカウントで GitHub を連携してから、もう一度メンションしてください。",
    no_agent_use:
      "このエージェントを使う権限がないため、この作業を引き受けられませんでした。エージェントの管理者かワークスペースのオーナーに利用権限を依頼してください。",
    unknown_agent: "その名前のエージェントは見つかりませんでした。",
    which_agent:
      "どのエージェントを呼んだのか分かりませんでした。名前を付けてもう一度メンションしてください。",
    session_stopped:
      "この作業を担当しているセッションは停止中のため、新しい依頼を受けられません。Werft でセッションを再開してからメンションしてください。",
    late: "メンションから 1 日以上たっていたため、この作業は行いませんでした。今も必要であれば、もう一度メンションしてください。",
    stopped: "作業を止めました。",
    all_stopped: "このプルリクエストで進めていた作業をすべて止めました。",
    all_stopped_issue: "この issue で進めていた作業をすべて止めました。",
    some_stopped:
      "一部の作業だけを止めました。ここから止められなかった作業は Werft のセッションで止めてください。",
    nothing_to_stop: "今このプルリクエストで進めている作業はありません。",
    nothing_to_stop_issue: "今この issue で進めている作業はありません。",
    not_stopped:
      "ここからはこの作業を止められませんでした。Werft のセッションで止めてください。",
    no_answer:
      "ここに答えを残せませんでした。別の聞き方で試すか、Werft でこのエージェントに聞いてください。",
    cannot_work:
      "今はこのエージェントが作業できないため、依頼された作業はできませんでした。エージェントの管理者かワークスペースのオーナーが Werft コンソールでこのエージェントの予算とモデル接続を確認してください。",
    failed:
      "この作業を終えられませんでした。どこまで進んだかは Werft のセッションで確認できます。",
  },
};

const CALLED_BY: Record<UserLocale, string> = {
  ko: "부를 수 있는 이름:",
  en: "Names that can be called:",
  ja: "呼べる名前:",
};

const asCode = (text: string) =>
  `\`${breakReferences(text.replace(/[`\s]+/g, " ").trim())}\``;

/** `named`: the agents everyone in the workspace may use, and no other. */
export function mentionReply(
  reply: MentionReply,
  locale: UserLocale,
  named?: { slug: string; names: readonly string[] },
): string {
  const words = WORDS[locale][reply];
  if (named === undefined || named.names.length === 0) return words;
  const calls = named.names.map(
    (name) => `- ${asCode(`@${named.slug} /${name}`)}`,
  );
  return `${words}\n\n${CALLED_BY[locale]}\n${calls.join("\n")}`;
}
