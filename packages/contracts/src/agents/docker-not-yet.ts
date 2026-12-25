import type { UserLocale } from "../access-control/auth.ts";

// No runtime import, zod included: the web console takes these as values
// through @werft-ai/core's root entry, which ships no schema library.

/**
 * True while `installedIsolation` never gives `docker`. Its test turns red once
 * it does: delete both sentences then, and let `agent.docker.unavailable` say
 * that the installation does not provide Docker.
 */
export const DOCKER_NOT_YET = {
  ko: "이 버전은 Docker를 쓰는 세션을 아직 시작하지 않습니다.",
  en: "This version does not start sessions with Docker yet.",
  ja: "このバージョンは Docker を使うセッションをまだ開始しません。",
} as const satisfies Record<UserLocale, string>;

/** The same, where a setting or a repository's file already turned Docker on. */
export const DOCKER_ON_NOT_YET = {
  ko: `${DOCKER_NOT_YET.ko} 켜져 있어도 지금은 Docker 없이 시작합니다.`,
  en: `${DOCKER_NOT_YET.en} Even where Docker is on, they start without it for now.`,
  ja: `${DOCKER_NOT_YET.ja}オンになっていても、今は Docker なしで開始します。`,
} as const satisfies Record<UserLocale, string>;
