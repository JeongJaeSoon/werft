/** A session's background work, and why it was stopped, in its events. */
export const backgroundStopsKo = {
  "session.event.backgroundTasksStopped":
    "쉬는 동안 배경 작업을 멈췄습니다: {commands}. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.seatHandover":
    "작업 자리가 모두 차서, 기다리는 다른 작업에 자리를 넘기려고 배경 작업을 멈췄습니다: {commands}. 대화와 파일은 그대로입니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.turnInterrupt":
    "요청이 멈추면서 배경 작업도 함께 멈췄습니다: {commands}. 대화와 파일은 그대로입니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.sessionPause":
    "세션을 일시 정지하면서 배경 작업도 멈췄습니다: {commands}. 대화와 파일은 그대로입니다. 다시 필요하면 다시 시작한 뒤 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.unexplained":
    "배경 작업을 멈췄습니다: {commands}. 대화와 파일은 그대로입니다.",
  "session.event.backgroundTasksStopped.workerChange":
    "다음 요청을 새 worker에서 처리하려고 배경 작업을 멈췄습니다: {commands}. 대화와 파일은 그대로입니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.workerGone":
    "배경 작업이 끝나기 전에 멈췄습니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.subagent": "하위 에이전트",
  "session.background.running": "배경 작업을 하고 있습니다.",
  "session.background.stopping": "배경 작업을 멈추는 중입니다.",
};

export const backgroundStopsEn: Record<keyof typeof backgroundStopsKo, string> =
  {
    "session.event.backgroundTasksStopped":
      "Background work was stopped while the session was idle: {commands}. Ask the agent to start it again if you still need it.",
    "session.event.backgroundTasksStopped.seatHandover":
      "Every work slot was in use, so background work was stopped to give this slot to other work that was waiting: {commands}. The conversation and files are kept. Ask the agent to start it again if you still need it.",
    "session.event.backgroundTasksStopped.turnInterrupt":
      "The request was stopped, and its background work with it: {commands}. The conversation and files are kept. Ask the agent to start it again if you still need it.",
    "session.event.backgroundTasksStopped.sessionPause":
      "The session was paused, and its background work was stopped: {commands}. The conversation and files are kept. If you still need it, resume the session and ask the agent to start it again.",
    "session.event.backgroundTasksStopped.unexplained":
      "Background work was stopped: {commands}. The conversation and files are kept.",
    "session.event.backgroundTasksStopped.workerChange":
      "Background work was stopped so a new worker can take the next request: {commands}. The conversation and files are kept. Ask the agent to start it again if you still need it.",
    "session.event.backgroundTasksStopped.workerGone":
      "The background work stopped before it finished. Ask the agent to start it again if you still need it.",
    "session.event.backgroundTasksStopped.subagent": "subagent",
    "session.background.running": "Work is running in the background.",
    "session.background.stopping": "Stopping the background work.",
  };

export const backgroundStopsJa: Record<keyof typeof backgroundStopsKo, string> =
  {
    "session.event.backgroundTasksStopped":
      "アイドル中にバックグラウンド作業を停止しました: {commands}。まだ必要な場合は、もう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.seatHandover":
      "作業枠がすべて使用中のため、待っている別の作業に枠を譲るためにバックグラウンド作業を停止しました: {commands}。会話とファイルはそのままです。まだ必要な場合は、もう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.turnInterrupt":
      "依頼の停止に合わせて、バックグラウンド作業も停止しました: {commands}。会話とファイルはそのままです。まだ必要な場合は、もう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.sessionPause":
      "セッションの一時停止に合わせて、バックグラウンド作業も停止しました: {commands}。会話とファイルはそのままです。まだ必要な場合は、再開してからもう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.unexplained":
      "バックグラウンド作業を停止しました: {commands}。会話とファイルはそのままです。",
    "session.event.backgroundTasksStopped.workerChange":
      "次の依頼を新しい worker で処理するために、バックグラウンド作業を停止しました: {commands}。会話とファイルはそのままです。まだ必要な場合は、もう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.workerGone":
      "バックグラウンド作業は終わる前に止まりました。まだ必要な場合は、もう一度起動するよう依頼してください。",
    "session.event.backgroundTasksStopped.subagent": "サブエージェント",
    "session.background.running": "バックグラウンドで作業が続いています。",
    "session.background.stopping": "バックグラウンド作業を停止しています。",
  };
