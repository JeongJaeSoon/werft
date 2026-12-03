import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import { DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES } from "@werft-ai/runtime-core";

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
    `저장본이 상한(전체 ${limit}, 커밋 ${commits})을 넘어 이 작업은 자리를 계속 쓰고 있어요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.`,
  ja: (limit, commits) =>
    `保存データが上限（全体 ${limit}、コミット ${commits}）を超えたため、この作業は実行枠を使い続けています。大きなファイルを削除するか作業スペースの外へ移すと解放されます。大きなファイルをコミットした場合は、そのコミットも取り消す必要があります。`,
  en: (limit, commits) =>
    `The saved workspace is over its limit (${limit} in all, ${commits} for commits), so this session keeps holding its execution slot. Delete large files or move them out of the workspace to free it. A commit that added a large file has to be undone too.`,
};

export function checkpointStorageLimitNoticeText(
  locale: UserLocale | null | undefined,
  limitBytes: number,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](
    storageLimitLabel(limitBytes),
    storageLimitLabel(DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES),
  );
}
