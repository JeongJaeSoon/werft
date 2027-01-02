import {
  githubFailuresEn,
  githubFailuresJa,
  githubFailuresKo,
} from "@werft-ai/react";

export const outputsKo = {
  ...githubFailuresKo,
  "session.outputs.changedFiles": "바뀐 파일",
  "session.outputs.binary": "바이너리",
  "session.outputs.untracked": "새 파일 · 줄 수 안 셈",
  "session.outputs.changedFilesPartial":
    "바뀐 파일이 많아 일부만 보입니다. 저장 지점마다 바뀐 파일은 활동 탭에서 봅니다.",
  "session.outputs.download": "{name} 내려받기",
  "session.outputs.tooLarge": "너무 커서 보관하지 않음",
  "session.outputs.expired": "{size} · 보존 기간이 지남",
  "session.outputs.lines": "{count}줄",
  "session.outputs.lines.one": "1줄",
  "session.outputs.empty": "아직 결과물이 없습니다.",
  "session.outputs.withheld.session_request":
    "세션을 시작한 글이 Slack에서 삭제됨",
  "session.outputs.withheld.session_request.files":
    "이 세션의 파일과 첨부 파일은 이름을 표시하지 않고, 아무도 내려받을 수 없습니다. 만든 파일과 웹에서 건넨 파일은 서버에 남아 있습니다.",
  "session.outputs.withheld.later_request": "요청한 글이 Slack에서 삭제됨",
  "session.outputs.withheld.later_request.files":
    "삭제된 요청과 관련됐을 수 있는 파일은 이름을 표시하지 않고, 아무도 내려받을 수 없습니다. 만든 파일과 웹에서 건넨 파일은 서버에 남아 있습니다.",
  "session.outputs.withheld.copied_request":
    "복제하기 전 세션에서 요청한 글이 Slack에서 삭제됨",
  "session.outputs.withheld.copied_request.files":
    "그 요청과 관련됐을 수 있는 파일은 이 세션에서도 이름을 표시하지 않고, 아무도 내려받을 수 없습니다. 만든 파일은 서버에 남아 있습니다.",
  "session.outputs.withheld.source_emptied":
    "원래 세션이 비워져 가져온 파일을 열 수 없음",
  "session.outputs.withheld.source_emptied.files":
    "어디에서 왔는지 확인할 수 없는 파일은 이름을 표시하지 않고, 아무도 내려받을 수 없습니다. 파일은 서버에 남아 있습니다.",
  "session.outputs.withheld.earlier_thread":
    "이어받은 이전 대화가 숨겨지거나 삭제됨",
  "session.outputs.withheld.earlier_thread.files":
    "이전 대화에서 받은 파일과, 내용이 그대로인 파일은 이름을 표시하지 않고 내려받을 수 없습니다.",
  "session.outputs.withheld.name": "이름을 표시하지 않는 파일",
  "session.achievements.title": "성과",
  "session.achievements.description":
    "워크스페이스 성과 규칙으로 판정한 것입니다. PR·리뷰가 근거인 성과는 바로 집계되고, 결과 파일이나 대화가 근거인 성과는 확인해야 집계됩니다.",
  "session.achievements.state.auto": "집계됨",
  "session.achievements.state.confirmed": "확인됨",
  "session.achievements.state.needs_review": "확인 대기",
  "session.achievements.state.rejected": "거절됨",
  "session.achievements.probability": "정의에 맞을 확률 {probability}",
  "session.achievements.probabilityThreshold":
    "정의에 맞을 확률 {probability} (문턱 {threshold})",
  "session.achievements.evidence": "근거",
  "session.achievements.fileNeedsReview": "(에이전트가 쓴 파일이라 확인 필요)",
  "session.achievements.rule": "규칙 v{version}",
  "session.achievements.judge.luna": "Luna 판정",
  "session.achievements.judge.always": "바로 인정",
  "session.achievements.reject": "거절",
  "session.achievements.rejectNamed": "{name} 성과 거절",
  "session.achievements.confirm": "확인",
  "session.achievements.confirmNamed": "{name} 성과 확인",
  "session.achievements.lastJudged": "마지막 판정",
  "session.achievements.status.queued": "판정 대기",
  "session.achievements.status.running": "판정 중",
  "session.achievements.status.deferred": "하루 판정 예산을 넘어 다음 날 판정",
  "session.achievements.status.failed": "판정 실패",
  "session.achievements.status.skipped": "판정 건너뜀",
  "session.achievements.trigger.evidence": "근거 바뀜",
  "session.achievements.trigger.pr_merged": "근거 바뀜(PR 병합)",
  "session.achievements.rejudgedAfterMerge": "병합 뒤 다시 판정",
  "session.achievements.trigger.turns": "턴 주기",
  "session.achievements.trigger.idle": "세션 멈춤",
  "session.achievements.trigger.manual": "다시 판정 요청",
  "session.achievements.count": "판정 {count}회",
  "session.achievements.cost": "판정 비용 {cost} (세션 비용과 별도)",
  "session.achievements.rejudge": "다시 판정",
  "session.achievements.error.judge_unavailable": "판정기 없음",
  "session.achievements.error.outputs_unavailable":
    "결과 파일 목록을 읽지 못함",
  "session.achievements.error.session_limit": "세션 판정 횟수 상한에 닿음",
  "session.achievements.error.judge_refused": "판정기가 답을 거부함",
  "session.achievements.error.judge_timeout": "판정기가 10초 안에 답하지 않음",
  "session.achievements.error.judge_http_error": "판정기 요청이 실패함",
  "session.achievements.error.judge_bad_response":
    "판정기 답의 모양이 맞지 않음",
  "session.outcomes.kind.review": "리뷰",
  "session.outcomes.event.APPROVE": "승인",
  "session.outcomes.event.REQUEST_CHANGES": "변경 요청",
  "session.outcomes.event.COMMENT": "코멘트",
  "session.outcomes.otherSessionPullRequest": "다른 세션이 연 PR",
  "session.outcomes.state.open": "열림",
  "session.outcomes.state.merged": "병합됨",
  "session.outcomes.state.closed": "닫힘",
  "session.changes.title": "변경 사항",
  "session.changes.menu": "{name} 메뉴",
  "session.changes.openOnGitHub": "GitHub에서 열기",
  "session.outputs.count": "결과 파일 {count}개",
  "session.outputs.stale":
    "아래는 앞서 받은 목록입니다. 지금과 다를 수 있습니다.",
  "session.outputs.noRecord":
    "이 세션은 마지막 저장 지점의 기록이 남아 있지 않아 결과 파일을 보일 수 없습니다.",
  "session.outcomes.checkError.not_found":
    "마지막 확인에서 GitHub가 이 PR을 찾지 못했습니다. 상태는 그 전에 확인한 값입니다.",
  "session.outcomes.checkError.forge_failed":
    "마지막 확인에서 GitHub 요청이 실패했습니다. 상태는 그 전에 확인한 값입니다.",
  "session.outcomes.checkError.github_refused":
    "마지막 확인이 GitHub 설정에서 거절됐습니다. 상태는 그 전에 확인한 값입니다.",
  "session.refusals.title": "최근 거절된 GitHub 작업",
  "session.refusals.by.policy": "Werft 설정에서 거절",
  "session.refusals.by.platform": "Werft에서 거절",
  "session.refusals.by.github": "GitHub에서 거절",
  "session.github.title": "GitHub 작업",
  "session.github.state.sent": "보냈고 결과는 아직 모름",
  "session.github.state.pushed": "push됨",
  "session.github.state.deleted": "삭제됨",
  "session.github.state.refused": "push 안 됨",
  "session.github.reason.serverUpdated":
    "업데이트하면서 이 요청은 올라가지 않았습니다. 이어서 말하면 다시 올립니다.",
  "session.github.reason.pullRequestNotOpened":
    "push는 됐지만 업데이트하면서 PR은 열리지 않았습니다. 이어서 말하면 PR을 엽니다.",
  "session.github.reason.pullRequestUnknown":
    "push는 됐지만 PR이 열렸는지는 확인하지 못했습니다. GitHub에서 확인해 주세요.",
  "session.github.reason.notOnGithub":
    "보내는 중에 연결이 끊겨 push되지 않았습니다. 이어서 말하면 다시 push합니다.",
  "session.github.reason.saidByPerson":
    "사람이 GitHub에서 확인하고 고른 결과입니다.",
  "session.github.later.pushed":
    "push 안 됨으로 적은 뒤에 GitHub가 push됐다고 답했습니다.",
  "session.github.later.openable": "이 커밋으로 PR을 열 수 있습니다.",
  "session.github.later.refused":
    "push됨으로 적은 뒤에 GitHub가 받지 않았다고 답했습니다. 이어서 말하면 다시 push합니다.",
  "session.github.unconfirmed": "push됐는지 확인하지 못했습니다.",
  "session.github.unconfirmed.choose":
    "push됐는지 확인하지 못했습니다. GitHub에서 브랜치를 보고 골라 주세요.",
  "session.github.unconfirmed.pushed": "push됨",
  "session.github.unconfirmed.refused": "push 안 됨",
  "session.github.showEarlier": "같은 이름의 이전 push {count}건 보기",
  "session.github.hideEarlier": "이전 push 접기",
  "session.attribution.coAuthor": "commit 공동 작성자: {login}",
  "session.attribution.appOnly":
    "마지막 요청에 사람이 없어 commit은 App 이름으로만 남습니다.",
};

export const outputsJa: Record<keyof typeof outputsKo, string> = {
  ...githubFailuresJa,
  "session.outputs.changedFiles": "変更したファイル",
  "session.outputs.binary": "バイナリ",
  "session.outputs.untracked": "新規ファイル · 行数は数えない",
  "session.outputs.changedFilesPartial":
    "変更したファイルが多いため一部だけ表示しています。チェックポイントごとの変更はアクティビティタブで見られます。",
  "session.outputs.download": "{name} をダウンロード",
  "session.outputs.tooLarge": "大きすぎるため保存されていません",
  "session.outputs.expired": "{size} · 保存期間が過ぎています",
  "session.outputs.lines": "{count}行",
  "session.outputs.lines.one": "1行",
  "session.outputs.empty": "まだ成果物はありません。",
  "session.outputs.withheld.session_request":
    "このセッションを開始したメッセージが Slack で削除済み",
  "session.outputs.withheld.session_request.files":
    "このセッションのファイルと添付ファイルは名前を表示せず、誰もダウンロードできません。作成したファイルと Web で渡したファイルはサーバーに残っています。",
  "session.outputs.withheld.later_request":
    "依頼のメッセージが Slack で削除済み",
  "session.outputs.withheld.later_request.files":
    "削除された依頼に関連する可能性があるファイルは名前を表示せず、誰もダウンロードできません。作成したファイルと Web で渡したファイルはサーバーに残っています。",
  "session.outputs.withheld.copied_request":
    "複製元のセッションの依頼メッセージが Slack で削除済み",
  "session.outputs.withheld.copied_request.files":
    "その依頼に関連する可能性があるファイルは、このセッションでも名前を表示せず、誰もダウンロードできません。作成したファイルはサーバーに残っています。",
  "session.outputs.withheld.source_emptied":
    "元のセッションが空になり、引き継いだファイルを開けません",
  "session.outputs.withheld.source_emptied.files":
    "どこから来たのか確認できないファイルは名前を表示せず、誰もダウンロードできません。ファイルはサーバーに残っています。",
  "session.outputs.withheld.earlier_thread":
    "引き継いだ以前の会話が非表示または削除済み",
  "session.outputs.withheld.earlier_thread.files":
    "以前の会話から受け取ったファイルと、内容がそのままのファイルは、名前を表示せず、ダウンロードできません。",
  "session.outputs.withheld.name": "名前を表示しないファイル",
  "session.achievements.title": "成果",
  "session.achievements.description":
    "ワークスペースの成果ルールで判定したものです。PR・レビューが根拠の成果はすぐに集計され、結果ファイルや会話が根拠の成果は確認すると集計されます。",
  "session.achievements.state.auto": "集計済み",
  "session.achievements.state.confirmed": "確認済み",
  "session.achievements.state.needs_review": "確認待ち",
  "session.achievements.state.rejected": "却下",
  "session.achievements.probability": "定義に合う確率 {probability}",
  "session.achievements.probabilityThreshold":
    "定義に合う確率 {probability} (しきい値 {threshold})",
  "session.achievements.evidence": "根拠",
  "session.achievements.fileNeedsReview":
    "(エージェントが書いたファイルのため要確認)",
  "session.achievements.rule": "ルール v{version}",
  "session.achievements.judge.luna": "Luna 判定",
  "session.achievements.judge.always": "そのまま認定",
  "session.achievements.reject": "却下",
  "session.achievements.rejectNamed": "{name} の成果を却下",
  "session.achievements.confirm": "確認",
  "session.achievements.confirmNamed": "{name} の成果を確認",
  "session.achievements.lastJudged": "最後の判定",
  "session.achievements.status.queued": "判定待ち",
  "session.achievements.status.running": "判定中",
  "session.achievements.status.deferred":
    "1 日の判定予算を超えたため翌日に判定",
  "session.achievements.status.failed": "判定失敗",
  "session.achievements.status.skipped": "判定スキップ",
  "session.achievements.trigger.evidence": "根拠の変化",
  "session.achievements.trigger.pr_merged": "根拠の変化(PRマージ)",
  "session.achievements.rejudgedAfterMerge": "マージ後に再判定",
  "session.achievements.trigger.turns": "ターン周期",
  "session.achievements.trigger.idle": "セッション停止",
  "session.achievements.trigger.manual": "再判定の依頼",
  "session.achievements.count": "判定 {count} 回",
  "session.achievements.cost": "判定費用 {cost} (セッション費用とは別)",
  "session.achievements.rejudge": "再判定",
  "session.achievements.error.judge_unavailable": "判定器なし",
  "session.achievements.error.outputs_unavailable":
    "結果ファイルの一覧を読めませんでした",
  "session.achievements.error.session_limit":
    "セッションの判定回数の上限に達しました",
  "session.achievements.error.judge_refused": "判定器が回答を拒否しました",
  "session.achievements.error.judge_timeout":
    "判定器が 10 秒以内に応答しませんでした",
  "session.achievements.error.judge_http_error":
    "判定器へのリクエストが失敗しました",
  "session.achievements.error.judge_bad_response":
    "判定器の応答の形式が想定と違いました",
  "session.outcomes.kind.review": "レビュー",
  "session.outcomes.event.APPROVE": "承認",
  "session.outcomes.event.REQUEST_CHANGES": "変更依頼",
  "session.outcomes.event.COMMENT": "コメント",
  "session.outcomes.otherSessionPullRequest": "別のセッションが開いた PR",
  "session.outcomes.state.open": "オープン",
  "session.outcomes.state.merged": "マージ済み",
  "session.outcomes.state.closed": "クローズ",
  "session.changes.title": "変更",
  "session.changes.menu": "{name} のメニュー",
  "session.changes.openOnGitHub": "GitHub で開く",
  "session.outputs.count": "結果ファイル {count} 件",
  "session.outputs.stale":
    "以下は前回読み込んだ一覧です。今とは異なる場合があります。",
  "session.outputs.noRecord":
    "このセッションは最後のチェックポイントの記録が残っていないため、結果ファイルを表示できません。",
  "session.outcomes.checkError.not_found":
    "前回の確認で GitHub がこの PR を見つけられませんでした。状態はその前に確認した値です。",
  "session.outcomes.checkError.forge_failed":
    "前回の確認で GitHub へのリクエストが失敗しました。状態はその前に確認した値です。",
  "session.outcomes.checkError.github_refused":
    "前回の確認は GitHub の設定で拒否されました。状態はその前に確認した値です。",
  "session.refusals.title": "最近拒否された GitHub の作業",
  "session.refusals.by.policy": "Werft の設定で拒否",
  "session.refusals.by.platform": "Werft が拒否",
  "session.refusals.by.github": "GitHub が拒否",
  "session.github.title": "GitHub 作業",
  "session.github.state.sent": "送信済み、結果はまだ不明",
  "session.github.state.pushed": "push 済み",
  "session.github.state.deleted": "削除済み",
  "session.github.state.refused": "push できませんでした",
  "session.github.reason.serverUpdated":
    "アップデートにより、このリクエストは push されませんでした。続けて伝えると、もう一度 push します。",
  "session.github.reason.pullRequestNotOpened":
    "push は済みましたが、アップデートにより PR は作成されませんでした。続けて伝えると、PR を作成します。",
  "session.github.reason.pullRequestUnknown":
    "push は済みましたが、PR が作成されたかは確認できませんでした。GitHub で確認してください。",
  "session.github.reason.notOnGithub":
    "送信中に接続が切れ、push されませんでした。続けて伝えると、もう一度 push します。",
  "session.github.reason.saidByPerson":
    "人が GitHub で確認して選んだ結果です。",
  "session.github.later.pushed":
    "push されていないと記録した後に、GitHub から push 済みとの応答がありました。",
  "session.github.later.openable": "このコミットで PR を作成できます。",
  "session.github.later.refused":
    "push 済みと記録した後に、GitHub から受け付けなかったとの応答がありました。続けて伝えると、もう一度 push します。",
  "session.github.unconfirmed": "push されたか確認できませんでした。",
  "session.github.unconfirmed.choose":
    "push されたか確認できませんでした。GitHub でブランチを見て選んでください。",
  "session.github.unconfirmed.pushed": "push 済み",
  "session.github.unconfirmed.refused": "push されていない",
  "session.github.showEarlier": "同じ名前の以前の push を {count} 件表示",
  "session.github.hideEarlier": "以前の push を閉じる",
  "session.attribution.coAuthor": "コミットの共同作成者: {login}",
  "session.attribution.appOnly":
    "最後の依頼に人がいないため、コミットは App の名前だけで残ります。",
};

export const outputsEn: Record<keyof typeof outputsKo, string> = {
  ...githubFailuresEn,
  "session.outputs.changedFiles": "Changed files",
  "session.outputs.binary": "Binary",
  "session.outputs.untracked": "New file · lines not counted",
  "session.outputs.changedFilesPartial":
    "Too many files changed to list them all. Each checkpoint's changes are in the activity tab.",
  "session.outputs.download": "Download {name}",
  "session.outputs.tooLarge": "Too large to keep",
  "session.outputs.expired": "{size} · Past its retention period",
  "session.outputs.lines": "{count} lines",
  "session.outputs.lines.one": "1 line",
  "session.outputs.empty": "No outputs yet.",
  "session.outputs.withheld.session_request":
    "The message that started this session was deleted in Slack",
  "session.outputs.withheld.session_request.files":
    "This session's files and attachments are not named, and no one can download them. The files it made and those handed over on the web are still on the server.",
  "session.outputs.withheld.later_request": "A request was deleted in Slack",
  "session.outputs.withheld.later_request.files":
    "Files that may belong to the deleted request are not named, and no one can download them. The files made and those handed over on the web are still on the server.",
  "session.outputs.withheld.copied_request":
    "A request in the session this one was copied from was deleted in Slack",
  "session.outputs.withheld.copied_request.files":
    "Files that may belong to that request are not named here either, and no one can download them. The files made are still on the server.",
  "session.outputs.withheld.source_emptied":
    "The original session was emptied, so the files it brought cannot be opened",
  "session.outputs.withheld.source_emptied.files":
    "Files whose origin can no longer be confirmed are not named, and no one can download them. They are still on the server.",
  "session.outputs.withheld.earlier_thread":
    "An earlier conversation this goes on from is hidden or deleted",
  "session.outputs.withheld.earlier_thread.files":
    "Files from that conversation, and files still the same as one of them, show no name and cannot be downloaded.",
  "session.outputs.withheld.name": "File whose name is not shown",
  "session.achievements.title": "Achievements",
  "session.achievements.description":
    "Judged by the workspace's achievement rules. Achievements from pull requests and reviews count at once; those from result files or the conversation count once confirmed.",
  "session.achievements.state.auto": "Counted",
  "session.achievements.state.confirmed": "Confirmed",
  "session.achievements.state.needs_review": "Needs review",
  "session.achievements.state.rejected": "Rejected",
  "session.achievements.probability":
    "Probability it fits the definition {probability}",
  "session.achievements.probabilityThreshold":
    "Probability it fits the definition {probability} (threshold {threshold})",
  "session.achievements.evidence": "Evidence",
  "session.achievements.fileNeedsReview":
    "(a file the agent wrote, so it needs review)",
  "session.achievements.rule": "Rule v{version}",
  "session.achievements.judge.luna": "Judged by Luna",
  "session.achievements.judge.always": "Counted as it appears",
  "session.achievements.reject": "Reject",
  "session.achievements.rejectNamed": "Reject the {name} achievement",
  "session.achievements.confirm": "Confirm",
  "session.achievements.confirmNamed": "Confirm the {name} achievement",
  "session.achievements.lastJudged": "Last judged",
  "session.achievements.status.queued": "Waiting to be judged",
  "session.achievements.status.running": "Being judged",
  "session.achievements.status.deferred":
    "Over the day's judging budget; judged tomorrow",
  "session.achievements.status.failed": "Judgment failed",
  "session.achievements.status.skipped": "Judgment skipped",
  "session.achievements.trigger.evidence": "evidence changed",
  "session.achievements.trigger.pr_merged": "evidence changed (PR merged)",
  "session.achievements.rejudgedAfterMerge": "judged again after the merge",
  "session.achievements.trigger.turns": "turn interval",
  "session.achievements.trigger.idle": "session stopped",
  "session.achievements.trigger.manual": "rejudge requested",
  "session.achievements.count": "{count} judgments",
  "session.achievements.cost": "judging cost {cost} (apart from the session's)",
  "session.achievements.rejudge": "Judge again",
  "session.achievements.error.judge_unavailable": "no judge",
  "session.achievements.error.outputs_unavailable":
    "could not read the result file list",
  "session.achievements.error.session_limit":
    "the session reached its judgment limit",
  "session.achievements.error.judge_refused": "the judge refused to answer",
  "session.achievements.error.judge_timeout":
    "the judge did not answer within 10 seconds",
  "session.achievements.error.judge_http_error":
    "the request to the judge failed",
  "session.achievements.error.judge_bad_response":
    "the judge's answer had an unexpected shape",
  "session.outcomes.kind.review": "review",
  "session.outcomes.event.APPROVE": "Approved",
  "session.outcomes.event.REQUEST_CHANGES": "Changes requested",
  "session.outcomes.event.COMMENT": "Commented",
  "session.outcomes.otherSessionPullRequest": "PR opened by another session",
  "session.outcomes.state.open": "Open",
  "session.outcomes.state.merged": "Merged",
  "session.outcomes.state.closed": "Closed",
  "session.changes.title": "Changes",
  "session.changes.menu": "{name} menu",
  "session.changes.openOnGitHub": "Open on GitHub",
  "session.outputs.count": "{count} result files",
  "session.outputs.stale":
    "The list below is from an earlier read and may be out of date.",
  "session.outputs.noRecord":
    "This session's latest checkpoint record is gone, so its result files cannot be shown.",
  "session.outcomes.checkError.not_found":
    "At the last check GitHub could not find this pull request. The state shown is from the check before.",
  "session.outcomes.checkError.forge_failed":
    "At the last check the request to GitHub failed. The state shown is from the check before.",
  "session.outcomes.checkError.github_refused":
    "The last check was refused by the GitHub settings. The state shown is from the check before.",
  "session.refusals.title": "Recently refused GitHub work",
  "session.refusals.by.policy": "Refused by Werft settings",
  "session.refusals.by.platform": "Refused by Werft",
  "session.refusals.by.github": "Refused by GitHub",
  "session.github.title": "GitHub work",
  "session.github.state.sent": "Sent, result not known yet",
  "session.github.state.pushed": "Pushed",
  "session.github.state.deleted": "Deleted",
  "session.github.state.refused": "Not pushed",
  "session.github.reason.serverUpdated":
    "This request was not pushed because of an update. Ask again to push it.",
  "session.github.reason.pullRequestNotOpened":
    "The push went through, but an update kept its PR from being opened. Ask again to open it.",
  "session.github.reason.pullRequestUnknown":
    "The push went through, but whether its PR is open could not be checked. Look at it on GitHub.",
  "session.github.reason.notOnGithub":
    "The connection dropped while sending, so this was not pushed. Ask again to push it.",
  "session.github.reason.saidByPerson":
    "Someone checked GitHub and chose this result.",
  "session.github.later.pushed":
    "After this was recorded as not pushed, GitHub answered that it was.",
  "session.github.later.openable": "A PR can be opened from this commit.",
  "session.github.later.refused":
    "After this was recorded as pushed, GitHub answered that it did not take it. Ask again to push it.",
  "session.github.unconfirmed": "Could not confirm whether this was pushed.",
  "session.github.unconfirmed.choose":
    "Could not confirm whether this was pushed. Check the branch on GitHub, then choose.",
  "session.github.unconfirmed.pushed": "Pushed",
  "session.github.unconfirmed.refused": "Not pushed",
  "session.github.showEarlier":
    "Show earlier pushes to the same name ({count})",
  "session.github.hideEarlier": "Hide earlier pushes",
  "session.attribution.coAuthor": "Commit co-author: {login}",
  "session.attribution.appOnly":
    "The latest request came from no person, so commits carry only the App's name.",
};
