import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";
import { type NoticeText, say } from "../notices/definition.ts";
import { slackLineSentences } from "../notices/slack-lines.ts";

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

const CAME_OUT: Record<
  LateWorkName,
  Record<LateWorkCameOut["result"], NoticeText>
> = {
  comment: {
    done: say(
      "GitHub 댓글은 올라갔습니다.",
      "The GitHub comment was posted.",
      "GitHubのコメントは投稿されました。",
    ),
    not_done: say(
      "GitHub 댓글은 올라가지 않았습니다.",
      "The GitHub comment was not posted.",
      "GitHubのコメントは投稿されませんでした。",
    ),
  },
  merge: {
    done: say(
      "PR은 병합되었습니다.",
      "The PR was merged.",
      "PRはマージされました。",
    ),
    not_done: say(
      "PR은 병합되지 않았습니다.",
      "The PR was not merged.",
      "PRはマージされませんでした。",
    ),
  },
  workflow_run: {
    done: say(
      "워크플로 실행은 시작되었습니다.",
      "The workflow run was started.",
      "ワークフローの実行は開始されました。",
    ),
    not_done: say(
      "워크플로 실행은 시작되지 않았습니다.",
      "The workflow run was not started.",
      "ワークフローの実行は開始されませんでした。",
    ),
  },
};
const ANY = Object.values(CAME_OUT).flatMap((said) => Object.values(said));

/** What a line calls the calls of its outside tools nobody could confirm. */
export const UNCONFIRMED_TOOL = say(
  "바깥 도구 사용",
  "using an outside tool",
  "外部ツールの使用",
);
/** The line of its own that a post of an earlier version has for them. */
const EARLIER_TOOL = say(
  "바깥 도구를 쓰던 중에 끊겼어요. 그 일이 됐는지는 확인하지 못했어요.",
  "I was cut off while using an outside tool. I couldn't confirm whether that work was done.",
  "外部ツールを使っている途中で途切れました。その作業が終わったかどうかは確認できませんでした。",
);

/**
 * A thread's `save.waits` with what is known now of its outside tools: what
 * came out on lines of its own, and the tools no longer among what nobody
 * could confirm once nothing of theirs is left. Its other words stay.
 */
export function withLateWork(
  locale: UserLocale,
  text: string,
  { came_out, left }: LateWork,
): string {
  const came = [
    ...new Set(
      came_out.map(({ work, result }) => CAME_OUT[work][result][locale]),
    ),
  ];
  const lines = text
    .split("\n")
    .filter((line) => !ANY.some((said) => said[locale] === line));
  const at = lines.indexOf(EARLIER_TOOL[locale]);
  if (at !== -1) {
    lines.splice(at, left ? 0 : 1, ...came);
    return lines.join("\n");
  }
  const said = lines.join("\n");
  const [decide = "", effect = ""] = slackLineSentences("save.waits").map(
    (sentence) => sentence[locale],
  );
  const [before = "", after = ""] = decide.split("{doing}");
  const effectAt = said.indexOf(effect.split("{time}")[0] ?? "");
  const head = said.slice(0, effectAt).trimEnd();
  if (left || !head.startsWith(before)) return [...came, said].join("\n");
  const rest = head
    .slice(before.length, -after.length)
    .split(", ")
    .filter((doing) => doing !== UNCONFIRMED_TOOL[locale])
    .join(", ");
  const kept =
    rest === ""
      ? said.slice(effectAt)
      : `${before}${rest}${after}${said.slice(head.length)}`;
  return [...came, kept].join("\n");
}
