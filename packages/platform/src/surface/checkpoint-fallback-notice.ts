import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

/**
 * One post in the session's thread per fallback: another attempt that falls
 * back from the same checkpoint to the same earlier one tells nothing new.
 */
export function checkpointFallbackDedupeKey(
  workspaceId: string,
  sessionId: string,
  pointerRevision: number,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-fallback:${workspaceId}:${sessionId}:${pointerRevision}:${restoredRevision}:${sessionLinkId}`;
}

const COPY: Record<UserLocale, (agent: string) => string> = {
  ko: (agent) =>
    `에이전트 ${agent}와(과) 하던 세션의 마지막 checkpoint를 복원하지 못해, 그 전 checkpoint에서 이어 가요. 그 뒤에 바뀐 파일과 에이전트가 기억하던 대화 문맥은 되살리지 못했어요. 이 스레드의 글은 그대로 남아 있어요.`,
  ja: (agent) =>
    `エージェント ${agent} とのセッションの最後の checkpoint を復元できなかったため、その前の checkpoint から続けます。それ以降に変わったファイルと、エージェントが覚えていた会話の文脈は戻せませんでした。このスレッドの投稿はそのまま残っています。`,
  en: (agent) =>
    `The latest checkpoint of your session with agent ${agent} could not be restored, so the session goes on from the one before it. Files changed since then, and the conversation context the agent kept since then, could not be brought back. The posts in this thread stay as they are.`,
};

/** The session link goes in the row's `link_url`. */
export function checkpointFallbackNoticeText(
  locale: UserLocale | null | undefined,
  agent: string,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](agent);
}
