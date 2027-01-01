export const sessionRefusalsKo = {
  "session.control.sentRefused":
    "요청은 받았지만 멈춰 있던 턴은 이어지지 않았습니다. {reason}",
  "session.callerLimited.repository":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없습니다",
  "session.callerLimited.credential":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없습니다",
  "session.callerLimited.mcp_server":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없습니다",
  "session.callerLimited.tool":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없습니다",
  "session.command.refused": "요청이 거절되었습니다.",
  "session.refused.REQUEST_EXPIRED":
    "이미 답했거나 만료되었거나 닫힌 요청입니다.",
  "session.refused.note.answer_too_long":
    "이 글까지 더하면 에이전트에게 보낼 답이 너무 길어져 받지 않았습니다. 요청은 아직 열려 있습니다. 글을 줄여 다시 보내 주세요.",
  "session.refused.REQUEST_STALE":
    "세션이 그새 다음으로 넘어가 이 요청은 더 이상 유효하지 않습니다.",
  "session.refused.TURN_NOT_STARTED":
    "이 턴은 아직 시작 전이라 멈출 것이 없습니다.",
  "session.refused.REVISION_CONFLICT":
    "그새 세션 상태가 바뀌었습니다. 바뀐 상태를 보고 다시 시도하세요.",
  "session.refused.PAUSE_COMMITTING":
    "일시 정지를 확정하는 중이라 지금은 취소할 수 없습니다. 멈춘 뒤 다시 시작하세요.",
  "session.refused.CHECKPOINT_UNAVAILABLE":
    "이어갈 저장 지점이 없거나 저장이 멈춰 처리하지 못했습니다 — 세션 상세의 안내를 확인하세요.",
  "session.refused.SESSION_PAUSED": "일시 정지된 세션입니다.",
  "session.refused.SESSION_RESUMING": "다시 시작하는 중인 세션입니다.",
  "session.refused.SESSION_STOPPED": "종료된 세션입니다.",
  "session.refused.SESSION_CLOSED": "닫힌 세션입니다.",
  "session.refused.RECOVERY_REQUIRED":
    "복구 결정이 필요한 세션이라 지금은 할 수 없습니다.",
} as const;

export const sessionRefusalsEn: Record<keyof typeof sessionRefusalsKo, string> =
  {
    "session.control.sentRefused":
      "The request was taken, but the parked turn did not go on. {reason}",
    "session.callerLimited.repository":
      "A limit set on the people who use this agent doesn't allow starting with this repository",
    "session.callerLimited.credential":
      "A limit set on the people who use this agent doesn't allow this agent's credential settings",
    "session.callerLimited.mcp_server":
      "A limit set on the people who use this agent doesn't allow this session's MCP server",
    "session.callerLimited.tool":
      "A limit set on the people who use this agent doesn't allow a tool this session uses",
    "session.command.refused": "The request was refused.",
    "session.refused.REQUEST_EXPIRED":
      "This request was already answered, expired or closed.",
    "session.refused.note.answer_too_long":
      "With this text the answers to the agent would be too long, so it was not taken. The request is still open: shorten the text and send again.",
    "session.refused.REQUEST_STALE":
      "The session moved on, so this request no longer stands.",
    "session.refused.TURN_NOT_STARTED":
      "This turn has not started yet; there is nothing to stop.",
    "session.refused.REVISION_CONFLICT":
      "The session changed in the meantime. Check its state and try again.",
    "session.refused.PAUSE_COMMITTING":
      "The pause is being committed and cannot be cancelled now. Resume once it has stopped.",
    "session.refused.CHECKPOINT_UNAVAILABLE":
      "There's no checkpoint to continue from, or saving stalled — see the guidance on the session's page.",
    "session.refused.SESSION_PAUSED": "The session is paused.",
    "session.refused.SESSION_RESUMING": "The session is resuming.",
    "session.refused.SESSION_STOPPED": "The session is stopped.",
    "session.refused.SESSION_CLOSED": "The session is closed.",
    "session.refused.RECOVERY_REQUIRED":
      "The session needs a recovery decision first.",
  };

export const sessionRefusalsJa: Record<keyof typeof sessionRefusalsKo, string> =
  {
    "session.control.sentRefused":
      "リクエストは受け付けられましたが、止まっていたターンは続きませんでした。{reason}",
    "session.callerLimited.repository":
      "このエージェントを使う人に設定された制限のため、このリポジトリでは開始できません",
    "session.callerLimited.credential":
      "このエージェントを使う人に設定された制限のため、このエージェントの認証情報設定は使えません",
    "session.callerLimited.mcp_server":
      "このエージェントを使う人に設定された制限のため、このセッションのMCPサーバーは使えません",
    "session.callerLimited.tool":
      "このエージェントを使う人に設定された制限のため、このセッションが使うツールは使えません",
    "session.command.refused": "リクエストは拒否されました。",
    "session.refused.REQUEST_EXPIRED":
      "回答済み、期限切れ、またはクローズ済みのリクエストです。",
    "session.refused.note.answer_too_long":
      "この文を加えるとエージェントに送る回答が長くなりすぎるため、受け付けていません。リクエストはまだ開いています。文を短くしてもう一度送信してください。",
    "session.refused.REQUEST_STALE":
      "セッションが先に進んだため、このリクエストは無効になりました。",
    "session.refused.TURN_NOT_STARTED":
      "このターンはまだ開始していないため、停止するものがありません。",
    "session.refused.REVISION_CONFLICT":
      "その間にセッションの状態が変わりました。状態を確認してから、もう一度お試しください。",
    "session.refused.PAUSE_COMMITTING":
      "一時停止を確定しているため、現在は取り消せません。停止したあとで再開してください。",
    "session.refused.CHECKPOINT_UNAVAILABLE":
      "続けられる保存ポイントがないか、保存が止まって処理できませんでした — セッション詳細の案内を確認してください。",
    "session.refused.SESSION_PAUSED": "一時停止中のセッションです。",
    "session.refused.SESSION_RESUMING": "再開中のセッションです。",
    "session.refused.SESSION_STOPPED": "終了したセッションです。",
    "session.refused.SESSION_CLOSED": "クローズ済みのセッションです。",
    "session.refused.RECOVERY_REQUIRED":
      "復旧方法の決定が必要なセッションのため、現在は実行できません。",
  };
