import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

/**
 * One post per checkpoint brought back: another attempt that restores the
 * same revision finds the same paths gone and tells nothing new.
 */
export function checkpointUnrestoredDedupeKey(
  workspaceId: string,
  sessionId: string,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-unrestored:${workspaceId}:${sessionId}:${restoredRevision}:${sessionLinkId}`;
}

type Unrestored = { paths: readonly string[]; count: number };

const MORE: Record<UserLocale, (more: number) => string> = {
  ko: (more) => ` 외 ${more}개`,
  ja: (more) => ` ほか ${more} 件`,
  en: (more) => ` and ${more} more`,
};

const UNNAMED: Record<UserLocale, (count: number) => string> = {
  ko: (count) => `보일 수 없는 이름의 파일 ${count}개`,
  ja: (count) => `表示できない名前のファイル ${count} 件`,
  en: (count) =>
    `${count === 1 ? "1 file" : `${count} files`} with a name that cannot be shown`,
};

/**
 * The paths as one line: those named, then how many more there were. Each
 * name is a code span, which Slack shows as written: `_it_.txt` is not
 * italic, `evil.com` not a link, and the guard leaves `@channel.txt` whole.
 * A name never holds a backtick (UNRESTORED_PATH_PATTERN). When no name may
 * be shown, the line only says how many files that is.
 */
export function unrestoredPathsList(
  locale: UserLocale | null | undefined,
  unrestored: Unrestored,
): string {
  if (unrestored.paths.length === 0) {
    return UNNAMED[locale ?? DEFAULT_USER_LOCALE](unrestored.count);
  }
  const more = unrestored.count - unrestored.paths.length;
  return `${unrestored.paths.map((path) => `\`${path}\``).join(", ")}${more > 0 ? MORE[locale ?? DEFAULT_USER_LOCALE](more) : ""}`;
}

const COPY: Record<UserLocale, (list: string) => string> = {
  ko: (list) =>
    `작업 공간을 체크포인트에서 되살리면서 .gitignore로 빠진 경로는 되살리지 않았어요. 필요하면 다시 만들어야 해요: ${list}. 에이전트에게도 같은 내용을 알렸어요.`,
  ja: (list) =>
    `チェックポイントから作業スペースを戻す際、.gitignore で除外されたパスは戻していません。必要なら作り直してください: ${list}。エージェントにも同じ内容を伝えました。`,
  en: (list) =>
    `The workspace was brought back from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: ${list}. The agent was told the same.`,
};

/** One post per attempt that stopped background work to hand its slot on. */
export function seatStopDedupeKey(
  workspaceId: string,
  sessionId: string,
  attemptId: string,
  sessionLinkId: string,
): string {
  return `seat-stop:${workspaceId}:${sessionId}:${attemptId}:${sessionLinkId}`;
}

// Never which work: a command line may hold a secret.
const SEAT_STOP: Record<UserLocale, string> = {
  ko: "배경 작업을 멈췄어요.",
  ja: "バックグラウンド作業を停止しました。",
  en: "I stopped the background work.",
};

export function seatStopNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return SEAT_STOP[locale ?? DEFAULT_USER_LOCALE];
}

export function checkpointUnrestoredNoticeText(
  locale: UserLocale | null | undefined,
  unrestored: Unrestored,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](
    unrestoredPathsList(locale, unrestored),
  );
}
