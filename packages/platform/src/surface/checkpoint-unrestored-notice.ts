import {
  DEFAULT_USER_LOCALE,
  type StashLeftOut,
  type UserLocale,
} from "@werft-ai/contracts";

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

export function checkpointUnrestoredNoticeText(
  locale: UserLocale | null | undefined,
  unrestored: Unrestored,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](
    unrestoredPathsList(locale, unrestored),
  );
}

/** One post per checkpoint brought back, as for the paths it left out. */
export function checkpointStashDedupeKey(
  workspaceId: string,
  sessionId: string,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-stash-unrestored:${workspaceId}:${sessionId}:${restoredRevision}:${sessionLinkId}`;
}

const STASH_REASONS: Record<
  UserLocale,
  { [reason in keyof StashLeftOut]: (count: number) => string }
> = {
  ko: {
    ignored: (count) => `.gitignore로 빠지는 파일이 든 stash ${count}개`,
    overLimit: (count) => `체크포인트 크기 한도를 넘어서 뺀 stash ${count}개`,
    skipped: (count) => `git이 받지 않은 stash ${count}개`,
  },
  ja: {
    ignored: (count) => `.gitignore で除外されるファイルを含むもの ${count} 件`,
    overLimit: (count) =>
      `チェックポイントのサイズ上限のため外したもの ${count} 件`,
    skipped: (count) => `git が受け付けなかったもの ${count} 件`,
  },
  en: {
    ignored: (count) => `${count} with files .gitignore leaves out`,
    overLimit: (count) =>
      `${count} left out to keep the checkpoint under its size limit`,
    skipped: (count) => `${count} refused by git`,
  },
};

const STASH_COPY: Record<
  UserLocale,
  (total: number, reasons: string) => string
> = {
  ko: (total, reasons) =>
    `싣지 못한 stash가 ${total}개 있어서 되살리지 못했어요: ${reasons}. 필요하면 다시 만들어야 해요. 에이전트에게도 같은 내용을 알렸어요.`,
  ja: (total, reasons) =>
    `戻せなかった stash が ${total} 件あります: ${reasons}。必要なら作り直してください。エージェントにも同じ内容を伝えました。`,
  en: (total, reasons) =>
    `${total === 1 ? "1 stash entry" : `${total} stash entries`} could not be brought back: ${reasons}. Make them again if they are needed. The agent was told the same.`,
};

/** The stash entries a restore did not bring back, each reason with its count. */
export function checkpointStashNoticeText(
  locale: UserLocale | null | undefined,
  left: StashLeftOut,
): string {
  const where = locale ?? DEFAULT_USER_LOCALE;
  const reasons = (["ignored", "overLimit", "skipped"] as const)
    .filter((reason) => left[reason] > 0)
    .map((reason) => STASH_REASONS[where][reason](left[reason]));
  return STASH_COPY[where](
    left.ignored + left.overLimit + left.skipped,
    reasons.join(where === "ja" ? "、" : ", "),
  );
}
