import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";

/**
 * Work outside that its people were told nobody could confirm, and that was
 * confirmed since. A `workflow_run` was started or not: how it ran is not told.
 */
export const lateWorkSchema = z.object({
  came_out: z.array(
    z.object({
      work: z.enum(["comment", "merge", "workflow_run"]),
      result: z.enum(["done", "not_done"]),
    }),
  ),
  /** Whether work is left that nobody can say the end of. */
  left: z.boolean(),
});
export type LateWork = z.infer<typeof lateWorkSchema>;
export type LateWorkCameOut = LateWork["came_out"][number];
export type LateWorkName = LateWorkCameOut["work"];

type Said = Record<LateWorkCameOut["result"], string>;

const COPY: Record<
  UserLocale,
  Record<LateWorkName, Said & { cutOff: string; alone?: Said }>
> = {
  ko: {
    comment: {
      cutOff: "GitHub에 댓글을 쓰던 중에 끊겼어요.",
      done: "댓글은 올라갔어요.",
      not_done: "댓글은 올라가지 않았어요.",
      alone: {
        done: "GitHub 댓글은 올라갔어요.",
        not_done: "GitHub 댓글은 올라가지 않았어요.",
      },
    },
    merge: {
      cutOff: "PR을 병합하던 중에 끊겼어요.",
      done: "PR은 병합됐어요.",
      not_done: "PR은 병합되지 않았어요.",
    },
    workflow_run: {
      cutOff: "워크플로를 실행하던 중에 끊겼어요.",
      done: "실행은 시작됐어요.",
      not_done: "실행은 시작되지 않았어요.",
    },
  },
  en: {
    comment: {
      cutOff: "I was cut off while posting a GitHub comment.",
      done: "The comment was posted.",
      not_done: "The comment was not posted.",
      alone: {
        done: "The GitHub comment was posted.",
        not_done: "The GitHub comment was not posted.",
      },
    },
    merge: {
      cutOff: "I was cut off while merging the PR.",
      done: "The PR was merged.",
      not_done: "The PR was not merged.",
    },
    workflow_run: {
      cutOff: "I was cut off while starting a workflow.",
      done: "The run was started.",
      not_done: "The run was not started.",
    },
  },
  ja: {
    comment: {
      cutOff: "GitHubにコメントしている途中で途切れました。",
      done: "コメントは投稿されました。",
      not_done: "コメントは投稿されませんでした。",
      alone: {
        done: "GitHubのコメントは投稿されました。",
        not_done: "GitHubのコメントは投稿されませんでした。",
      },
    },
    merge: {
      cutOff: "PRをマージしている途中で途切れました。",
      done: "PRはマージされました。",
      not_done: "PRはマージされませんでした。",
    },
    workflow_run: {
      cutOff: "ワークフローを実行している途中で途切れました。",
      done: "実行は開始されました。",
      not_done: "実行は開始されませんでした。",
    },
  },
};

const SPACE: Record<UserLocale, string> = { ko: " ", en: " ", ja: "" };

/** What a notice says of work that came out: in a `thread`, what it cut off too. */
type Way = "thread" | "person";

const between = (locale: UserLocale, way: Way) =>
  way === "thread" ? "\n" : SPACE[locale];

const sayOne = (
  locale: UserLocale,
  way: Way,
  { work, result }: LateWorkCameOut,
): string => {
  const copy = COPY[locale][work];
  return way === "thread"
    ? `${copy.cutOff}${SPACE[locale]}${copy[result]}`
    : (copy.alone ?? copy)[result];
};

/** What came out, then `unsure` while some work is left. */
export const lateWorkSaid = (
  locale: UserLocale,
  way: Way,
  { came_out, left }: LateWork,
  unsure: string,
): string =>
  [
    ...new Set(came_out.map((one) => sayOne(locale, way, one))),
    ...(left ? [unsure] : []),
  ].join(between(locale, way));

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A notice that said `unsure` of its work, or what some of it came to since
 * then, with what is known now in that place. Its other words stay.
 */
export function withLateWork(
  locale: UserLocale,
  way: Way,
  text: string,
  late: LateWork,
  unsure: string,
): string {
  const works = Object.keys(COPY[locale]) as LateWorkName[];
  const known = [
    unsure,
    ...works.flatMap((work) =>
      (["done", "not_done"] as const).map((result) =>
        sayOne(locale, way, { work, result }),
      ),
    ),
  ];
  const one = `(?:${known.map(literal).join("|")})`;
  const run = new RegExp(`${one}(?:${literal(between(locale, way))}${one})*`);
  return text.replace(run, () => lateWorkSaid(locale, way, late, unsure));
}
