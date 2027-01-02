import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";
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
