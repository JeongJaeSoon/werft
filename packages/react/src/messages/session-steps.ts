export const sessionStepsKo = {
  "session.steps.title": "단계",
  "session.steps.progress": "단계 {current}/{total}",
  "session.steps.step": "{number}단계",
  "session.steps.state.done": "마침",
  "session.steps.state.failed": "실패",
  "session.steps.state.went_on": "시간이 길어 이어 감",
  "session.steps.state.moved_on": "서버가 내려가 다른 서버에서 이어 감",
  "session.steps.state.unknown": "결과 모름",
  "session.steps.cutOff": "작업자가 세션을 놓쳐 이 단계가 중간에 끊겼습니다.",
  "session.steps.blocked": "다음 단계를 시작하지 못합니다.",
  "session.steps.openAgent": "에이전트 설정 열기",
  "session.steps.continue": "이 단계 이어서 하기",
  "session.steps.empty": "아직 단계가 없습니다.",
  "session.progress.tools": "도구 호출 {count}",
  "session.progress.toolsAtLeast": "도구 호출 {count}+",
  "session.progress.time": "시간 {duration}",
} as const;

export const sessionStepsEn: Record<keyof typeof sessionStepsKo, string> = {
  "session.steps.title": "Steps",
  "session.steps.progress": "Step {current}/{total}",
  "session.steps.step": "Step {number}",
  "session.steps.state.done": "Done",
  "session.steps.state.failed": "Failed",
  "session.steps.state.went_on": "Carried on after a long run",
  "session.steps.state.moved_on":
    "Carried on elsewhere as its server shut down",
  "session.steps.state.unknown": "Outcome unknown",
  "session.steps.cutOff":
    "The worker lost the session, so this step was cut off partway.",
  "session.steps.blocked": "The next step cannot start.",
  "session.steps.openAgent": "Open agent settings",
  "session.steps.continue": "Continue this step",
  "session.steps.empty": "No steps yet.",
  "session.progress.tools": "Tool calls {count}",
  "session.progress.toolsAtLeast": "Tool calls {count}+",
  "session.progress.time": "Time {duration}",
};

export const sessionStepsJa: Record<keyof typeof sessionStepsKo, string> = {
  "session.steps.title": "ステップ",
  "session.steps.progress": "ステップ {current}/{total}",
  "session.steps.step": "ステップ{number}",
  "session.steps.state.done": "完了",
  "session.steps.state.failed": "失敗",
  "session.steps.state.went_on": "長時間のため継続",
  "session.steps.state.moved_on": "サーバー停止のため別のサーバーで継続",
  "session.steps.state.unknown": "結果不明",
  "session.steps.cutOff":
    "ワーカーがセッションを失ったため、このステップは途中で中断されました。",
  "session.steps.blocked": "次のステップを開始できません。",
  "session.steps.openAgent": "エージェント設定を開く",
  "session.steps.continue": "このステップを続ける",
  "session.steps.empty": "まだステップがありません。",
  "session.progress.tools": "ツール呼び出し {count}",
  "session.progress.toolsAtLeast": "ツール呼び出し {count}+",
  "session.progress.time": "時間 {duration}",
};
