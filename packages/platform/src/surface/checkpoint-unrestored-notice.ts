import {
  DEFAULT_USER_LOCALE,
  RECOVERY_LABELS,
  type ReplacedBase,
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
    `작업 공간을 저장 지점에서 되살리면서 .gitignore로 빠진 경로와 git이 추적하지 않는 심볼릭 링크는 되살리지 않았어요. 필요하면 다시 만들어야 해요: ${list}. 에이전트에게도 같은 내용을 알렸어요.`,
  ja: (list) =>
    `チェックポイントから作業スペースを戻す際、.gitignore で除外されたパスと git が追跡していないシンボリックリンクは戻していません。必要なら作り直してください: ${list}。エージェントにも同じ内容を伝えました。`,
  en: (list) =>
    `The workspace was brought back from its checkpoint without the paths .gitignore leaves out or symbolic links git does not track. Make them again if they are needed: ${list}. The agent was told the same.`,
};

/** One post per attempt whose background work stopped before it ended. */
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

// As the web says it (`session.event.backgroundTasksStopped.workerGone`).
const BACKGROUND_LOST: Record<UserLocale, string> = {
  ko: "배경 작업이 끝나기 전에 멈췄습니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  ja: "バックグラウンド作業は終わる前に止まりました。まだ必要な場合は、もう一度起動するよう依頼してください。",
  en: "The background work stopped before it finished. Ask the agent to start it again if you still need it.",
};

export function backgroundLostNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return BACKGROUND_LOST[locale ?? DEFAULT_USER_LOCALE];
}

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
    overLimit: (count) => `저장 지점의 크기 한도를 넘어서 뺀 stash ${count}개`,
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

/** One post per checkpoint merged onto a new base. */
export function workspaceReplacedDedupeKey(
  workspaceId: string,
  sessionId: string,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-base-missing:${workspaceId}:${sessionId}:${restoredRevision}:${sessionLinkId}`;
}

const REPLACED_COPY: Record<
  UserLocale,
  {
    merged: string;
    // The session's page alone names `lost`.
    left: Record<
      Exclude<keyof ReplacedBase, "lost">,
      (count: number) => string
    >;
  }
> = {
  ko: {
    merged:
      "이 세션이 시작한 커밋이 저장소에서 사라져서, 브랜치의 지금 코드에 바꾼 것을 합쳤어요.",
    left: {
      conflicts: (n) => `겹친 ${n}곳은 파일에 충돌 표시를 해 두었어요.`,
      kept: (n) =>
        `파일 ${n}개는 브랜치의 것을 두었어요. 전에 바꾼 내용이 있으면 옆의 \`.recovered\` 파일에 있어요.`,
      staged: (n) =>
        `staged에만 있던 내용이 든 파일 ${n}개는 옆의 \`.staged\` 파일에 두었어요.`,
      commits: (n) =>
        `커밋 ${n}개는 옮기지 못해서 커밋하지 않은 변경이 됐어요.`,
      branches: (n) => `다른 브랜치 ${n}개는 커밋을 다 옮기지 못했어요.`,
      stashes: (n) => `stash ${n}개는 옮기지 못했어요.`,
    },
  },
  ja: {
    merged:
      "このセッションが始まったコミットがリポジトリになくなったため、ブランチの今のコードに変更を合わせました。",
    left: {
      conflicts: (n) => `重なった ${n} か所はファイルに競合の印を残しました。`,
      kept: (n) =>
        `${n} 件のファイルはブランチの内容のままです。以前の変更があれば、隣の \`.recovered\` ファイルにあります。`,
      staged: (n) =>
        `ステージにだけあった内容は、${n} 件のファイルの隣の \`.staged\` ファイルに置きました。`,
      commits: (n) =>
        `コミット ${n} 件は移せなかったため、未コミットの変更になりました。`,
      branches: (n) =>
        `他のブランチ ${n} 件は、コミットをすべては移せませんでした。`,
      stashes: (n) => `stash ${n} 件は移せませんでした。`,
    },
  },
  en: {
    merged:
      "The commit this session started from is gone from the repository, so its changes were merged onto the branch as it is now.",
    left: {
      conflicts: (n) => `Conflicts are marked in the files (${n}).`,
      kept: (n) =>
        `Files kept as the branch has them: ${n}. Where the session had its own version, it is beside them as \`.recovered\`.`,
      staged: (n) =>
        `Files whose staged content is kept beside them as \`.staged\`: ${n}.`,
      commits: (n) =>
        `Commits that could not be moved, left as uncommitted changes: ${n}.`,
      branches: (n) =>
        `Other branches whose commits could not all be moved: ${n}.`,
      stashes: (n) => `Stash entries that could not be moved: ${n}.`,
    },
  },
};

export function workspaceReplacedNoticeText(
  locale: UserLocale | null | undefined,
  replaced: ReplacedBase,
): string {
  const copy = REPLACED_COPY[locale ?? DEFAULT_USER_LOCALE];
  return [
    copy.merged,
    ...(
      ["conflicts", "kept", "staged", "commits", "branches", "stashes"] as const
    ).flatMap((key) =>
      replaced[key] > 0 ? [copy.left[key](replaced[key])] : [],
    ),
  ].join(" ");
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
  const counted =
    restoreSuccessCount === 0 ? key : `${key}:${restoreSuccessCount}`;
  return attachedId === undefined ? counted : `${counted}:${attachedId}`;
}

const REFUSED_COPY: Record<
  UserLocale,
  { own: string; attached: (id: string) => string; next: string }
> = {
  ko: {
    own: "저장소에 접근할 수 없어서 세션을 이어 가지 못하고 있어요.",
    attached: (id) =>
      `이 세션에 붙인 저장소 \`${id}\`에 접근할 수 없어서 세션을 이어 가지 못하고 있어요.`,
    next: `바꾼 파일은 저장 지점에 그대로 있어요. 접근 권한을 되돌린 뒤 '${RECOVERY_LABELS.ko.retryRestore}'를 눌러 주세요.`,
  },
  ja: {
    own: "リポジトリにアクセスできないため、セッションを続けられません。",
    attached: (id) =>
      `このセッションに追加したリポジトリ \`${id}\` にアクセスできないため、セッションを続けられません。`,
    next: `変更したファイルはチェックポイントに残っています。アクセス権を戻してから「${RECOVERY_LABELS.ja.retryRestore}」を押してください。`,
  },
  en: {
    own: "The session cannot go on because its repository cannot be reached.",
    attached: (id) =>
      `The session cannot go on because \`${id}\`, a repository attached to it, cannot be reached.`,
    next: `The changed files are still in the checkpoint. Give the access back, then choose "${RECOVERY_LABELS.en.retryRestore}".`,
  },
};

/** `attachedId` names the repository when it is not the session's own. */
export function remoteBaseRefusedNoticeText(
  locale: UserLocale | null | undefined,
  attachedId?: string,
): string {
  const copy = REFUSED_COPY[locale ?? DEFAULT_USER_LOCALE];
  const why = attachedId === undefined ? copy.own : copy.attached(attachedId);
  return locale === "ja" ? `${why}${copy.next}` : `${why} ${copy.next}`;
}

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
