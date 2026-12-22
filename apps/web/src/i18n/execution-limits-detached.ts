/** The execution settings row for how long idle sessions keep workspaces. */
export const ko = {
  "limits.detached.title": "쉬는 세션의 작업 공간",
  "limits.detached.hint":
    "작업자가 떠나 쉬고 있는 열린 세션의 작업 공간을, 작업자가 떠난 때부터 남겨 두는 시간입니다.",
  "limits.detached.detail":
    "마지막으로 돈 턴까지 체크포인트가 덮은 세션만 지나면 회수하고, 다음 입력은 그 체크포인트에서 새 작업 공간으로 되살립니다. 0이면 다음 정리 때 바로 회수합니다.",
  "limits.detached.label": "작업자가 떠난 뒤 남겨 두는 시간 (초)",
  "limits.detached.unit": "초",
  "limits.detached.value": "{value}초",
  "limits.detached.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 회수하지 않습니다. 끝난 세션의 작업 공간은 계속 회수합니다.",
  "limits.detached.applies":
    "저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 회수합니다.",
  "limits.detached.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.detached.saved": "쉬는 세션의 작업 공간 보존 시간을 저장했습니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.detached.title": "Idle sessions' workspaces",
  "limits.detached.hint":
    "How long an open session whose worker left keeps its workspace, from when the worker left.",
  "limits.detached.detail":
    "Only a session whose checkpoint covers its last turn is reclaimed past it, and its next input restores that checkpoint on a new workspace. With 0 it is reclaimed at the next cleanup.",
  "limits.detached.label": "Keep after the worker left (seconds)",
  "limits.detached.unit": "seconds",
  "limits.detached.value": "{value} seconds",
  "limits.detached.refused":
    "no stopped, paused or idle session's workspace is reclaimed; finished sessions' workspaces still are.",
  "limits.detached.applies":
    "A save applies within 10 seconds, from the next cleanup on. A shorter time reclaims workspaces already past it at the next cleanup.",
  "limits.detached.invalid": "Enter a whole number of seconds from 0 to {max}.",
  "limits.detached.saved": "Saved how long idle sessions keep workspaces.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.detached.title": "待機中のセッションの作業領域",
  "limits.detached.hint":
    "ワーカーが離れた開いたセッションの作業領域を、ワーカーが離れたときから残しておく時間です。",
  "limits.detached.detail":
    "最後に動いたターンまで checkpoint が覆っているセッションだけが過ぎると回収され、次の入力はその checkpoint から新しい作業領域に復元します。0 なら次の整理ですぐに回収します。",
  "limits.detached.label": "ワーカーが離れた後に残す時間 (秒)",
  "limits.detached.unit": "秒",
  "limits.detached.value": "{value} 秒",
  "limits.detached.refused":
    "停止・一時停止・待機中のセッションの作業領域を回収しません。終了したセッションの作業領域は回収し続けます。",
  "limits.detached.applies":
    "保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で回収します。",
  "limits.detached.invalid":
    "0 から {max} までの整数 (秒) を入力してください。",
  "limits.detached.saved":
    "待機中のセッションの作業領域を残す時間を保存しました。",
};
