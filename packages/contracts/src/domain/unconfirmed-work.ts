import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";

/**
 * Work a session was doing outside Werft as it ended, whose result nobody
 * could confirm. Names only: never what a call sent. `other` is a request of
 * the agent's own to an allowed address, which leaves no name.
 */
export const unconfirmedWorkSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["push", "pull_request"]),
    /** `owner/name`. */
    repository: z.string(),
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
  "pull_request",
  "tool",
  "other",
] as const satisfies readonly UnconfirmedWork["kind"][];
export type UnconfirmedWorkKind = (typeof UNCONFIRMED_WORK_KIND_VALUES)[number];

/**
 * Whom a session's end is told: who asked for the work, or the agent's admins
 * when it was the agent's own or who asked is no longer a member. An agent
 * with no admin has the workspace's told, in the console alone.
 */
export const ENDING_ASKED_AS_VALUES = [
  "requester",
  "agent_admin",
  "workspace_admin",
] as const;
export type EndingAskedAs = (typeof ENDING_ASKED_AS_VALUES)[number];

/**
 * What cut the work off: a person closed the session, or a request its turn
 * waited on expired with no answer, which leaves the session open.
 */
export const ENDING_CAUSE_VALUES = ["closed", "wait_expired"] as const;
export type EndingCause = (typeof ENDING_CAUSE_VALUES)[number];

type EndingNotice = {
  cause: EndingCause;
  as: EndingAskedAs;
  agentName: string;
  /** Null when its reader cannot see the session now; its title may be none. */
  session: { title: string | null } | null;
  /** Null for an admin who cannot see the session; no text of theirs has it. */
  sessionId: string | null;
  /** When it was cut off, as its reader is shown a time. */
  endedAt: string;
  kinds: readonly UnconfirmedWorkKind[];
};

/** What opens the place on GitHub where a person can see for themselves. */
export const CHECK_ON_GITHUB: Record<UserLocale, string> = {
  ko: "GitHub에서 확인",
  en: "Check on GitHub",
  ja: "GitHub で確認",
};

const COPY: Record<
  UserLocale,
  {
    closed: Record<"requester" | "admin", string>;
    closedUnnamed: Record<"requester" | "admin", string>;
    expired: Record<"requester" | "admin", string>;
    expiredUnnamed: Record<"requester" | "admin", string>;
    unconfirmed: string;
    hidden: string;
    adminHidden: string;
    time: string;
    work: string;
    kinds: Record<UnconfirmedWorkKind, string>;
  }
> = {
  ko: {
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
    unconfirmed:
      "하던 일이 밖에 이미 반영됐을 수 있어요. 끝났는지는 확인하지 못했어요.",
    hidden:
      "지금은 볼 수 없는 세션이라 내용은 적지 않았어요. 확인이 필요하면 어드민에게 세션 ID {id}를 알려 주세요.",
    adminHidden: "볼 수 없는 세션이라 다른 내용은 적지 않았어요.",
    time: "시각",
    work: "하던 일",
    kinds: {
      push: "GitHub에 올리기",
      pull_request: "PR 열기",
      tool: "바깥 도구 호출",
      other: "바깥 주소에 보낸 요청",
    },
  },
  en: {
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
    unconfirmed:
      "The work in progress may already have taken effect outside. I could not confirm whether it finished.",
    hidden:
      "You can no longer see this session, so its content is left out. To have it checked, give an admin the session ID {id}.",
    adminHidden: "You cannot see this session, so nothing else of it is here.",
    time: "Time",
    work: "Work in progress",
    kinds: {
      push: "Push to GitHub",
      pull_request: "Open a pull request",
      tool: "Call to an outside tool",
      other: "Request to an outside address",
    },
  },
  ja: {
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
    unconfirmed:
      "進行中の作業がすでに外部に反映されている可能性があります。終わったかどうかは確認できませんでした。",
    hidden:
      "現在は閲覧できないセッションのため、内容は記載していません。確認が必要な場合は、管理者にセッション ID {id} を伝えてください。",
    adminHidden: "閲覧できないセッションのため、ほかの内容は記載していません。",
    time: "日時",
    work: "進行中の作業",
    kinds: {
      push: "GitHub へのプッシュ",
      pull_request: "PR の作成",
      tool: "外部ツールの呼び出し",
      other: "外部アドレスへのリクエスト",
    },
  },
};

/**
 * What the person whose work was cut off is told, the same in Slack and in
 * the console's inbox: what cut it off, then that nobody knows how it ended. Someone who cannot see the session now
 * gets neither its title nor the work, only its id to have it checked; an
 * admin told in their place gets the time and the kinds of work, and not the
 * id.
 */
export function endingNoticeText(
  locale: UserLocale,
  { cause, as, agentName, session, sessionId, endedAt, kinds }: EndingNotice,
): string {
  const copy = COPY[locale];
  const to = as === "requester" ? "requester" : "admin";
  const [titled, unnamed] =
    cause === "closed"
      ? [copy.closed, copy.closedUnnamed]
      : [copy.expired, copy.expiredUnnamed];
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
      `${said(unnamed[to])} ${copy.unconfirmed}`,
      `${copy.time}: ${endedAt}`,
      ...(named.length === 0 ? [] : [`${copy.work}: ${named.join(", ")}`]),
      copy.adminHidden,
    ].join("\n");
  }
  if (session === null) {
    return `${said(unnamed[to])} ${copy.unconfirmed} ${said(copy.hidden)}`;
  }
  const opening = session.title === null ? unnamed : titled;
  return `${said(opening[to])}\n${copy.unconfirmed}`;
}
