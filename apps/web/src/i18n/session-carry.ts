export const sessionCarryKo = {
  "session.viewOnly.send":
    "지금 볼 수 없는 기억 폴더를 읽은 세션이라 읽기만 할 수 있습니다.",
  "session.viewOnly.control":
    "지금 볼 수 없는 기억 폴더를 읽은 세션이라 이 세션을 바꿀 수 없습니다.",
  "session.viewOnly.shared":
    "보기만 할 수 있게 공유받은 세션이라 이 세션을 바꿀 수 없습니다.",
  "session.viewOnly.refused": "지금은 이 세션을 읽기만 할 수 있습니다.",
  "sessionCarry.readOnly": "공유받은 세션이라 읽기만 할 수 있습니다.",
  "sessionCarry.go": "새 세션에서 이어 하기",
  "sessionCarry.toTeam": "팀 세션에서 이어 하기",
  "sessionCarry.title": "새 세션",
  "sessionCarry.panel": "세션 정보",
  "sessionCarry.panelOpen": "옆 칸 열기",
  "sessionCarry.panelClose": "닫기",
  "sessionCarry.write": "이어서 요청할 내용",
  "sessionCarry.noteMe":
    "이어받은 것은 위의 대화뿐이고, 파일과 작업 폴더는 넘어오지 않았습니다. 이 세션에서는 내가 볼 수 있는 기억만 읽습니다.",
  "sessionCarry.noteTeam":
    "이어받은 것은 위의 대화뿐이고, 파일과 작업 폴더는 넘어오지 않았습니다. 첫 메시지를 보내면 {team}의 사람이 이 대화를 볼 수 있습니다. 내 기억과 내 계정의 연결은 쓰지 않습니다.",
  "sessionCarry.noteTeamUnnamed":
    "이어받은 것은 위의 대화뿐이고, 파일과 작업 폴더는 넘어오지 않았습니다. 첫 메시지를 보내면 담당 팀의 사람이 이 대화를 볼 수 있습니다. 내 기억과 내 계정의 연결은 쓰지 않습니다.",
  "sessionCarry.refused.noUse":
    "이 에이전트를 쓸 수 없어 새 세션을 열 수 없습니다.",
  "sessionCarry.refused.stopped":
    "지금은 {agent} 에이전트가 멈춰 있어 새 세션을 열 수 없습니다.",
  "sessionCarry.refused.sinceRestart":
    "새로 시작한 뒤에 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.",
  "sessionCarry.refused.nothingSaid":
    "아직 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.",
  "sessionCarry.refused.revoked":
    "운영자가 이 세션의 실행을 막아 새 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.sourceDeleted":
    "이 세션의 대화가 온 Slack 글이 삭제되어 새 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.requesterGone":
    "이 세션을 시작한 사람의 계정이 꺼져 있어 새 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.noTeam":
    "이 에이전트를 맡은 팀이 없거나 보관되어 팀 세션을 열 수 없습니다.",
  "sessionCarry.refused.notInTeam":
    "이 에이전트의 담당 팀에 속한 사람만 팀 세션을 열 수 있습니다.",
  "sessionCarry.refused.notPrivate":
    "이미 다른 사람도 보는 세션이라 여기서 그대로 이어 갈 수 있습니다.",
  "sessionCarry.refused.staysPrivate":
    "1:1 대화에서 시작한 본인만 보는 세션이라 팀 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.place":
    "비공개 채널의 세션과 미리보기 세션은 새 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.handed":
    "다른 에이전트가 맡긴 일이라 새 세션으로 이어 갈 수 없습니다.",
  "sessionCarry.refused.gone":
    "이 세션을 더는 볼 수 없어 새 세션으로 이어 갈 수 없습니다.",
} as const;

export const sessionCarryEn: Record<keyof typeof sessionCarryKo, string> = {
  "session.viewOnly.send":
    "This session read a memory folder you can't see now, so you can only read it.",
  "session.viewOnly.control":
    "This session read a memory folder you can't see now, so you can't change it.",
  "session.viewOnly.shared":
    "This session is shared with you as view only, so you can't change it.",
  "session.viewOnly.refused": "You can only read this session now.",
  "sessionCarry.readOnly": "You can only read this shared session.",
  "sessionCarry.go": "Continue in a new session",
  "sessionCarry.toTeam": "Continue in a team session",
  "sessionCarry.title": "New session",
  "sessionCarry.panel": "Session info",
  "sessionCarry.panelOpen": "Open side panel",
  "sessionCarry.panelClose": "Close",
  "sessionCarry.write": "Next request",
  "sessionCarry.noteMe":
    "Only the conversation above was carried over, not files or the working folder. This session reads only the memory you can see.",
  "sessionCarry.noteTeam":
    "Only the conversation above was carried over, not files or the working folder. Once you send the first message, people in {team} can see this conversation. It does not use your own memory or your own accounts.",
  "sessionCarry.noteTeamUnnamed":
    "Only the conversation above was carried over, not files or the working folder. Once you send the first message, people in the responsible team can see this conversation. It does not use your own memory or your own accounts.",
  "sessionCarry.refused.noUse":
    "You cannot use this agent, so you cannot open a new session.",
  "sessionCarry.refused.stopped":
    "{agent} is stopped, so you cannot open a new session now.",
  "sessionCarry.refused.sinceRestart":
    "Nothing has been said since this session was started over, so there is nothing to continue.",
  "sessionCarry.refused.nothingSaid":
    "Nothing has been said yet, so there is nothing to continue.",
  "sessionCarry.refused.revoked":
    "An operator revoked this session's execution, so it cannot continue in a new session.",
  "sessionCarry.refused.sourceDeleted":
    "The Slack message this conversation came from was deleted, so it cannot continue in a new session.",
  "sessionCarry.refused.requesterGone":
    "The account of the person who started this session is off, so it cannot continue in a new session.",
  "sessionCarry.refused.noTeam":
    "No team manages this agent, or the team is archived, so you cannot open a team session.",
  "sessionCarry.refused.notInTeam":
    "Only people in the team responsible for this agent can open a team session.",
  "sessionCarry.refused.notPrivate":
    "Others can already see this session, so it can go on right here.",
  "sessionCarry.refused.staysPrivate":
    "This session started from a one-to-one conversation and is only yours, so it cannot continue in a team session.",
  "sessionCarry.refused.place":
    "A private channel's session or a preview cannot continue in a new session.",
  "sessionCarry.refused.handed":
    "Another agent handed over this work, so it cannot continue in a new session.",
  "sessionCarry.refused.gone":
    "You can no longer see this session, so it cannot continue in a new one.",
};

export const sessionCarryJa: Record<keyof typeof sessionCarryKo, string> = {
  "session.viewOnly.send":
    "今は見られないメモリフォルダを読んだセッションのため、閲覧のみできます。",
  "session.viewOnly.control":
    "今は見られないメモリフォルダを読んだセッションのため、変更できません。",
  "session.viewOnly.shared":
    "閲覧のみで共有されたセッションのため、変更できません。",
  "session.viewOnly.refused": "今はこのセッションを読むことだけができます。",
  "sessionCarry.readOnly": "共有されたセッションなので、閲覧のみできます。",
  "sessionCarry.go": "新しいセッションで続ける",
  "sessionCarry.toTeam": "チームのセッションで続ける",
  "sessionCarry.title": "新しいセッション",
  "sessionCarry.panel": "セッション情報",
  "sessionCarry.panelOpen": "サイドパネルを開く",
  "sessionCarry.panelClose": "閉じる",
  "sessionCarry.write": "続けて依頼する内容",
  "sessionCarry.noteMe":
    "引き継いだのは上の会話だけで、ファイルや作業フォルダは含まれません。このセッションでは、自分が見られるメモリだけを読みます。",
  "sessionCarry.noteTeam":
    "引き継いだのは上の会話だけで、ファイルや作業フォルダは含まれません。最初のメッセージを送ると、{team}の人がこの会話を見られます。自分のメモリと自分のアカウントの接続は使いません。",
  "sessionCarry.noteTeamUnnamed":
    "引き継いだのは上の会話だけで、ファイルや作業フォルダは含まれません。最初のメッセージを送ると、担当チームの人がこの会話を見られます。自分のメモリと自分のアカウントの接続は使いません。",
  "sessionCarry.refused.noUse":
    "このエージェントを利用できないため、新しいセッションを開けません。",
  "sessionCarry.refused.stopped":
    "{agent} は停止中のため、今は新しいセッションを開けません。",
  "sessionCarry.refused.sinceRestart":
    "最初からやり直した後の会話がないため、新しいセッションに引き継ぐものがありません。",
  "sessionCarry.refused.nothingSaid":
    "まだ会話がないため、新しいセッションに引き継ぐものがありません。",
  "sessionCarry.refused.revoked":
    "運用者がこのセッションの実行を取り消したため、新しいセッションで続けられません。",
  "sessionCarry.refused.sourceDeleted":
    "この会話の元になった Slack のメッセージが削除されたため、新しいセッションで続けられません。",
  "sessionCarry.refused.requesterGone":
    "このセッションを開始した人のアカウントが無効のため、新しいセッションで続けられません。",
  "sessionCarry.refused.noTeam":
    "このエージェントの担当チームがないかアーカイブされているため、チームのセッションを開けません。",
  "sessionCarry.refused.notInTeam":
    "チームのセッションを開けるのは、このエージェントの担当チームに所属する人だけです。",
  "sessionCarry.refused.notPrivate":
    "すでにほかの人も見られるセッションなので、ここでそのまま続けられます。",
  "sessionCarry.refused.staysPrivate":
    "1対1の会話から始まった本人だけのセッションのため、チームのセッションでは続けられません。",
  "sessionCarry.refused.place":
    "非公開チャンネルのセッションとプレビューのセッションは、新しいセッションで続けられません。",
  "sessionCarry.refused.handed":
    "ほかのエージェントが任せた仕事のため、新しいセッションで続けられません。",
  "sessionCarry.refused.gone":
    "このセッションを見られなくなったため、新しいセッションで続けられません。",
};
