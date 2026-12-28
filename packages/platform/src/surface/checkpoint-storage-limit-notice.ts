import {
  DEFAULT_USER_LOCALE,
  RECOVERY_LABELS,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type CheckpointSizeRefusal,
  DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES,
} from "@werft-ai/runtime-core";

/**
 * One post per stretch over the limit: the pointer does not move while every
 * capture is refused, and the next one that commits ends the stretch.
 */
export function checkpointStorageLimitDedupeKey(
  workspaceId: string,
  sessionId: string,
  pointerRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-storage-limit:${workspaceId}:${sessionId}:${pointerRevision}:${sessionLinkId}`;
}

/** Once per session: a transcript only grows, so its end is told once. */
export function checkpointTranscriptFullDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-transcript-full:${workspaceId}:${sessionId}:${sessionLinkId}`;
}

/**
 * Once per session, however often a transcript crosses the warning again
 * (a start_fresh retires the warning event, not this post).
 */
export function checkpointTranscriptNearFullDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-transcript-near-full:${workspaceId}:${sessionId}:${sessionLinkId}`;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** `checkpoint_workspace_limit_bytes` as a person reads it: 10GB, 512MB. */
export function storageLimitLabel(bytes: number): string {
  return bytes >= GIB
    ? `${Number((bytes / GIB).toFixed(1))}GB`
    : `${Number((bytes / MIB).toFixed(1))}MB`;
}

// Either limit holds a session: the installation's, or the one a bundle of
// its commits has whatever that is, which no setting raises.
const COPY: Record<UserLocale, (limit: string, commits: string) => string> = {
  ko: (limit, commits) =>
    `저장본이 상한(전체 ${limit}, 커밋 ${commits})을 넘어 저장하지 못했어요. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라져요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.`,
  ja: (limit, commits) =>
    `保存データが上限（全体 ${limit}、コミット ${commits}）を超えたため、保存できませんでした。このまま保存できないと作業を止め、保存できなかった変更は失われます。大きなファイルを削除するか作業スペースの外へ移すと解消します。大きなファイルをコミットした場合は、そのコミットも取り消す必要があります。`,
  en: (limit, commits) =>
    `The saved workspace is over its limit (${limit} in all, ${commits} for commits), so it could not be saved. If it still cannot be saved, the work stops and the changes that were not saved are lost. Delete large files or move them out of the workspace to fix this. A commit that added a large file has to be undone too.`,
};

type WorkspaceKind = Exclude<
  CheckpointSizeRefusal["kind"],
  "transcript" | "transcript_part"
>;
type TranscriptKind = Extract<
  CheckpointSizeRefusal["kind"],
  "transcript" | "transcript_part"
>;
/** The measured value when there is one, and what was allowed. */
type Said = (value: string | undefined, allowed: string) => string;

type WorkspaceCopy = Record<WorkspaceKind, Said> & {
  held: string;
  freeFiles: string;
  freeLarge: string;
};

const WORKSPACE_COPY: Record<UserLocale, WorkspaceCopy> = {
  ko: {
    workspace: (value, allowed) =>
      value === undefined
        ? `작업 폴더 저장본이 저장본 하나에 담을 수 있는 ${allowed}를 넘었어요.`
        : `작업 폴더 저장본이 ${value}로, 저장본 하나에 담을 수 있는 ${allowed}를 넘었어요.`,
    bundle: (_, allowed) =>
      `커밋 기록 묶음이 담을 수 있는 ${allowed}를 넘었어요. 이 값은 설정으로 바꿀 수 없어요.`,
    untracked_files: (value, allowed) =>
      value === undefined
        ? `추적하지 않는 파일이 담을 수 있는 ${allowed}개를 넘었어요.`
        : `추적하지 않는 파일이 ${value}개로, 담을 수 있는 ${allowed}개를 넘었어요.`,
    file: (value, allowed) =>
      `파일 하나가 ${value}로, 파일 하나에 담을 수 있는 ${allowed}를 넘었어요.`,
    tracked_changes: (_, allowed) =>
      `지난 저장 뒤 바뀐 추적 파일이 모두 합쳐 담을 수 있는 ${allowed}를 넘었어요.`,
    held: "계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라져요.",
    freeFiles:
      "파일을 지우거나 .gitignore에 넣으면 다음 저장 때 풀려요. 그 파일들은 저장본에 담기지 않아요.",
    freeLarge:
      "큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.",
  },
  ja: {
    workspace: (value, allowed) =>
      value === undefined
        ? `作業フォルダの保存データが、1つの保存データに入る ${allowed} を超えました。`
        : `作業フォルダの保存データが ${value} になり、1つの保存データに入る ${allowed} を超えました。`,
    bundle: (_, allowed) =>
      `コミット履歴のまとまりが、入る ${allowed} を超えました。この値は設定では変えられません。`,
    untracked_files: (value, allowed) =>
      value === undefined
        ? `追跡していないファイルが、入る ${allowed} 個を超えました。`
        : `追跡していないファイルが ${value} 個になり、入る ${allowed} 個を超えました。`,
    file: (value, allowed) =>
      `ファイル1つが ${value} になり、ファイル1つに入る ${allowed} を超えました。`,
    tracked_changes: (_, allowed) =>
      `前回の保存から変わった追跡ファイルの合計が、入る ${allowed} を超えました。`,
    held: "このまま保存できないと作業を止め、保存できなかった変更は失われます。",
    freeFiles:
      "ファイルを削除するか .gitignore に入れると、次の保存で解消します。それらのファイルは保存データに入りません。",
    freeLarge:
      "大きなファイルを削除するか作業スペースの外へ移すと解消します。大きなファイルをコミットした場合は、そのコミットも取り消す必要があります。",
  },
  en: {
    workspace: (value, allowed) =>
      value === undefined
        ? `The saved workspace is over the ${allowed} one checkpoint may hold.`
        : `The saved workspace comes to ${value}, over the ${allowed} one checkpoint may hold.`,
    bundle: (_, allowed) =>
      `The bundle of commits is over the ${allowed} it may hold, which no setting raises.`,
    untracked_files: (value, allowed) =>
      value === undefined
        ? `There are more untracked files than the ${allowed} a checkpoint carries.`
        : `There are ${value} untracked files, over the ${allowed} a checkpoint carries.`,
    file: (value, allowed) =>
      `One file is ${value}, over the ${allowed} a checkpoint restores.`,
    tracked_changes: (_, allowed) =>
      `The tracked files changed since the last save come to more than the ${allowed} a checkpoint stages.`,
    held: "If it still cannot be saved, the work stops and the changes that were not saved are lost.",
    freeFiles:
      "Delete them or list them in .gitignore to fix this at the next save; files left out are not saved.",
    freeLarge:
      "Delete large files or move them out of the workspace to fix this. A commit that added a large file has to be undone too.",
  },
};

const COUNT = new Intl.NumberFormat("en-US");

export function checkpointStorageLimitNoticeText(
  locale: UserLocale | null | undefined,
  limitBytes: number,
  refusal?: CheckpointSizeRefusal,
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  if (
    refusal === undefined ||
    refusal.kind === "transcript" ||
    refusal.kind === "transcript_part"
  ) {
    return COPY[lang](
      storageLimitLabel(limitBytes),
      storageLimitLabel(DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES),
    );
  }
  const copy = WORKSPACE_COPY[lang];
  const label =
    refusal.kind === "untracked_files"
      ? (n: number) => COUNT.format(n)
      : storageLimitLabel;
  const reason = copy[refusal.kind](
    refusal.value === undefined ? undefined : label(refusal.value),
    label(refusal.allowed),
  );
  const free =
    refusal.kind === "untracked_files" ? copy.freeFiles : copy.freeLarge;
  return `${reason} ${copy.held} ${free}`;
}

type TranscriptCopy = Record<TranscriptKind, Said> & {
  unread: string;
  next: string;
};

const TRANSCRIPT_COPY: Record<UserLocale, TranscriptCopy> = {
  ko: {
    transcript: (value, allowed) =>
      `대화 기록이 ${value}로, 담을 수 있는 ${allowed}를 넘어 이 세션은 더 이어갈 수 없어요.`,
    transcript_part: (value, allowed) =>
      `대화 기록의 한 조각이 ${value}로, 한 조각에 담을 수 있는 ${allowed}를 넘어 이 세션은 더 이어갈 수 없어요.`,
    unread:
      "대화 기록이 담을 수 있는 크기를 넘어 이 세션은 더 이어갈 수 없어요.",
    next: `새 세션을 열거나, 웹 세션 화면의 '${RECOVERY_LABELS.ko.startFresh}'으로 이어 가 주세요. 이전 대화 문맥은 빠지고 작업 폴더는 남아요.`,
  },
  ja: {
    transcript: (value, allowed) =>
      `会話の記録が ${value} になり、入る ${allowed} を超えたため、このセッションはこれ以上続けられません。`,
    transcript_part: (value, allowed) =>
      `会話の記録の1つの断片が ${value} になり、1つの断片に入る ${allowed} を超えたため、このセッションはこれ以上続けられません。`,
    unread:
      "会話の記録が入る大きさを超えたため、このセッションはこれ以上続けられません。",
    next: `新しいセッションを開くか、Web のセッション画面の「${RECOVERY_LABELS.ja.startFresh}」で続けてください。これまでの会話の文脈は外れ、作業フォルダは残ります。`,
  },
  en: {
    transcript: (value, allowed) =>
      `The conversation's transcript comes to ${value}, over the ${allowed} it may hold, so this session cannot go on.`,
    transcript_part: (value, allowed) =>
      `One part of the conversation's transcript comes to ${value}, over the ${allowed} one part may hold, so this session cannot go on.`,
    unread:
      "The conversation's transcript is over what it may hold, so this session cannot go on.",
    next: `Open a new session, or carry on with “${RECOVERY_LABELS.en.startFresh}” on the session's web page: the earlier conversation is left behind and the workspace stays.`,
  },
};

export function checkpointTranscriptFullNoticeText(
  locale: UserLocale | null | undefined,
  refusal?: CheckpointSizeRefusal,
): string {
  const copy = TRANSCRIPT_COPY[locale ?? DEFAULT_USER_LOCALE];
  const reason =
    refusal !== undefined &&
    refusal.value !== undefined &&
    (refusal.kind === "transcript" || refusal.kind === "transcript_part")
      ? copy[refusal.kind](
          storageLimitLabel(refusal.value),
          storageLimitLabel(refusal.allowed),
        )
      : copy.unread;
  return `${reason} ${copy.next}`;
}

const NEAR_FULL_COPY: Record<
  UserLocale,
  (value: string, allowed: string) => string
> = {
  ko: (value, allowed) =>
    `대화 기록이 ${value}로, 담을 수 있는 ${allowed}의 80%를 넘었어요. 그 크기에 닿으면 이 세션은 더 이어갈 수 없어요. 지금 일을 마무리하고 새 세션으로 옮기거나, 웹 세션 화면의 '${RECOVERY_LABELS.ko.startFresh}'으로 이어 가 주세요.`,
  ja: (value, allowed) =>
    `会話の記録が ${value} になり、入る ${allowed} の 80% を超えました。その大きさに達すると、このセッションはこれ以上続けられません。いまの作業を仕上げて新しいセッションに移るか、Web のセッション画面の「${RECOVERY_LABELS.ja.startFresh}」で続けてください。`,
  en: (value, allowed) =>
    `The conversation's transcript comes to ${value}, past 80% of the ${allowed} it may hold. Once it reaches that size this session cannot go on. Wrap up the work in hand and move to a new session, or carry on with “${RECOVERY_LABELS.en.startFresh}” on the session's web page.`,
};

export function checkpointTranscriptNearFullNoticeText(
  locale: UserLocale | null | undefined,
  transcriptBytes: number,
  allowedBytes: number,
): string {
  return NEAR_FULL_COPY[locale ?? DEFAULT_USER_LOCALE](
    storageLimitLabel(transcriptBytes),
    storageLimitLabel(allowedBytes),
  );
}
