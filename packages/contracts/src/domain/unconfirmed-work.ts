import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";
import type { ApiName } from "./api-name.ts";
import type { SlackNoticeName } from "./slack-notice-kinds.ts";

/**
 * Work a session was doing outside Werft as it ended, whose result nobody
 * could confirm. Names only: never what a call sent. `other` is a request of
 * the agent's own to an allowed address, which leaves no name.
 */
export const unconfirmedWorkSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("push"),
    /** `owner/name`. */
    repository: z.string(),
    /** A tag is `refs/tags/<tag>`. */
    branch: z.string(),
    /** Where a person can look; null when the repository is not on GitHub. */
    url: z.string().nullable(),
  }),
  z.object({ kind: z.literal("tool"), server: z.string(), tool: z.string() }),
  z.object({ kind: z.literal("other") }),
]);
export type UnconfirmedWork = z.infer<typeof unconfirmedWorkSchema>;

export const UNCONFIRMED_WORK_KIND_VALUES = [
  "push",
  "tool",
  "other",
] as const satisfies readonly UnconfirmedWork["kind"][];
export type UnconfirmedWorkKind = (typeof UNCONFIRMED_WORK_KIND_VALUES)[number];

/**
 * Whom a session's end is told: who asked for the work, or the agent's managers
 * when it was the agent's own or who asked is no longer a member. An agent
 * with no manager has the workspace's told, in the console alone.
 */
export const ENDING_ASKED_AS_VALUES = [
  "requester",
  "agent_admin",
  "workspace_admin",
] as const;
export type EndingAskedAs = (typeof ENDING_ASKED_AS_VALUES)[number];

/**
 * What cut the work off: a person closed the session, a request its turn
 * waited on expired with no answer, or its turn was cut off midway:
 * `handed_cut_off` for work another agent handed the session, which no person
 * writes to. All but the first leave the session open. `saves_failing` cut
 * nothing off yet: the open session cannot be saved, and its unsaved work is
 * given up if that goes on. `handed_unconfirmed` says no end either: the
 * worker on work another agent handed on is silent, and nobody has seen it
 * gone.
 */
export const ENDING_CAUSE_VALUES = [
  "closed",
  "wait_expired",
  "cut_off",
  "handed_cut_off",
  "saves_failing",
  "handed_unconfirmed",
] as const;
export type EndingCause = (typeof ENDING_CAUSE_VALUES)[number];

/** The Slack notice each cause's direct message is. */
export const ENDING_TELLS = {
  closed: "ending.closed",
  wait_expired: "ending.expired",
  cut_off: "ending.cut_off",
  handed_cut_off: "ending.cut_off",
  saves_failing: "ending.failing",
  handed_unconfirmed: "ending.unconfirmed",
} as const satisfies Record<EndingCause, SlackNoticeName>;

/** How work came out that was confirmed only once its people had been told. */
export const LATE_WORK_RESULT_VALUES = ["done", "not_done"] as const;
export type LateWorkResult = (typeof LATE_WORK_RESULT_VALUES)[number];

type EndingNotice = {
  cause: EndingCause;
  /** Absent while nobody can say how all of the work came out. */
  result?: LateWorkResult | undefined;
  as: EndingAskedAs | ApiName<EndingAskedAs>;
  agentName: string;
  /** Null when its reader cannot see the session now; its title may be none. */
  session: { title: string | null } | null;
  /** Null for an owner who cannot see the session; no text of theirs has it. */
  sessionId: string | null;
  /** When it was cut off, as its reader is shown a time. */
  endedAt: string;
  kinds: readonly UnconfirmedWorkKind[];
  /** False when no push can keep what `saves_failing` tells of. */
  pushable?: boolean | undefined;
};

/** What opens the place on GitHub where a person can see for themselves. */
export const CHECK_ON_GITHUB: Record<UserLocale, string> = {
  ko: "GitHub에서 확인",
  en: "Check on GitHub",
  ja: "GitHub で確認",
};

/** What comes of a save that is never made. */
export const SAVES_NEVER_MADE: Record<UserLocale, string> = {
  ko: "끝내 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경과 대화는 사라져요.",
  ja: "最後まで保存できないと作業を止め、保存できなかった変更と会話は失われます。",
  en: "If it still can't be saved, the work stops, and the changes and conversation that weren't saved are lost.",
};

const COPY: Record<
  UserLocale,
  {
    failing: Record<"requester" | "admin", string>;
    failingUnnamed: Record<"requester" | "admin", string>;
    closed: Record<"requester" | "admin", string>;
    closedUnnamed: Record<"requester" | "admin", string>;
    expired: Record<"requester" | "admin", string>;
    expiredUnnamed: Record<"requester" | "admin", string>;
    cutOff: Record<"requester" | "admin", string>;
    cutOffUnnamed: Record<"requester" | "admin", string>;
    handedOpen: Record<"requester" | "admin", string>;
    handedOpenUnnamed: Record<"requester" | "admin", string>;
    stillAsked: string;
    waitOrEnd: string;
    goesOn: string;
    keepChanges: string;
    unconfirmed: string;
    result: Record<LateWorkResult, string>;
    hidden: string;
    adminHidden: string;
    time: string;
    work: string;
    kinds: Record<UnconfirmedWorkKind, string>;
  }
> = {
  ko: {
    failing: {
      requester: "맡기신 세션에서 바꾼 것을 저장하지 못하고 있어요: {title}",
      admin: "{agent}의 세션에서 바꾼 것을 저장하지 못하고 있어요: {title}",
    },
    failingUnnamed: {
      requester: "맡기신 세션에서 바꾼 것을 저장하지 못하고 있어요.",
      admin: "{agent}의 세션에서 바꾼 것을 저장하지 못하고 있어요.",
    },
    closed: {
      requester: "맡기신 세션이 닫혔어요: {title}",
      admin: "{agent}의 세션이 닫혔어요: {title}",
    },
    closedUnnamed: {
      requester: "맡기신 세션 하나가 닫혔어요.",
      admin: "{agent}의 세션 하나가 닫혔어요.",
    },
    expired: {
      requester:
        "답을 기다리던 요청이 만료되어, 맡기신 세션에서 하던 일이 끊겼어요: {title}",
      admin:
        "답을 기다리던 요청이 만료되어, {agent}의 세션에서 하던 일이 끊겼어요: {title}",
    },
    expiredUnnamed: {
      requester:
        "답을 기다리던 요청이 만료되어, 맡기신 세션에서 하던 일이 끊겼어요.",
      admin:
        "답을 기다리던 요청이 만료되어, {agent}의 세션에서 하던 일이 끊겼어요.",
    },
    cutOff: {
      requester: "맡기신 세션에서 하던 일이 중간에 끊겼어요: {title}",
      admin: "{agent}의 세션에서 하던 일이 중간에 끊겼어요: {title}",
    },
    cutOffUnnamed: {
      requester: "맡기신 세션에서 하던 일이 중간에 끊겼어요.",
      admin: "{agent}의 세션에서 하던 일이 중간에 끊겼어요.",
    },
    handedOpen: {
      requester:
        "{agent}에게 맡긴 일이 끝났는지 아직 확인하지 못했어요: {title}",
      admin: "{agent}에게 맡긴 일이 끝났는지 아직 확인하지 못했어요: {title}",
    },
    handedOpenUnnamed: {
      requester: "{agent}에게 맡긴 일이 끝났는지 아직 확인하지 못했어요.",
      admin: "{agent}에게 맡긴 일이 끝났는지 아직 확인하지 못했어요.",
    },
    stillAsked:
      "일하던 실행에서 15분 넘게 소식이 없어 계속 확인하고 있어요. 실패했다는 뜻은 아니에요.",
    waitOrEnd:
      "기다리셔도 돼요. 그만 기다리려면 그 세션에서 [세션 종료]를 눌러 주세요.",
    goesOn:
      "세션에 이어서 말하면 마지막으로 저장한 때부터 이어 가요. 그 뒤에 바꾼 파일은 남아 있지 않아요.",
    keepChanges:
      "꼭 남겨야 하는 변경이 있으면 지금 그 세션에서 GitHub에 올려 달라고 말해 주세요.",
    unconfirmed:
      "하던 일이 밖에 이미 반영됐을 수 있어요. 끝났는지는 확인하지 못했어요.",
    result: {
      done: "하던 일은 처리됐어요.",
      not_done: "하던 일은 처리되지 않았어요.",
    },
    hidden:
      "지금은 볼 수 없는 세션이라 내용은 적지 않았어요. 확인이 필요하면 오너에게 세션 ID({id})를 알려 주세요.",
    adminHidden: "볼 수 없는 세션이라 다른 내용은 적지 않았어요.",
    time: "시각",
    work: "하던 일",
    kinds: {
      push: "GitHub에 올리기",
      tool: "바깥 도구 호출",
      other: "바깥 주소에 보낸 요청",
    },
  },
  en: {
    failing: {
      requester:
        "What changed in a session you asked for can't be saved: {title}",
      admin: "What changed in a session of {agent} can't be saved: {title}",
    },
    failingUnnamed: {
      requester: "What changed in a session you asked for can't be saved.",
      admin: "What changed in a session of {agent} can't be saved.",
    },
    closed: {
      requester: "A session you asked for was closed: {title}",
      admin: "A session of {agent} was closed: {title}",
    },
    closedUnnamed: {
      requester: "A session you asked for was closed.",
      admin: "A session of {agent} was closed.",
    },
    expired: {
      requester:
        "A request expired with no answer, which cut off the work in a session you asked for: {title}",
      admin:
        "A request expired with no answer, which cut off the work in a session of {agent}: {title}",
    },
    expiredUnnamed: {
      requester:
        "A request expired with no answer, which cut off the work in a session you asked for.",
      admin:
        "A request expired with no answer, which cut off the work in a session of {agent}.",
    },
    cutOff: {
      requester:
        "The work in a session you asked for was cut off midway: {title}",
      admin: "The work in a session of {agent} was cut off midway: {title}",
    },
    cutOffUnnamed: {
      requester: "The work in a session you asked for was cut off midway.",
      admin: "The work in a session of {agent} was cut off midway.",
    },
    handedOpen: {
      requester:
        "I could not confirm yet whether the work handed to {agent} finished: {title}",
      admin:
        "I could not confirm yet whether the work handed to {agent} finished: {title}",
    },
    handedOpenUnnamed: {
      requester:
        "I could not confirm yet whether the work handed to {agent} finished.",
      admin:
        "I could not confirm yet whether the work handed to {agent} finished.",
    },
    stillAsked:
      "Nothing has been heard from its run for more than 15 minutes, and I keep checking. This does not mean that it failed.",
    waitOrEnd:
      "You can wait. To stop waiting, press [End session] in that session.",
    goesOn:
      "Send a message in the session and it goes on from the last save. The files changed after that are gone.",
    keepChanges:
      "If there are changes you need to keep, ask in that session now for them to be pushed to GitHub.",
    unconfirmed:
      "The work in progress may already have taken effect outside. I could not confirm whether it finished.",
    result: {
      done: "The work in progress was done.",
      not_done: "The work in progress was not done.",
    },
    hidden:
      "You can no longer see this session, so its content is left out. To have it checked, give an owner the session ID {id}.",
    adminHidden: "You cannot see this session, so nothing else of it is here.",
    time: "Time",
    work: "Work in progress",
    kinds: {
      push: "Push to GitHub",
      tool: "Call to an outside tool",
      other: "Request to an outside address",
    },
  },
  ja: {
    failing: {
      requester:
        "依頼されたセッションで変更した内容を保存できていません: {title}",
      admin: "{agent} のセッションで変更した内容を保存できていません: {title}",
    },
    failingUnnamed: {
      requester: "依頼されたセッションで変更した内容を保存できていません。",
      admin: "{agent} のセッションで変更した内容を保存できていません。",
    },
    closed: {
      requester: "依頼されたセッションが閉じられました: {title}",
      admin: "{agent} のセッションが閉じられました: {title}",
    },
    closedUnnamed: {
      requester: "依頼されたセッションが1件閉じられました。",
      admin: "{agent} のセッションが1件閉じられました。",
    },
    expired: {
      requester:
        "回答を待っていたリクエストの期限が切れたため、依頼されたセッションの作業が途中で止まりました: {title}",
      admin:
        "回答を待っていたリクエストの期限が切れたため、{agent} のセッションの作業が途中で止まりました: {title}",
    },
    expiredUnnamed: {
      requester:
        "回答を待っていたリクエストの期限が切れたため、依頼されたセッションの作業が途中で止まりました。",
      admin:
        "回答を待っていたリクエストの期限が切れたため、{agent} のセッションの作業が途中で止まりました。",
    },
    cutOff: {
      requester: "依頼されたセッションの作業が途中で途切れました: {title}",
      admin: "{agent} のセッションの作業が途中で途切れました: {title}",
    },
    cutOffUnnamed: {
      requester: "依頼されたセッションの作業が途中で途切れました。",
      admin: "{agent} のセッションの作業が途中で途切れました。",
    },
    handedOpen: {
      requester:
        "{agent} に依頼した作業が終わったかどうか、まだ確認できていません: {title}",
      admin:
        "{agent} に依頼した作業が終わったかどうか、まだ確認できていません: {title}",
    },
    handedOpenUnnamed: {
      requester:
        "{agent} に依頼した作業が終わったかどうか、まだ確認できていません。",
      admin:
        "{agent} に依頼した作業が終わったかどうか、まだ確認できていません。",
    },
    stillAsked:
      "作業していた実行から15分以上応答がないため、確認を続けています。失敗したという意味ではありません。",
    waitOrEnd:
      "このまま待つこともできます。待つのをやめる場合は、そのセッションで[セッションを終了]を押してください。",
    goesOn:
      "セッションに続けてメッセージを送ると、最後に保存した時点から続けます。その後に変更したファイルは残っていません。",
    keepChanges:
      "残しておきたい変更があれば、今のうちにそのセッションで GitHub へ push するよう伝えてください。",
    unconfirmed:
      "進行中の作業がすでに外部に反映されている可能性があります。終わったかどうかは確認できませんでした。",
    result: {
      done: "進行中だった作業は完了しました。",
      not_done: "進行中だった作業は完了しませんでした。",
    },
    hidden:
      "現在は閲覧できないセッションのため、内容は記載していません。確認が必要な場合は、オーナーにセッション ID {id} を伝えてください。",
    adminHidden: "閲覧できないセッションのため、ほかの内容は記載していません。",
    time: "日時",
    work: "進行中の作業",
    kinds: {
      push: "GitHub へのプッシュ",
      tool: "外部ツールの呼び出し",
      other: "外部アドレスへのリクエスト",
    },
  },
};

/** An `endingNoticeText` that left the work unconfirmed, with its result. */
export const endingNoticeWithResult = (
  locale: UserLocale,
  text: string,
  result: LateWorkResult,
): string =>
  text.replace(COPY[locale].unconfirmed, () => COPY[locale].result[result]);

/**
 * What the person whose work was cut off is told, the same in Slack and in
 * the console's inbox: what cut it off, then that nobody knows how it ended.
 * Someone who cannot see the session now gets neither its title nor the work,
 * only its id to have it checked; an owner told in their place gets the time
 * and the kinds of work, and not the id.
 */
export function endingNoticeText(
  locale: UserLocale,
  {
    cause,
    result,
    as,
    agentName,
    session,
    sessionId,
    endedAt,
    kinds,
    pushable = true,
  }: EndingNotice,
): string {
  const copy = COPY[locale];
  const to = as === "requester" ? "requester" : "admin";
  const [titled, unnamed] = {
    closed: [copy.closed, copy.closedUnnamed] as const,
    wait_expired: [copy.expired, copy.expiredUnnamed] as const,
    cut_off: [copy.cutOff, copy.cutOffUnnamed] as const,
    handed_cut_off: [copy.cutOff, copy.cutOffUnnamed] as const,
    saves_failing: [copy.failing, copy.failingUnnamed] as const,
    handed_unconfirmed: [copy.handedOpen, copy.handedOpenUnnamed] as const,
  }[cause];
  const then =
    cause === "saves_failing"
      ? SAVES_NEVER_MADE[locale]
      : cause === "handed_unconfirmed"
        ? copy.stillAsked
        : result === undefined
          ? copy.unconfirmed
          : copy.result[result];
  const said = (line: string) =>
    line
      .replace("{agent}", () => agentName)
      .replace("{title}", () => session?.title ?? "")
      .replace("{id}", () => sessionId ?? "");
  if (session === null && to === "admin") {
    const named = UNCONFIRMED_WORK_KIND_VALUES.filter((kind) =>
      kinds.includes(kind),
    ).map((kind) => copy.kinds[kind]);
    return [
      `${said(unnamed[to])} ${then}`,
      `${copy.time}: ${endedAt}`,
      ...(named.length === 0 ? [] : [`${copy.work}: ${named.join(", ")}`]),
      copy.adminHidden,
    ].join("\n");
  }
  if (session === null) {
    return `${said(unnamed[to])} ${then} ${said(copy.hidden)}`;
  }
  const opening = session.title === null ? unnamed : titled;
  // What its reader can do in the session, which only one who sees it can.
  const next =
    cause === "cut_off"
      ? `\n${copy.goesOn}`
      : cause === "saves_failing" && pushable
        ? ` ${copy.keepChanges}`
        : cause === "handed_unconfirmed"
          ? `\n${copy.waitOrEnd}`
          : "";
  return `${said(opening[to])}\n${then}${next}`;
}
