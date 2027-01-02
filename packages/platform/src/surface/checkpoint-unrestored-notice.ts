import {
  type ReplacedBase,
  type StashLeftOut,
  slackLineText,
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
  ja: (more) => ` ほか${more}件`,
  en: (more) => ` and ${more} more`,
};

const UNNAMED: Record<UserLocale, (count: number) => string> = {
  ko: (count) => `보일 수 없는 이름의 파일 ${count}개`,
  ja: (count) => `表示できない名前のファイル${count}件`,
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
  locale: UserLocale,
  { paths, count }: Unrestored,
): string {
  if (paths.length === 0) return UNNAMED[locale](count);
  const more = count - paths.length;
  return `${paths.map((path) => `\`${path}\``).join(", ")}${more > 0 ? MORE[locale](more) : ""}`;
}

/** One post per attempt whose background work stopped before it ended. */
export function seatStopDedupeKey(
  workspaceId: string,
  sessionId: string,
  attemptId: string,
  sessionLinkId: string,
): string {
  return `seat-stop:${workspaceId}:${sessionId}:${attemptId}:${sessionLinkId}`;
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

type Counted<K extends string> = Record<
  UserLocale,
  Record<K, (count: number) => string>
>;

const STASH_REASONS: Counted<keyof StashLeftOut> = {
  ko: {
    ignored: (count) => `.gitignore로 빠지는 파일이 든 것 ${count}개`,
    overLimit: (count) => `저장할 수 있는 크기를 넘은 것 ${count}개`,
    skipped: (count) => `git이 받지 않은 것 ${count}개`,
  },
  ja: {
    ignored: (count) => `.gitignoreで除外されるファイルを含むもの${count}件`,
    overLimit: (count) => `保存できる大きさを超えたもの${count}件`,
    skipped: (count) => `gitが受け付けなかったもの${count}件`,
  },
  en: {
    ignored: (count) => `${count} with files .gitignore leaves out`,
    overLimit: (count) => `${count} over the size that can be saved`,
    skipped: (count) => `${count} refused by git`,
  },
};

// The session's page alone names `lost`.
const REPLACED_LEFT: Counted<Exclude<keyof ReplacedBase, "lost">> = {
  ko: {
    conflicts: (n) => `파일에 충돌 표시가 있는 ${n}곳`,
    kept: (n) =>
      `브랜치의 내용으로 둔 파일 ${n}개(전에 바꾼 내용은 옆의 \`.recovered\` 파일)`,
    staged: (n) =>
      `staged에만 있던 내용을 옆의 \`.staged\` 파일에 둔 파일 ${n}개`,
    commits: (n) => `커밋하지 않은 변경이 된 커밋 ${n}개`,
    branches: (n) => `커밋을 다 옮기지 못한 다른 브랜치 ${n}개`,
    stashes: (n) => `옮기지 못한 stash ${n}개`,
  },
  ja: {
    conflicts: (n) => `ファイルに競合の印がある${n}か所`,
    kept: (n) =>
      `ブランチの内容のままのファイル${n}件（以前の変更は隣の\`.recovered\`ファイル）`,
    staged: (n) =>
      `ステージにだけあった内容を隣の\`.staged\`ファイルに置いたファイル${n}件`,
    commits: (n) => `未コミットの変更になったコミット${n}件`,
    branches: (n) => `コミットをすべては移せなかった他のブランチ${n}件`,
    stashes: (n) => `移せなかったstash${n}件`,
  },
  en: {
    conflicts: (n) => `conflicts marked in the files (${n})`,
    kept: (n) =>
      `files kept as the branch has them (${n}), with what was changed before beside them as \`.recovered\``,
    staged: (n) =>
      `files whose staged content is beside them as \`.staged\` (${n})`,
    commits: (n) => `commits left as uncommitted changes (${n})`,
    branches: (n) => `other branches missing some commits (${n})`,
    stashes: (n) => `stash entries that couldn't be moved (${n})`,
  },
};

/** Each of `keys` there is any of, with its count, in one list. */
const counted = <K extends string>(
  locale: UserLocale,
  words: Counted<K>,
  left: Record<K, number>,
  keys: readonly K[],
): string =>
  keys
    .filter((key) => left[key] > 0)
    .map((key) => words[locale][key](left[key]))
    .join(locale === "ja" ? "、" : ", ");

/** One post per checkpoint merged onto a new base. */
export function workspaceReplacedDedupeKey(
  workspaceId: string,
  sessionId: string,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-base-missing:${workspaceId}:${sessionId}:${restoredRevision}:${sessionLinkId}`;
}

export function workspaceReplacedNoticeText(
  locale: UserLocale,
  replaced: ReplacedBase,
): string {
  const left = counted(locale, REPLACED_LEFT, replaced, [
    "conflicts",
    "kept",
    "staged",
    "commits",
    "branches",
    "stashes",
  ]);
  return slackLineText(
    locale,
    "save.replaced",
    { left },
    left === "" ? "merged" : "check",
  );
}

/**
 * One post per checkpoint and attached repository that would not give the
 * base, and one more after each restore that succeeded in between.
 */
export function remoteBaseRefusedDedupeKey(
  workspaceId: string,
  sessionId: string,
  checkpointRevision: number,
  sessionLinkId: string,
  restoreSuccessCount = 0,
  attachedId?: string,
): string {
  const key = `remote-base-refused:${workspaceId}:${sessionId}:${checkpointRevision}:${sessionLinkId}`;
  // Zero keeps the key earlier releases wrote.
  const base =
    restoreSuccessCount === 0 ? key : `${key}:${restoreSuccessCount}`;
  return attachedId === undefined ? base : `${base}:${attachedId}`;
}

/** What a restore did not bring back; at least one of the two. */
export type NotRestored = {
  paths?: Unrestored | undefined;
  stashes?: StashLeftOut | undefined;
};

/** That in one line: the paths, and the stash entries by reason. */
export function notRestoredText(
  locale: UserLocale,
  { paths, stashes }: NotRestored,
): string {
  const files = paths ? unrestoredPathsList(locale, paths) : "";
  const entries = stashes
    ? counted(locale, STASH_REASONS, stashes, [
        "ignored",
        "overLimit",
        "skipped",
      ])
    : "";
  const both = files !== "" && entries !== "";
  return slackLineText(
    locale,
    "save.not_restored",
    { list: both ? `${files} / stash: ${entries}` : files || entries },
    both ? "both" : files === "" ? "stashes" : "paths",
  );
}
