/**
 * The line where a session was started over, and what that ended with the way
 * to wait for it again.
 */
export const sessionRestartsKo = {
  "session.restart.here": "여기서 새로 시작함",
  "session.restart.apiKey": "API 키",
  "session.restart.forgot":
    "에이전트는 이 위의 대화를 잊었습니다. 저장한 파일과 PR은 그대로입니다.",
  "session.restart.closed": "아직 시작하지 않은 작업이라 닫았습니다.",
  "session.restart.stoppedTurn": "하던 일을 멈췄습니다.",
  "session.restart.requests": "기다리던 승인과 질문을 취소했습니다.",
  "session.restart.ended": "기다리던 일 {count}개도 끝냈습니다.",
  "session.restart.wait": "PR #{number} · {what}",
  "session.restart.wait.commit": "commit {commit} · {what}",
  "session.restart.wait.opening": "PR을 여는 중 · {what}",
  "session.restart.wait.unknown": "알 수 없음",
  "session.restart.on.pr_checks": "CI가 끝나면",
  "session.restart.on.pr_review": "리뷰가 달리면",
  "session.restart.on.pr_merged": "병합되면",
  "session.restart.on.slack_reply": "스레드에 답글이 오면",
  "session.restart.on.time": "한 번 다시 보기",
  "session.restart.followUp": "스레드 다시 확인",
  "session.restart.until": "{date}까지",
  "session.restart.again": "다시 걸기",
  "session.restart.againLabel": "{what}, 다시 걸기",
  "session.restart.block.rearmed": "다시 걸었습니다",
  "session.restart.block.past": "기한이 지나 다시 걸 수 없습니다",
  "session.restart.block.pastLook": "볼 때가 지나 다시 걸 수 없습니다",
  "session.restart.block.pull_request_closed":
    "이미 병합되거나 닫힌 PR이라 다시 걸 수 없습니다",
  "session.restart.block.taken": "같은 것을 이미 기다리고 있습니다",
  "session.restart.block.note_deleted":
    "이어서 할 일을 적은 메모가 지워져 다시 걸 수 없습니다",
  "session.restart.block.unknown": "다시 걸 수 없습니다",
} as const;

export const sessionRestartsEn: Record<keyof typeof sessionRestartsKo, string> =
  {
    "session.restart.here": "Started over here",
    "session.restart.apiKey": "API key",
    "session.restart.forgot":
      "The agent has forgotten the conversation above. Saved files and pull requests stay as they are.",
    "session.restart.closed": "The task had not started, so it was closed.",
    "session.restart.stoppedTurn": "It stopped the work in progress.",
    "session.restart.requests":
      "Pending approvals and questions were cancelled.",
    "session.restart.ended": "Waits ended: {count}.",
    "session.restart.wait": "PR #{number} · {what}",
    "session.restart.wait.commit": "commit {commit} · {what}",
    "session.restart.wait.opening": "Opening a PR · {what}",
    "session.restart.wait.unknown": "Unknown",
    "session.restart.on.pr_checks": "when CI finishes",
    "session.restart.on.pr_review": "when a review comes in",
    "session.restart.on.pr_merged": "when it merges",
    "session.restart.on.slack_reply": "When someone replies in the thread",
    "session.restart.on.time": "One-time follow-up",
    "session.restart.followUp": "Check the thread again",
    "session.restart.until": "until {date}",
    "session.restart.again": "Wait again",
    "session.restart.againLabel": "{what}, wait again",
    "session.restart.block.rearmed": "Waiting again",
    "session.restart.block.past": "Its end date has passed",
    "session.restart.block.pastLook": "The time to check has passed",
    "session.restart.block.pull_request_closed":
      "The pull request is already merged or closed",
    "session.restart.block.taken": "Already waiting for the same thing",
    "session.restart.block.note_deleted":
      "The note on what to do next was deleted",
    "session.restart.block.unknown": "It can't be set again",
  };

export const sessionRestartsJa: Record<keyof typeof sessionRestartsKo, string> =
  {
    "session.restart.here": "ここで最初からやり直しました",
    "session.restart.apiKey": "APIキー",
    "session.restart.forgot":
      "エージェントはこれより上の会話を忘れました。保存済みのファイルとPRはそのままです。",
    "session.restart.closed": "まだ始まっていない作業だったため終了しました。",
    "session.restart.stoppedTurn": "進行中の作業を止めました。",
    "session.restart.requests": "待っていた承認と質問を取り消しました。",
    "session.restart.ended": "待っていたこと {count}件も終了しました。",
    "session.restart.wait": "PR #{number} · {what}",
    "session.restart.wait.commit": "commit {commit} · {what}",
    "session.restart.wait.opening": "PRを作成中 · {what}",
    "session.restart.wait.unknown": "不明",
    "session.restart.on.pr_checks": "CIが終わったら",
    "session.restart.on.pr_review": "レビューが付いたら",
    "session.restart.on.pr_merged": "マージされたら",
    "session.restart.on.slack_reply": "スレッドに返信が来たら",
    "session.restart.on.time": "一度だけの見直し",
    "session.restart.followUp": "スレッドをもう一度確認",
    "session.restart.until": "{date}まで",
    "session.restart.again": "もう一度待つ",
    "session.restart.againLabel": "{what}、もう一度待つ",
    "session.restart.block.rearmed": "もう一度待っています",
    "session.restart.block.past": "期限が過ぎたため、もう一度待てません",
    "session.restart.block.pastLook":
      "確認する時刻が過ぎたため、もう一度待てません",
    "session.restart.block.pull_request_closed":
      "すでにマージまたはクローズされたPRのため、もう一度待てません",
    "session.restart.block.taken": "同じことをすでに待っています",
    "session.restart.block.note_deleted":
      "続けてすることのメモが削除されたため、もう一度待てません",
    "session.restart.block.unknown": "もう一度待てません",
  };
