export const sessionPendingKo = {
  "session.pending": "답변 대기 요청",
  "session.pending.empty": "답을 기다리는 요청이 없습니다.",
  "session.pending.permission": "권한 요청: {tool}",
  "session.pending.question": "질문",
  "session.pending.expires": "{at}까지 답할 수 있습니다",
  "session.pending.waitedNow": "1분 미만 기다림",
  "session.pending.waitedMinutes": "{minutes}분째 기다림",
  "session.pending.waitedHours": "{hours}시간째 기다림",
  "session.pending.waitedHoursMinutes": "{hours}시간 {minutes}분째 기다림",
  "session.pending.expired": "만료되어 더 이상 답할 수 없습니다.",
  "session.pending.closed": "취소됨",
  "session.pending.closedEmergencyStop": "에이전트가 긴급 정지되어 취소됨",
  "session.pending.closedWorkspaceEmergencyStop":
    "워크스페이스가 긴급 정지되어 취소됨",
  "session.pending.closedAgentDeleted": "에이전트가 삭제되어 취소됨",
  "session.pending.closedTeamChanged": "에이전트의 담당 팀이 바뀌어 취소됨",
  "session.pending.parked":
    "답을 기다리며 일시 정지했습니다. 답이 없으면 {at}에 거절로 보고, 작업은 열려 있어 {continue}",
  "session.pending.parkExpired":
    "답이 없어 거절로 보고 작업을 이어서 진행합니다. 작업은 열려 있어 {continue}",
  "session.pending.parkedHeld":
    "답을 기다리며 일시 정지했습니다. {at}까지 답하면 이어 갑니다.",
  "session.pending.expiredHeld":
    "기한이 지나 일시 정지했습니다. 지금 답하면 이어 갑니다.",
  "session.pending.parkExpiredHeld":
    "답이 없어 요청이 만료되었습니다. 세션은 누군가 다시 시작할 때까지 멈춰 있습니다.",
  "session.pending.continueThread": "같은 스레드에서 이어 말하면 이어 갑니다.",
  "session.pending.continueSession": "세션에서 이어 말하면 이어 갑니다.",
  "session.answer.input": "입력 보기",
  "session.input.tool": "도구",
  "session.input.reason": "이유",
  "session.input.rest": "나머지 입력",
  "session.answer.allow": "허용",
  "session.answer.deny": "거절",
  "session.answer.allowFor": "허용: {tool} · {session}",
  "session.answer.denyFor": "거절: {tool} · {session}",
  "session.pending.approval": "승인",
  "session.pending.classifierBlocked": "자동 모드가 막은 도구 사용입니다",
  "session.pending.classifierUnavailable":
    "자동 모드가 판단하지 못한 도구 사용입니다",
  "session.pending.classifierInARow": "{count}번 이어서 막혔습니다.",
  "session.pending.classifierInAll": "모두 {count}번 막혔습니다.",
  "session.pending.classifierReason": "자동 모드가 든 이유: {reason}",
  "session.pending.classifierUnavailableReason":
    "자동 모드의 분류기를 쓸 수 없어 판정하지 못했습니다.",
  "session.pending.classifierOnce":
    "허용하면 에이전트가 같은 호출을 한 번 다시 실행할 수 있습니다.",
  "session.pending.toAgent":
    "내 계정으로 본 내용이 들어 있을 수 있습니다. 허용하면 이 세션에서는 이 에이전트에게 보낼 때 다시 묻지 않습니다.",
  "session.answer.notAnswerer":
    "이 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀의 팀 멤버, 워크스페이스 오너만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.",
  "session.answer.freeText": "직접 적기",
  "session.answer.direct": "직접 답하기",
  "session.answer.unanswered": "하나를 고르거나 답을 적어 주세요.",
  "session.answer.submit": "답 보내기",
  "session.answer.open": "답하기",
  "session.answer.sent": "답을 보냈습니다.",
  "session.answer.sentRefused":
    "답을 보냈지만 멈춰 있던 턴은 이어지지 않았습니다. {reason}",
} as const;

export const sessionPendingEn: Record<keyof typeof sessionPendingKo, string> = {
  "session.pending": "Requests waiting for an answer",
  "session.pending.empty": "Nothing is waiting for an answer.",
  "session.pending.permission": "Permission request: {tool}",
  "session.pending.question": "Question",
  "session.pending.expires": "Answer by {at}",
  "session.pending.waitedNow": "Waiting under a minute",
  "session.pending.waitedMinutes": "Waiting {minutes}m",
  "session.pending.waitedHours": "Waiting {hours}h",
  "session.pending.waitedHoursMinutes": "Waiting {hours}h {minutes}m",
  "session.pending.expired":
    "This request has expired and can no longer be answered.",
  "session.pending.closed": "Cancelled",
  "session.pending.closedEmergencyStop":
    "Cancelled because the agent was emergency-stopped",
  "session.pending.closedWorkspaceEmergencyStop":
    "Cancelled because the workspace was emergency-stopped",
  "session.pending.closedAgentDeleted":
    "Cancelled because the agent was deleted",
  "session.pending.closedTeamChanged":
    "Cancelled because the agent's responsible team changed",
  "session.pending.parked":
    "Paused while waiting for an answer. With no answer by {at}, it counts as declined; the task stays open, and {continue}",
  "session.pending.parkExpired":
    "Nobody answered, so it counts as declined and the task carries on. The task stays open, and {continue}",
  "session.pending.parkedHeld":
    "Paused while waiting for an answer. An answer by {at} carries it on.",
  "session.pending.expiredHeld":
    "Paused because the deadline passed. Answer now to carry it on.",
  "session.pending.parkExpiredHeld":
    "Nobody answered, so the request expired. The session stays paused until someone resumes it.",
  "session.pending.continueThread":
    "you can carry on by writing in the same thread.",
  "session.pending.continueSession":
    "you can carry on by writing in the session.",
  "session.answer.input": "Show input",
  "session.input.tool": "Tool",
  "session.input.reason": "Why",
  "session.input.rest": "Rest of the input",
  "session.answer.allow": "Allow",
  "session.answer.deny": "Deny",
  "session.answer.allowFor": "Allow: {tool} · {session}",
  "session.answer.denyFor": "Deny: {tool} · {session}",
  "session.pending.approval": "Approval",
  "session.pending.classifierBlocked": "Auto mode blocked this tool call",
  "session.pending.classifierUnavailable":
    "Auto mode could not judge this tool call",
  "session.pending.classifierInARow": "{count} calls were blocked in a row.",
  "session.pending.classifierInAll": "{count} calls were blocked in all.",
  "session.pending.classifierReason": "Auto mode's reason: {reason}",
  "session.pending.classifierUnavailableReason":
    "Auto mode's classifier was unavailable, so it gave no verdict.",
  "session.pending.classifierOnce":
    "If allowed, the agent may run the same call once more.",
  "session.pending.toAgent":
    "This may include what the agent read with your account. If you allow it, you won't be asked again about this agent in this session.",
  "session.answer.notAnswerer":
    "Only the person who asked for this, the agent's managers, the team members of its teams and the workspace's owners can answer. In a private channel only those in it answer; in a DM, only the person who asked.",
  "session.answer.freeText": "Write your own",
  "session.answer.direct": "Write an answer",
  "session.answer.unanswered": "Pick an option or write an answer.",
  "session.answer.submit": "Send answer",
  "session.answer.open": "Answer",
  "session.answer.sent": "Answer sent.",
  "session.answer.sentRefused":
    "Answer sent, but the parked turn did not go on. {reason}",
};

export const sessionPendingJa: Record<keyof typeof sessionPendingKo, string> = {
  "session.pending": "回答待ちのリクエスト",
  "session.pending.empty": "回答を待っているリクエストはありません。",
  "session.pending.permission": "権限リクエスト: {tool}",
  "session.pending.question": "質問",
  "session.pending.expires": "{at}まで回答できます",
  "session.pending.waitedNow": "1分未満待ち",
  "session.pending.waitedMinutes": "{minutes}分待ち",
  "session.pending.waitedHours": "{hours}時間待ち",
  "session.pending.waitedHoursMinutes": "{hours}時間{minutes}分待ち",
  "session.pending.expired": "期限切れのため、回答できません。",
  "session.pending.closed": "取り消し済み",
  "session.pending.closedEmergencyStop":
    "エージェントが緊急停止されたため取り消し",
  "session.pending.closedWorkspaceEmergencyStop":
    "ワークスペースが緊急停止されたため取り消し",
  "session.pending.closedAgentDeleted": "エージェントが削除されたため取り消し",
  "session.pending.closedTeamChanged":
    "エージェントの担当チームが変わったため取り消し",
  "session.pending.parked":
    "回答を待って一時停止しました。{at}までに回答がなければ拒否として扱い、作業は開いたままなので{continue}",
  "session.pending.parkExpired":
    "回答がなかったため拒否として扱い、作業を続けます。作業は開いたままなので{continue}",
  "session.pending.parkedHeld":
    "回答を待って一時停止しました。{at}までに回答があれば再開します。",
  "session.pending.expiredHeld":
    "期限が過ぎたため一時停止しました。今答えると再開します。",
  "session.pending.parkExpiredHeld":
    "回答がなかったため、リクエストは期限切れになりました。誰かが再開するまでセッションは停止したままです。",
  "session.pending.continueThread": "同じスレッドで続けて話すと再開します。",
  "session.pending.continueSession": "セッションで続けて話すと再開します。",
  "session.answer.input": "入力を表示",
  "session.input.tool": "ツール",
  "session.input.reason": "理由",
  "session.input.rest": "残りの入力",
  "session.answer.allow": "許可",
  "session.answer.deny": "拒否",
  "session.answer.allowFor": "許可: {tool} · {session}",
  "session.answer.denyFor": "拒否: {tool} · {session}",
  "session.pending.approval": "承認",
  "session.pending.classifierBlocked":
    "自動モードがブロックしたツールの使用です",
  "session.pending.classifierUnavailable":
    "自動モードが判断できなかったツールの使用です",
  "session.pending.classifierInARow": "{count}回続けてブロックされました。",
  "session.pending.classifierInAll": "合計{count}回ブロックされました。",
  "session.pending.classifierReason": "自動モードの理由: {reason}",
  "session.pending.classifierUnavailableReason":
    "自動モードの分類器が使えず、判定できませんでした。",
  "session.pending.classifierOnce":
    "許可すると、エージェントは同じ呼び出しをもう一度だけ実行できます。",
  "session.pending.toAgent":
    "自分のアカウントで見た内容が含まれている可能性があります。許可すると、このセッションではこのエージェントについて再び確認しません。",
  "session.answer.notAnswerer":
    "このリクエストを依頼した人、エージェント管理者、このエージェントを担当するチームのチームメンバー、ワークスペースオーナーのみ回答できます。プライベートチャンネルではそのチャンネルにいる人だけ、DM では依頼した人だけが回答します。",
  "session.answer.freeText": "自由に入力",
  "session.answer.direct": "自分で答える",
  "session.answer.unanswered": "選択肢を選ぶか、回答を入力してください。",
  "session.answer.submit": "回答を送信",
  "session.answer.open": "回答する",
  "session.answer.sent": "回答を送信しました。",
  "session.answer.sentRefused":
    "回答を送信しましたが、止まっていたターンは続きませんでした。{reason}",
};
