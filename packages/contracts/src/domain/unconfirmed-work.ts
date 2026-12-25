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

/** Whom a session's end is told: who asked for the work, or an agent's admin. */
export const ENDING_ASKED_AS_VALUES = ["requester", "agent_admin"] as const;
export type EndingAskedAs = (typeof ENDING_ASKED_AS_VALUES)[number];

type EndingNotice = {
  as: EndingAskedAs;
  agentName: string;
  /** Null when its reader cannot see the session now; its title may be none. */
  session: { title: string | null } | null;
  sessionId: string;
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
    closed: Record<EndingAskedAs, string>;
    closedUnnamed: Record<EndingAskedAs, string>;
    unconfirmed: string;
    hidden: string;
  }
> = {
  ko: {
    closed: {
      requester: "맡기신 세션이 닫혔어요: {title}",
      agent_admin: "{agent}가 스스로 하던 세션이 닫혔어요: {title}",
    },
    closedUnnamed: {
      requester: "맡기신 세션 하나가 닫혔어요.",
      agent_admin: "{agent}가 스스로 하던 세션 하나가 닫혔어요.",
    },
    unconfirmed:
      "하던 일이 밖에 이미 반영됐을 수 있어요. 끝났는지는 확인하지 못했어요.",
    hidden:
      "지금은 볼 수 없는 세션이라 내용은 적지 않았어요. 확인이 필요하면 어드민에게 세션 ID {id}를 알려 주세요.",
  },
  en: {
    closed: {
      requester: "A session you asked for was closed: {title}",
      agent_admin: "A session {agent} started on its own was closed: {title}",
    },
    closedUnnamed: {
      requester: "A session you asked for was closed.",
      agent_admin: "A session {agent} started on its own was closed.",
    },
    unconfirmed:
      "The work in progress may already have taken effect outside. I could not confirm whether it finished.",
    hidden:
      "You can no longer see this session, so its content is left out. To have it checked, give an admin the session ID {id}.",
  },
  ja: {
    closed: {
      requester: "依頼されたセッションが閉じられました: {title}",
      agent_admin:
        "{agent} が自分で進めていたセッションが閉じられました: {title}",
    },
    closedUnnamed: {
      requester: "依頼されたセッションが1件閉じられました。",
      agent_admin: "{agent} が自分で進めていたセッションが1件閉じられました。",
    },
    unconfirmed:
      "進行中の作業がすでに外部に反映されている可能性があります。終わったかどうかは確認できませんでした。",
    hidden:
      "現在は閲覧できないセッションのため、内容は記載していません。確認が必要な場合は、管理者にセッション ID {id} を伝えてください。",
  },
};

/**
 * What the person whose work a closed session was doing is told, the same in
 * Slack and in the console's inbox. Someone who cannot see the session now
 * gets neither its title nor the work, only its id to have it checked.
 */
export function endingNoticeText(
  locale: UserLocale,
  { as, agentName, session, sessionId }: EndingNotice,
): string {
  const copy = COPY[locale];
  const said = (line: string) =>
    line
      .replace("{agent}", () => agentName)
      .replace("{title}", () => session?.title ?? "")
      .replace("{id}", () => sessionId);
  if (session === null) {
    return `${said(copy.closedUnnamed[as])} ${copy.unconfirmed} ${said(copy.hidden)}`;
  }
  const closed = session.title === null ? copy.closedUnnamed : copy.closed;
  return `${said(closed[as])}\n${copy.unconfirmed}`;
}
