import { DOCKER_ON_NOT_YET } from "@werft-ai/core";

export const inboxKo = {
  "inbox.desc":
    "에이전트에게서 받은 승인 요청, 질문, 세션 제안입니다. 답하면 여기서 사라집니다.",
  "inbox.tab.suggestion": "제안",
  "inbox.received": "{time} 받음",
  "inbox.proposal.routine": "루틴 {routine}",
  "inbox.proposal.skip": "넘기기",
  "inbox.proposal.why": "까닭 보기",
  "inbox.proposal.reason": "까닭",
  "inbox.proposal.seen": "본 곳",
  "inbox.proposal.expires": "만료",
  "inbox.proposal.runs": "이 루틴의 회차 기록",
  "inbox.proposal.loadFailed": "세션 제안을 불러오지 못했습니다.",
  "inbox.proposal.retry": "다시 시도",
  "inbox.proposal.more":
    "세션 제안은 {count}건까지 보입니다. 시작하거나 넘기면 나머지가 나옵니다.",
  "inbox.tabs": "요청 종류",
  "inbox.tab.all": "전체",
  "inbox.tab.approval": "승인",
  "inbox.tab.question": "질문",
  "inbox.tab.setup": "설정 할 일",
  "inbox.tab.stopped": "멈춘 일",
  "inbox.stopped.same_failure":
    "{what}에서 같은 실패가 세 번 이어져 멈췄습니다. 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.budget":
    "이번 달 에이전트 예산이 모자라 {what} 일을 멈췄습니다. 예산이 다시 열리면 이어서 합니다.",
  "inbox.stopped.session_limit":
    "세션 한도에 닿아 {what} 일을 멈췄습니다. 세션 한도가 오르면 이어서 합니다. 워크스페이스 어드민에게 세션 한도를 올려 달라고 해 주세요.",
  "inbox.stopped.expired":
    "끝나는 날이 지나 {what} 일을 이어서 하지 않습니다. 이어 가려면 세션에 글을 쓰세요.",
  "inbox.stopped.asker_gone":
    "이 에이전트에 일을 맡길 권한이 없어져 {what} 일을 이어서 하지 않습니다.",
  "inbox.stopped.needs_person":
    "{what}에서 기다리던 일이 끝났습니다. 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.refused_budget":
    "이번 달 에이전트 예산이 모자라 {what} 일을 이어 가지 못해 멈췄습니다. 월 예산을 올린 뒤 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.refused_session_limit":
    "세션 한도에 닿아 {what} 일을 이어 가지 못해 멈췄습니다. 세션 한도를 올린 뒤 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.refused_unknown_price":
    "모델의 단가를 알 수 없어 {what} 일을 이어 가지 못해 멈췄습니다. 워크스페이스 어드민에게 알려 주세요. 고친 뒤 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.refused_limits":
    "예산이나 한도에 닿아 {what} 일을 이어 가지 못해 멈췄습니다. 예산이나 한도를 올린 뒤 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.refused_mixed":
    "{what} 일을 이어 가지 못해 멈췄습니다. 예산이나 한도에 닿은 때도 있고, 다른 까닭으로 실패한 때도 있습니다. 예산이나 한도를 확인한 뒤 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.unknown":
    "{what} 일이 멈췄습니다. 까닭은 세션에서 확인하세요.",
  "inbox.stopped.not_opened":
    "{repository}에서 PR이 열리지 않아 그만 기다립니다. 이어 가려면 세션에 글을 쓰세요.",
  "inbox.stopped.expired_time":
    "{due}에 다시 보기로 했지만 하루가 지나도록 보지 못했습니다. 지금 보게 하려면 세션에 글을 쓰세요.",
  "inbox.stopped.needs_person_time":
    "다시 보기로 한 때가 됐습니다. 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.same_failure_time":
    "다시 보는 일이 세 번 이어서 같은 까닭으로 실패해 멈췄습니다. 세션에 글을 쓰면 이어서 합니다.",
  "inbox.stopped.time": "다시 보기로 한",
  "inbox.stopped.newPr": "새 PR",
  "inbox.stopped.since": "멈춘 지 {wait}",
  "inbox.stopped.open": "세션 열기",
  "inbox.ending.seen": "확인함",
  "inbox.ending.unseen": "닫힌 세션",
  "inbox.ending.unseenCut": "일이 끊긴 세션",
  "inbox.setup.title": "에이전트 ‘{agent}’의 Slack 설정이 필요합니다",
  "inbox.setup.inviteTitle":
    "에이전트 ‘{agent}’의 Slack 앱을 채널에 초대해 주세요",
  "inbox.setup.role": "내 역할 에이전트 관리자",
  "inbox.setup.open": "Slack 탭에서 설정하기",
  "inbox.setup.openTeam": "담당 팀 화면에서 설정하기",
  "inbox.setup.team": "담당 팀",
  "inbox.setup.about": "이 할 일의 내용",
  "inbox.setup.agent": "에이전트",
  "inbox.setup.role.label": "내 역할",
  "inbox.setup.role.value": "에이전트 관리자",
  "inbox.setup.state": "지금 상태",
  "inbox.setup.noWait": "기다린 시간 없음",
  "inbox.docker.title":
    "에이전트 ‘{agent}’의 저장소가 Docker를 요청했습니다: {repository}",
  "inbox.docker.detail": `{repository} 저장소의 .werft/config.yaml이 Docker를 요청했습니다. ${DOCKER_ON_NOT_YET.ko} 막으려면 에이전트 설정에서 Docker를 막아 주세요. 모든 저장소에 적용됩니다. ‘저장소 설정을 따름’을 고르면, Docker를 제공하는 설치에서 저장소 파일이 Docker를 켠 세션은 전용 VM에서 뜨고, 그 세션의 도구는 세션 자격을 읽을 수 있습니다. 진짜 키와 비밀의 진짜 값은 세션 밖에 있습니다.`,
  "inbox.docker.open": "설정 열기",
  "inbox.list": "답할 요청",
  "inbox.col.request": "요청",
  "inbox.col.agent": "에이전트",
  "inbox.col.waited": "기다린 시간",
  "inbox.nothing": "받은 것이 없습니다.",
  "inbox.more": "오래 기다린 {count}건만 보입니다. 답하면 나머지가 나옵니다.",
  "inbox.wait.hoursMinutes": "{hours}시간 {minutes}분",
  "inbox.wait.hours": "{hours}시간",
  "inbox.wait.minutes": "{minutes}분",
  "inbox.wait.now": "1분 미만",
  "inbox.waitedSuffix": "{wait} 기다림",
  "inbox.answerUntil": "{time}까지 답할 수 있습니다",
  "inbox.panel": "상세",
  "inbox.panelClose": "닫기",
  "inbox.allow": "허용",
  "inbox.deny": "거절",
  "inbox.showInput": "입력 보기",
  "inbox.answered": "답했습니다.",
  "inbox.context": "대화 맥락",
  "inbox.viewInSession": "세션에서 보기",
  "inbox.speakerAgent": "에이전트",
  "inbox.speakerYou": "나",
} as const;

export const inboxEn: Record<keyof typeof inboxKo, string> = {
  "inbox.desc":
    "Approval requests, questions and session proposals you received from agents. Answered items leave this list.",
  "inbox.tab.suggestion": "Suggestions",
  "inbox.received": "Received {time}",
  "inbox.proposal.routine": "Routine {routine}",
  "inbox.proposal.skip": "Skip",
  "inbox.proposal.why": "Show why",
  "inbox.proposal.reason": "Why",
  "inbox.proposal.seen": "Looked at",
  "inbox.proposal.expires": "Expires",
  "inbox.proposal.runs": "Run history of this routine",
  "inbox.proposal.loadFailed": "Session proposals could not be loaded.",
  "inbox.proposal.retry": "Try again",
  "inbox.proposal.more":
    "Only {count} session proposals are shown. Start or skip them to see the rest.",
  "inbox.tabs": "Request kind",
  "inbox.tab.all": "All",
  "inbox.tab.approval": "Approvals",
  "inbox.tab.question": "Questions",
  "inbox.tab.setup": "Setup to do",
  "inbox.tab.stopped": "Stopped work",
  "inbox.stopped.same_failure":
    "Work on {what} stopped after the same failure three times in a row. Write in the session and it carries on.",
  "inbox.stopped.budget":
    "Work on {what} stopped because the agent's budget for this month ran short. It carries on once the budget opens again.",
  "inbox.stopped.session_limit":
    "Work on {what} stopped because the session reached its limit. It carries on once the limit is raised. Ask a workspace admin to raise the session limit.",
  "inbox.stopped.expired":
    "The end date passed, so work on {what} won't carry on. Write in the session if you still need it.",
  "inbox.stopped.asker_gone":
    "You can no longer give this agent work, so work on {what} won't carry on.",
  "inbox.stopped.needs_person":
    "What the agent waited for on {what} happened. Write in the session and it carries on.",
  "inbox.stopped.refused_budget":
    "The agent's budget for this month ran short, so work on {what} could not carry on and stopped. Once the monthly budget is raised, write in the session and it carries on.",
  "inbox.stopped.refused_session_limit":
    "The session's limit was reached, so work on {what} could not carry on and stopped. Once the session's limit is raised, write in the session and it carries on.",
  "inbox.stopped.refused_unknown_price":
    "The model's price is not known, so work on {what} could not carry on and stopped. Let a workspace admin know. Once that is fixed, write in the session and it carries on.",
  "inbox.stopped.refused_limits":
    "A budget or limit was reached, so work on {what} could not carry on and stopped. Once the budget or limit is raised, write in the session and it carries on.",
  "inbox.stopped.refused_mixed":
    "Work on {what} could not carry on and stopped. At times a budget or limit was reached, and at times it failed for another reason. Check the budget or limit, then write in the session and it carries on.",
  "inbox.stopped.unknown":
    "Work on {what} stopped. Open the session to see why.",
  "inbox.stopped.not_opened":
    "The pull request in {repository} was not opened, so the agent stopped waiting. Write in the session if you still need it.",
  "inbox.stopped.expired_time":
    "The agent was to look again on {due}, but could not for a day after. Write in the session to have it look now.",
  "inbox.stopped.needs_person_time":
    "It is time to look again. Write in the session and it carries on.",
  "inbox.stopped.same_failure_time":
    "Looking again failed the same way three times in a row, so it stopped. Write in the session and it carries on.",
  "inbox.stopped.time": "the one-time follow-up",
  "inbox.stopped.newPr": "new PR",
  "inbox.stopped.since": "stopped {wait} ago",
  "inbox.stopped.open": "Open session",
  "inbox.ending.seen": "Got it",
  "inbox.ending.unseen": "Closed session",
  "inbox.ending.unseenCut": "Session cut off",
  "inbox.setup.title": "Agent '{agent}' needs Slack setup",
  "inbox.setup.inviteTitle": "Invite agent '{agent}' Slack app to its channel",
  "inbox.setup.role": "My role: agent admin",
  "inbox.setup.open": "Set up in the Slack tab",
  "inbox.setup.openTeam": "Set up on the managing team page",
  "inbox.setup.team": "Managing team",
  "inbox.setup.about": "About this to-do",
  "inbox.setup.agent": "Agent",
  "inbox.setup.role.label": "My role",
  "inbox.setup.role.value": "Agent admin",
  "inbox.setup.state": "Status now",
  "inbox.setup.noWait": "No wait time",
  "inbox.docker.title":
    "A repository of agent '{agent}' asks for Docker: {repository}",
  "inbox.docker.detail": `.werft/config.yaml in {repository} asks for Docker. ${DOCKER_ON_NOT_YET.en} To refuse it, block Docker in the agent's settings. The block applies to every repository. With "Follow repository settings", on an installation that provides Docker, a session whose repository file turns Docker on starts in a dedicated VM, and its tools can read its session credentials. Real keys and the real values of secrets stay outside the session.`,
  "inbox.docker.open": "Open settings",
  "inbox.list": "Requests to answer",
  "inbox.col.request": "Request",
  "inbox.col.agent": "Agent",
  "inbox.col.waited": "Waited",
  "inbox.nothing": "Nothing received.",
  "inbox.more":
    "Only the {count} longest-waiting are shown. Answer them to see the rest.",
  "inbox.wait.hoursMinutes": "{hours}h {minutes}m",
  "inbox.wait.hours": "{hours}h",
  "inbox.wait.minutes": "{minutes}m",
  "inbox.wait.now": "Under 1m",
  "inbox.waitedSuffix": "waiting {wait}",
  "inbox.answerUntil": "{time} is the deadline to answer",
  "inbox.panel": "Details",
  "inbox.panelClose": "Close",
  "inbox.allow": "Allow",
  "inbox.deny": "Deny",
  "inbox.showInput": "Show input",
  "inbox.answered": "Answered.",
  "inbox.context": "Context",
  "inbox.viewInSession": "Open in session",
  "inbox.speakerAgent": "Agent",
  "inbox.speakerYou": "You",
};

export const inboxJa: Record<keyof typeof inboxKo, string> = {
  "inbox.desc":
    "エージェントから届いた承認依頼・質問・セッションの提案です。回答するとここから消えます。",
  "inbox.tab.suggestion": "提案",
  "inbox.received": "{time} 受信",
  "inbox.proposal.routine": "ルーティン {routine}",
  "inbox.proposal.skip": "スキップ",
  "inbox.proposal.why": "理由を表示",
  "inbox.proposal.reason": "理由",
  "inbox.proposal.seen": "見た場所",
  "inbox.proposal.expires": "期限",
  "inbox.proposal.runs": "このルーティンの実行記録",
  "inbox.proposal.loadFailed": "セッションの提案を読み込めませんでした。",
  "inbox.proposal.retry": "再試行",
  "inbox.proposal.more":
    "セッションの提案は{count}件まで表示しています。開始するかスキップすると残りが表示されます。",
  "inbox.tabs": "依頼の種類",
  "inbox.tab.all": "すべて",
  "inbox.tab.approval": "承認",
  "inbox.tab.question": "質問",
  "inbox.tab.setup": "設定のやること",
  "inbox.tab.stopped": "止まった作業",
  "inbox.stopped.same_failure":
    "{what} で同じ失敗が3回続いたため、対応を止めました。セッションに書き込むと続けます。",
  "inbox.stopped.budget":
    "今月のエージェント予算が足りないため、{what} の対応を止めました。予算が使えるようになれば続けます。",
  "inbox.stopped.session_limit":
    "セッションの上限に達したため、{what} の対応を止めました。セッションの上限が上がれば続けます。ワークスペースの管理者にセッションの上限を上げてもらってください。",
  "inbox.stopped.expired":
    "期限を過ぎたため、{what} の対応を続けません。続ける場合はセッションに書き込んでください。",
  "inbox.stopped.asker_gone":
    "このエージェントに仕事を頼む権限がなくなったため、{what} の対応を続けません。",
  "inbox.stopped.needs_person":
    "{what} で待っていたことが終わりました。セッションに書き込むと続けます。",
  "inbox.stopped.refused_budget":
    "今月のエージェント予算が足りず、{what} の対応を続けられなかったため止めました。月間予算を上げたあと、セッションに書き込むと続けます。",
  "inbox.stopped.refused_session_limit":
    "セッションの上限に達し、{what} の対応を続けられなかったため止めました。セッションの上限を上げたあと、セッションに書き込むと続けます。",
  "inbox.stopped.refused_unknown_price":
    "モデルの単価がわからず、{what} の対応を続けられなかったため止めました。ワークスペースの管理者に知らせてください。直したあと、セッションに書き込むと続けます。",
  "inbox.stopped.refused_limits":
    "予算または上限に達し、{what} の対応を続けられなかったため止めました。予算または上限を上げたあと、セッションに書き込むと続けます。",
  "inbox.stopped.refused_mixed":
    "{what} の対応を続けられなかったため止めました。予算または上限に達した回と、別の理由で失敗した回があります。予算または上限を確認したあと、セッションに書き込むと続けます。",
  "inbox.stopped.unknown":
    "{what} の対応が止まりました。理由はセッションで確認してください。",
  "inbox.stopped.not_opened":
    "{repository} でPRが作成されなかったため、待つのをやめます。続ける場合はセッションに書き込んでください。",
  "inbox.stopped.expired_time":
    "{due}に見直す予定でしたが、1日たっても確認できませんでした。今確認させるには、セッションに書き込んでください。",
  "inbox.stopped.needs_person_time":
    "見直しの時刻になりました。セッションに書き込むと続けます。",
  "inbox.stopped.same_failure_time":
    "見直しが同じ理由で3回続けて失敗したため、止めました。セッションに書き込むと続けます。",
  "inbox.stopped.time": "一度だけの見直し",
  "inbox.stopped.newPr": "新しいPR",
  "inbox.stopped.since": "停止から{wait}",
  "inbox.stopped.open": "セッションを開く",
  "inbox.ending.seen": "確認しました",
  "inbox.ending.unseen": "閉じられたセッション",
  "inbox.ending.unseenCut": "作業が途中で止まったセッション",
  "inbox.setup.title": "エージェント「{agent}」のSlack設定が必要です",
  "inbox.setup.inviteTitle":
    "エージェント「{agent}」のSlackアプリをチャンネルに招待してください",
  "inbox.setup.role": "自分の役割 エージェント管理者",
  "inbox.setup.open": "Slackタブで設定する",
  "inbox.setup.openTeam": "担当チームの画面で設定する",
  "inbox.setup.team": "担当チーム",
  "inbox.setup.about": "このやることの内容",
  "inbox.setup.agent": "エージェント",
  "inbox.setup.role.label": "自分の役割",
  "inbox.setup.role.value": "エージェント管理者",
  "inbox.setup.state": "現在の状態",
  "inbox.setup.noWait": "待ち時間なし",
  "inbox.docker.title":
    "エージェント「{agent}」のリポジトリが Docker を求めています: {repository}",
  "inbox.docker.detail": `{repository} の .werft/config.yaml が Docker を求めています。${DOCKER_ON_NOT_YET.ja}止めるにはエージェント設定で Docker を禁止してください。すべてのリポジトリに適用されます。「リポジトリの設定に従う」を選ぶと、Docker を提供する環境では、リポジトリのファイルが Docker を有効にしたセッションは専用 VM で起動し、そのセッションのツールはセッションの認証情報を読めます。本物のキーと秘密の本当の値はセッションの外にあります。`,
  "inbox.docker.open": "設定を開く",
  "inbox.list": "回答する依頼",
  "inbox.col.request": "リクエスト",
  "inbox.col.agent": "エージェント",
  "inbox.col.waited": "待ち時間",
  "inbox.nothing": "受信したものはありません。",
  "inbox.more":
    "待ち時間の長い{count}件だけを表示しています。回答すると残りが表示されます。",
  "inbox.wait.hoursMinutes": "{hours}時間{minutes}分",
  "inbox.wait.hours": "{hours}時間",
  "inbox.wait.minutes": "{minutes}分",
  "inbox.wait.now": "1分未満",
  "inbox.waitedSuffix": "{wait}待ち",
  "inbox.answerUntil": "{time}まで回答できます",
  "inbox.panel": "詳細",
  "inbox.panelClose": "閉じる",
  "inbox.allow": "許可",
  "inbox.deny": "拒否",
  "inbox.showInput": "入力を表示",
  "inbox.answered": "回答しました。",
  "inbox.context": "会話の流れ",
  "inbox.viewInSession": "セッションで開く",
  "inbox.speakerAgent": "エージェント",
  "inbox.speakerYou": "あなた",
};
