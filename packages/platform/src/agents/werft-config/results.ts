import {
  DEFAULT_USER_LOCALE,
  type UserLocale,
  type WerftConfigFailureReason,
} from "@werft-ai/contracts";
import {
  type EnvironmentRun,
  environmentStopped,
  SAME_SHAPE_FAILURES_TO_STOP,
} from "./environment-rule.ts";

// The delivery history survives event archival. A later edit can restart
// commands, but it does not earn the same repository a second notice.
export function firstRepositoryStop(runs: readonly EnvironmentRun[]) {
  const stoppedAt = (end: number) => {
    const run = runs[end - 1];
    return (
      !!run &&
      environmentStopped(
        runs.slice(end - SAME_SHAPE_FAILURES_TO_STOP, end),
        run.environmentHash,
      )
    );
  };
  if (runs.length < SAME_SHAPE_FAILURES_TO_STOP || !stoppedAt(runs.length))
    return false;
  for (let end = SAME_SHAPE_FAILURES_TO_STOP; end < runs.length; end++) {
    if (stoppedAt(end)) return false;
  }
  return true;
}

const reasons: Record<UserLocale, Record<WerftConfigFailureReason, string>> = {
  ko: {
    refused: "에이전트가 세 번 연속 명령을 실행하지 않았어요.",
    command_failed: "명령이 세 번 연속 실패했어요.",
    no_result: "세 번 연속 명령 결과를 받지 못했어요.",
  },
  en: {
    refused: "The agent declined to run the commands three times in a row.",
    command_failed: "The commands failed three times in a row.",
    no_result: "The agent left three consecutive runs unreported.",
  },
  ja: {
    refused: "エージェントが3回続けてコマンドを実行しませんでした。",
    command_failed: "コマンドが3回続けて失敗しました。",
    no_result: "3回続けてコマンドの結果が届きませんでした。",
  },
};

export function repositoryStopText(
  locale: UserLocale | null,
  repository: string,
  reason: WerftConfigFailureReason,
) {
  const language = locale ?? DEFAULT_USER_LOCALE;
  const name = repository
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const why = reasons[language][reason];
  switch (language) {
    case "ko":
      return `${name} 저장소에서 ${why} 이 세션에서는 이 저장소의 명령만 건너뛰어요. 다시 켜려면 설정 파일의 명령을 고치거나 새 세션을 여세요.`;
    case "en":
      return `${name} — ${why} This session skips this repository's commands. To run them again, change them in the configuration file or start a new session.`;
    case "ja":
      return `${name} で${why} このセッションではこのリポジトリのコマンドだけを省きます。再び実行するには、設定ファイルのコマンドを直すか、新しいセッションを開始してください。`;
  }
}
