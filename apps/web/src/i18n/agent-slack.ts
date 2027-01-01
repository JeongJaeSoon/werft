export const agentSlackKo = {
  "agentSlack.listen.column": "듣기",
  "agentSlack.listen.free": "모든 글",
  "agentSlack.listen.mention": "멘션만",
  "agentSlack.listen.off": "듣지 않음",
  "agentSlack.listen.of": "{channel} 듣기",
  "agentSlack.listen.saved": "듣기를 저장했습니다.",
  "agentSlack.listen.failed":
    "{channel}의 듣기를 저장하지 못했습니다. {reason}",
  "agentSlack.listen.sharedOnly":
    "다른 조직에 공유했거나 초대 중인 채널이라 멘션만 듣습니다.",
  "agentSlack.reject": "거절",
  "agentSlack.rejectChannel": "채널 거절: {channel}",
  "agentSlack.rejected":
    "채널 연결을 거절했습니다. 봇은 채널에 남아 있으니, 내보내려면 Slack에서 빼세요.",
  "agentSlack.hiddenPrivate": "볼 수 없는 비공개 채널 {count}개",
  "agentSlack.left": "채널에서 내보내짐",
  "agentSlack.leftHint": "다시 쓰려면 Slack에서 초대하세요.",
  "agentSlack.goneHint": "Slack에서 삭제된 채널입니다.",
  "agentSlack.archivedHint":
    "Slack에서 보관된 채널입니다. 보관을 풀면 다시 쓸 수 있습니다.",
  "agentSlack.remove": "빼기",
  "agentSlack.removeOf": "{channel} 빼기",
  "agentSlack.removeTitle": "{channel} 채널을 목록에서 뺄까요?",
  "agentSlack.removeConsequence":
    "이 에이전트의 채널 목록에서만 빠집니다. 이 채널에서 답한 기록과 세션은 그대로 남습니다.",
  "agentSlack.removed": "{channel} 채널을 목록에서 뺐습니다.",
  "agentSlack.appHint":
    "토큰은 워크스페이스의 {menu.slack} 설정에서 관리합니다.",
  "agentSlack.checkAgain": "상태 다시 확인",
  "agentSlack.judgments.all": "모두 보기",
  "agentSlack.judgments.summary": "요약",
  "slack.state.uncertain": "확인 필요",
  "slack.appCheck.cutShort":
    '만들다가 끊겨서 앱이 생겼는지 알 수 없습니다. Slack에 "{name}" 앱이 있으면 삭제한 뒤 다시 만드세요.',
  "slack.appCheck.askAdmin":
    "만들다가 끊겼습니다. 오너가 콘솔에서 다시 만듭니다.",
  "slack.appCheck.recreate": "다시 만들기",
  "slack.appCheck.left":
    "앱을 삭제했지만 Slack에 남아 있습니다. Slack에서 삭제한 뒤 [다시 확인]을 누르세요.",
  "slack.appCheck.tokenLeft":
    "봇 토큰이 철회됐는지 확인하지 못해, 토큰이 아직 살아 있을 수 있습니다. [Slack 앱 목록 열기]에서 앱을 고르고 Basic Information 맨 아래의 Delete App으로 삭제하면 토큰도 함께 끝납니다. 삭제한 뒤 [다시 확인]을 누르세요.",
  "slack.appCheck.recheck": "다시 확인",
  "slack.appCheck.openList": "Slack 앱 목록 열기",
  "slack.appCheck.gone": "Slack에 {name} 앱이 남아 있지 않습니다.",
  "slack.appCheck.retrying":
    "Slack이 답하지 않았습니다. {name} 앱의 Slack 쪽 정리는 Werft가 이어서 다시 시도합니다.",
  "slack.appCheck.stillLeft":
    "{name} 앱이 Slack에서 삭제됐는지 확인하지 못했습니다. Slack에서 앱을 삭제했는지 보고 다시 확인하세요.",
} as const;

export const agentSlackEn: Record<keyof typeof agentSlackKo, string> = {
  "agentSlack.listen.column": "Listens to",
  "agentSlack.listen.free": "Every message",
  "agentSlack.listen.mention": "Mentions only",
  "agentSlack.listen.off": "Nothing",
  "agentSlack.listen.of": "What it listens to in {channel}",
  "agentSlack.listen.saved": "Saved what it listens to.",
  "agentSlack.listen.failed":
    "Could not save what it listens to in {channel}. {reason}",
  "agentSlack.listen.sharedOnly":
    "This channel is shared with another organization, or invited to be, so it listens to mentions only.",
  "agentSlack.reject": "Reject",
  "agentSlack.rejectChannel": "Reject channel: {channel}",
  "agentSlack.rejected":
    "Rejected the channel. The bot is still in it; remove it in Slack to make it leave.",
  "agentSlack.hiddenPrivate": "Private channels you cannot see: {count}",
  "agentSlack.left": "Removed from the channel",
  "agentSlack.leftHint": "To use it again, invite it in Slack.",
  "agentSlack.goneHint": "This channel was deleted in Slack.",
  "agentSlack.archivedHint":
    "This channel is archived in Slack. Unarchive it to use it again.",
  "agentSlack.remove": "Remove",
  "agentSlack.removeOf": "Remove {channel}",
  "agentSlack.removeTitle": "Remove {channel} from the list?",
  "agentSlack.removeConsequence":
    "It only leaves this agent's channel list. What the agent answered there and its sessions stay.",
  "agentSlack.removed": "Removed {channel} from the list.",
  "agentSlack.appHint":
    "Tokens are managed in the workspace's {menu.slack} settings.",
  "agentSlack.checkAgain": "Check again",
  "agentSlack.judgments.all": "View all",
  "agentSlack.judgments.summary": "Summary",
  "slack.state.uncertain": "Needs attention",
  "slack.appCheck.cutShort":
    'Creation was cut short, so the app may or may not exist. If Slack has a "{name}" app, delete it, then create it again.',
  "slack.appCheck.askAdmin":
    "Creation was cut short. An owner creates the app again in the console.",
  "slack.appCheck.recreate": "Create again",
  "slack.appCheck.left":
    "The app was deleted here but is still in Slack. Delete it in Slack, then select Check again.",
  "slack.appCheck.tokenLeft":
    "Could not confirm that the bot token is revoked, so it may still work. Select Open Slack app list, choose the app, and use Delete App at the bottom of Basic Information: that ends the token too. Then select Check again.",
  "slack.appCheck.recheck": "Check again",
  "slack.appCheck.openList": "Open Slack app list",
  "slack.appCheck.gone": "{name} is no longer in Slack.",
  "slack.appCheck.retrying":
    "Slack did not answer. Werft keeps trying to clean up {name} there.",
  "slack.appCheck.stillLeft":
    "Could not confirm that {name} is out of Slack. See that the app is deleted there, then check again.",
};

export const agentSlackJa: Record<keyof typeof agentSlackKo, string> = {
  "agentSlack.listen.column": "聞く範囲",
  "agentSlack.listen.free": "すべての投稿",
  "agentSlack.listen.mention": "メンションのみ",
  "agentSlack.listen.off": "聞かない",
  "agentSlack.listen.of": "{channel} の聞く範囲",
  "agentSlack.listen.saved": "聞く範囲を保存しました。",
  "agentSlack.listen.failed":
    "{channel} の聞く範囲を保存できませんでした。{reason}",
  "agentSlack.listen.sharedOnly":
    "他の組織と共有しているか招待中のチャンネルのため、メンションのみ聞きます。",
  "agentSlack.reject": "却下",
  "agentSlack.rejectChannel": "チャンネルを却下: {channel}",
  "agentSlack.rejected":
    "チャンネルの接続を却下しました。ボットはチャンネルに残っています。外すには Slack で削除してください。",
  "agentSlack.hiddenPrivate": "表示できない非公開チャンネル：{count} 件",
  "agentSlack.left": "チャンネルから外された",
  "agentSlack.leftHint": "再び使うには Slack で招待してください。",
  "agentSlack.goneHint": "Slack で削除されたチャンネルです。",
  "agentSlack.archivedHint":
    "Slack でアーカイブされたチャンネルです。アーカイブを解除すると、また使えます。",
  "agentSlack.remove": "外す",
  "agentSlack.removeOf": "{channel} を外す",
  "agentSlack.removeTitle": "{channel} を一覧から外しますか？",
  "agentSlack.removeConsequence":
    "このエージェントのチャンネル一覧から外れるだけです。このチャンネルで答えた記録とセッションはそのまま残ります。",
  "agentSlack.removed": "{channel} を一覧から外しました。",
  "agentSlack.appHint":
    "トークンはワークスペースの {menu.slack} 設定で管理します。",
  "agentSlack.checkAgain": "状態を再確認",
  "agentSlack.judgments.all": "すべて表示",
  "agentSlack.judgments.summary": "概要",
  "slack.state.uncertain": "確認が必要",
  "slack.appCheck.cutShort":
    "作成が途中で止まり、アプリができたかどうか分かりません。Slack に「{name}」アプリがあれば削除してから、作り直してください。",
  "slack.appCheck.askAdmin":
    "作成が途中で止まりました。オーナーがコンソールで作り直します。",
  "slack.appCheck.recreate": "作り直す",
  "slack.appCheck.left":
    "アプリを削除しましたが、Slack に残っています。Slack で削除してから [再確認] を押してください。",
  "slack.appCheck.tokenLeft":
    "ボットトークンの失効を確認できなかったため、トークンがまだ有効な可能性があります。[Slack のアプリ一覧を開く] からアプリを選び、Basic Information の一番下にある Delete App で削除すると、トークンも失効します。削除してから [再確認] を押してください。",
  "slack.appCheck.recheck": "再確認",
  "slack.appCheck.openList": "Slack のアプリ一覧を開く",
  "slack.appCheck.gone": "{name} アプリは Slack に残っていません。",
  "slack.appCheck.retrying":
    "Slack が応答しませんでした。{name} アプリの Slack 側の後片付けは Werft が続けて再試行します。",
  "slack.appCheck.stillLeft":
    "{name} アプリが Slack から削除されたか確認できませんでした。Slack でアプリを削除したか見てから、再確認してください。",
};
