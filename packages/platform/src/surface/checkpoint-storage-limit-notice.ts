import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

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

const COPY: Record<UserLocale, (limit: string) => string> = {
  ko: (limit) =>
    `저장본이 ${limit}를 넘어 이 작업은 자리를 계속 쓰고 있어요. 큰 파일을 커밋하거나 지우면 풀려요.`,
  ja: (limit) =>
    `保存データが ${limit} を超えたため、この作業は実行枠を使い続けています。大きなファイルをコミットするか削除すると解放されます。`,
  en: (limit) =>
    `The saved workspace is over ${limit}, so this session keeps holding its execution slot. Commit or delete large files to free it.`,
};

export function checkpointStorageLimitNoticeText(
  locale: UserLocale | null | undefined,
  limitBytes: number,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](storageLimitLabel(limitBytes));
}
