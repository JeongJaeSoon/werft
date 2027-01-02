import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

/** One post in the session's thread per wait, known by when it began. */
export function workerOutdatedDedupeKey(
  workspaceId: string,
  sessionId: string,
  since: Date,
  sessionLinkId: string,
): string {
  return `worker-outdated:${workspaceId}:${sessionId}:${since.getTime()}:${sessionLinkId}`;
}

const COPY: Record<UserLocale, (agent: string) => string> = {
  ko: (agent) =>
    `에이전트 ${agent}와(과) 하던 세션이 멈췄습니다. 이 세션을 이을 수 있는 worker 이미지를 하루 동안 기다렸지만 없었습니다. 저장한 작업과 기다리던 메시지는 그대로 있습니다. 서버 운영자가 worker까지 업데이트한 뒤에 세션을 열어 이어 갈 방법을 골라 주세요.`,
  ja: (agent) =>
    `エージェント ${agent} とのセッションが止まりました。このセッションを続けられる worker イメージを 1 日待ちましたが、ありませんでした。保存した作業と待っていたメッセージは残っています。サーバーの運用者が worker まで更新したら、セッションを開いて続け方を選んでください。`,
  en: (agent) =>
    `Your session with agent ${agent} has stopped. It waited a day for a worker image that can take it on, and there was none. The saved work and the waiting messages are still there. Once the server's operator has updated the workers too, open the session and choose how it goes on.`,
};

/** The session link goes in the row's `link_url`. */
export function workerOutdatedNoticeText(
  locale: UserLocale | null | undefined,
  agent: string,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](agent);
}
