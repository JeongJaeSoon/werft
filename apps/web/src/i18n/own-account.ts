/** Work in a session others read that needs its requester's own account. */
export const ownAccountKo = {
  "ownAccount.onlyYou": "나에게만 표시",
  "ownAccount.ask.title": "이 세션에서 내 {server} 계정을 쓸까요?",
  "ownAccount.ask.body": "답은 올리기 전에 먼저 보여 드립니다.",
  "ownAccount.connect.title": "이 일에는 내 {server} 계정이 필요합니다.",
  "ownAccount.connect.body": "계정을 연결하고 돌아오면 쓸지 묻습니다.",
  "ownAccount.review.title": "이 답을 세션에 올릴까요?",
  "ownAccount.review.body":
    "올리면 이 세션을 볼 수 있는 사람이 모두 봅니다. 도구 기록은 올라가지 않습니다.",
  "ownAccount.review.bodySlack":
    "올리면 이 세션을 볼 수 있는 사람과 이어진 Slack 채널의 사람이 모두 봅니다. 도구 기록은 올라가지 않습니다.",
  "ownAccount.review.bodyChannel":
    "올리면 이 세션을 볼 수 있는 사람과 Slack #{channel} 채널의 사람이 모두 봅니다. 도구 기록은 올라가지 않습니다.",
  "ownAccount.use": "쓰기",
  "ownAccount.decline": "하지 않기",
  "ownAccount.connect": "계정 연결",
  "ownAccount.post": "세션에 올리기",
  "ownAccount.keep": "올리지 않기",
  "ownAccount.state.confirm": "확인 필요",
  "ownAccount.state.connect": "연결 필요",
  "ownAccount.state.waiting": "{name} 님의 확인을 기다리고 있습니다",
  "ownAccount.state.waitingSomeone": "부탁한 사람의 확인을 기다리고 있습니다",
  "ownAccount.waiting": "{name} 님의 확인을 기다리고 있습니다.",
  "ownAccount.waitingSomeone": "부탁한 사람의 확인을 기다리고 있습니다.",
  "ownAccount.working": "작업하고 있습니다.",
  "ownAccount.workingRest": "나머지 작업을 하고 있습니다.",
  "ownAccount.done": "작업을 완료했습니다.",
  "ownAccount.doneRest": "나머지 작업을 완료했습니다.",
  "ownAccount.onlyTo": "결과는 {name} 님에게만 보입니다.",
  "ownAccount.onlyToSomeone": "결과는 부탁한 사람에게만 보입니다.",
  "ownAccount.noReply": "따로 남긴 답변은 없습니다.",
  "ownAccount.notPosted": "결과는 올리지 못했습니다.",
  "ownAccount.slackError": "Slack 오류로 결과를 올리지 못했습니다.",
  "ownAccount.notStarted": "작업을 시작하지 않았습니다.",
  "ownAccount.notStartedRest": "나머지 작업을 시작하지 않았습니다.",
  "ownAccount.failed": "작업을 완료하지 못했습니다.",
  "ownAccount.failedRest": "나머지 작업을 완료하지 못했습니다.",
  "ownAccount.stopped": "작업이 중단되었습니다.",
  "ownAccount.stoppedRest": "나머지 작업이 중단되었습니다.",
  "ownAccount.seeBelow": "아래에서 이유를 확인할 수 있습니다.",
  "ownAccount.dropped":
    "결과를 공유하지 않았습니다.\n아래 결과는 나에게만 보입니다.",
  "ownAccount.unshown":
    "먼저 보여 드리지 못해 결과를 공유하지 않았습니다.\n아래 결과는 나에게만 보입니다.",
  "ownAccount.notInChannel":
    "이 세션을 보는 비공개 채널에 지금 없어서 올리지 않았습니다.\n채널에 들어간 뒤 내 작업에서 다시 올려 달라고 해 주세요.",
  "ownAccount.notChecked":
    "이 세션을 보는 비공개 채널에 있는지 확인하지 못해 올리지 않았습니다.\n연동 계정에서 Slack 계정을 확인한 뒤 내 작업에서 다시 올려 달라고 해 주세요.",
  "ownAccount.declined":
    "이 세션에서는 내 {server} 계정을 사용하지 않습니다.\n사용하려면 새 세션에서 요청해 주세요.",
  "ownAccount.connectLapsed":
    "24시간 안에 계정을 연결하지 않아 작업을 시작하지 않았습니다.\n필요하시면 다시 요청해 주세요.",
  "ownAccount.startRefused":
    "작업을 시작하지 못했습니다.\n에이전트 관리자에게 문의해 주세요.",
  "ownAccount.startFailed":
    "작업을 시작하지 못했습니다.\n잠시 뒤 다시 요청해 주세요.",
  "ownAccount.disconnected":
    "{server} 연결이 끊겨 작업을 완료하지 못했습니다.\n[계정을 다시 연결]한 뒤 다시 요청해 주세요.",
  "ownAccount.by": "{name} 님의 {server} 계정을 씀",
  "ownAccount.bySomeone": "부탁한 사람의 {server} 계정을 씀",
  "ownAccount.postedBy": "{name} 님이 올림",
  "ownAccount.postedBySomeone": "부탁한 사람이 올림",
  "ownAccount.open": "내 작업 보기",
  "ownAccount.table": "답에 있는 표",
} as const;

export const ownAccountEn: Record<keyof typeof ownAccountKo, string> = {
  "ownAccount.onlyYou": "Only you can see this",
  "ownAccount.ask.title": "Use your {server} account in this session?",
  "ownAccount.ask.body": "You see the answer before anyone else does.",
  "ownAccount.connect.title": "This needs your {server} account.",
  "ownAccount.connect.body":
    "Connect it and come back: you are then asked whether to use it.",
  "ownAccount.review.title": "Post this answer to the session?",
  "ownAccount.review.body":
    "Everyone who can see this session will read it. What the tools did is not posted.",
  "ownAccount.review.bodySlack":
    "Everyone who can see this session, and everyone in its Slack channel, will read it. What the tools did is not posted.",
  "ownAccount.review.bodyChannel":
    "Everyone who can see this session, and everyone in #{channel} on Slack, will read it. What the tools did is not posted.",
  "ownAccount.use": "Use it",
  "ownAccount.decline": "Don't use it",
  "ownAccount.connect": "Connect account",
  "ownAccount.post": "Post to session",
  "ownAccount.keep": "Don't post",
  "ownAccount.working": "Working on it.",
  "ownAccount.workingRest": "Working on the rest.",
  "ownAccount.done": "Done.",
  "ownAccount.doneRest": "Done with the rest.",
  "ownAccount.onlyTo": "Only {name} can see the result here.",
  "ownAccount.onlyToSomeone":
    "Only the person who asked can see the result here.",
  "ownAccount.noReply": "The agent didn't leave a reply.",
  "ownAccount.notPosted": "The result couldn't be posted.",
  "ownAccount.slackError": "Couldn't post the result due to a Slack error.",
  "ownAccount.notStarted": "Task not started.",
  "ownAccount.notStartedRest": "The rest wasn't started.",
  "ownAccount.failed": "Couldn't finish the task.",
  "ownAccount.failedRest": "Couldn't finish the rest.",
  "ownAccount.stopped": "Task stopped.",
  "ownAccount.stoppedRest": "The rest was stopped.",
  "ownAccount.seeBelow": "See the reason below.",
  "ownAccount.dropped": "The result wasn't shared.\nOnly you can see it below.",
  "ownAccount.unshown":
    "The result wasn't shared because it couldn't be shown to you first.\nOnly you can see it below.",
  "ownAccount.notInChannel":
    "Nothing was posted: you are not in the private channel whose people see this session.\nJoin the channel, then ask in your work to have it posted again.",
  "ownAccount.notChecked":
    "Nothing was posted: whether you are in the private channel whose people see this session could not be checked.\nCheck your Slack account under Linked accounts, then ask in your work to have it posted again.",
  "ownAccount.declined":
    "Your {server} account won't be used in this session.\nTo use it, ask in a new session.",
  "ownAccount.connectLapsed":
    "Your account wasn't connected within 24 hours, so the task didn't start.\nAsk again if you still need it.",
  "ownAccount.startRefused":
    "Couldn't start the task.\nContact an agent manager.",
  "ownAccount.startFailed":
    "Couldn't start the task.\nAsk again in a little while.",
  "ownAccount.disconnected":
    "Couldn't finish the task because {server} was disconnected.\n[Reconnect your account], then ask again.",
  "ownAccount.state.confirm": "Needs your answer",
  "ownAccount.state.connect": "Needs your account",
  "ownAccount.state.waiting": "Waiting for {name} to confirm",
  "ownAccount.state.waitingSomeone":
    "Waiting for the person who asked to confirm",
  "ownAccount.waiting": "Waiting for {name} to confirm.",
  "ownAccount.waitingSomeone": "Waiting for the person who asked to confirm.",
  "ownAccount.by": "Made with {name}'s {server} account",
  "ownAccount.bySomeone":
    "Made with the {server} account of the person who asked",
  "ownAccount.postedBy": "Posted by {name}",
  "ownAccount.postedBySomeone": "Posted by the person who asked",
  "ownAccount.open": "View my work",
  "ownAccount.table": "Table in the answer",
};

export const ownAccountJa: Record<keyof typeof ownAccountKo, string> = {
  "ownAccount.onlyYou": "自分にだけ表示",
  "ownAccount.ask.title":
    "このセッションで自分の {server} アカウントを使いますか？",
  "ownAccount.ask.body": "回答は投稿する前に、先にお見せします。",
  "ownAccount.connect.title":
    "この作業には自分の {server} アカウントが必要です。",
  "ownAccount.connect.body":
    "アカウントを接続して戻ると、使うかどうかを確認します。",
  "ownAccount.review.title": "この回答をセッションに投稿しますか？",
  "ownAccount.review.body":
    "投稿すると、セッションを見られる人全員に表示されます。ツールの記録は投稿されません。",
  "ownAccount.review.bodySlack":
    "投稿すると、セッションを見られる人と、つながっている Slack チャンネルの人全員に表示されます。ツールの記録は投稿されません。",
  "ownAccount.review.bodyChannel":
    "投稿すると、セッションを見られる人と、Slack の #{channel} チャンネルの人全員に表示されます。ツールの記録は投稿されません。",
  "ownAccount.use": "使う",
  "ownAccount.decline": "使わない",
  "ownAccount.connect": "アカウントを接続",
  "ownAccount.post": "セッションに投稿",
  "ownAccount.keep": "投稿しない",
  "ownAccount.state.confirm": "確認が必要",
  "ownAccount.state.connect": "接続が必要",
  "ownAccount.state.waiting": "{name}さんの確認を待っています",
  "ownAccount.state.waitingSomeone": "依頼した人の確認を待っています",
  "ownAccount.waiting": "{name}さんの確認を待っています。",
  "ownAccount.waitingSomeone": "依頼した人の確認を待っています。",
  "ownAccount.working": "作業しています。",
  "ownAccount.workingRest": "残りの作業をしています。",
  "ownAccount.done": "作業が完了しました。",
  "ownAccount.doneRest": "残りの作業が完了しました。",
  "ownAccount.onlyTo": "結果は{name}さんだけに表示されています。",
  "ownAccount.onlyToSomeone": "結果は依頼した人だけに表示されています。",
  "ownAccount.noReply": "エージェントからの回答はありません。",
  "ownAccount.notPosted": "結果は投稿できませんでした。",
  "ownAccount.slackError": "Slackのエラーにより、結果を投稿できませんでした。",
  "ownAccount.notStarted": "作業は開始していません。",
  "ownAccount.notStartedRest": "残りの作業は開始していません。",
  "ownAccount.failed": "作業を完了できませんでした。",
  "ownAccount.failedRest": "残りの作業を完了できませんでした。",
  "ownAccount.stopped": "作業が中断されました。",
  "ownAccount.stoppedRest": "残りの作業が中断されました。",
  "ownAccount.seeBelow": "理由は下に表示されています。",
  "ownAccount.dropped":
    "結果は共有していません。\n下の結果は自分だけに表示されています。",
  "ownAccount.unshown":
    "結果を先にお見せできなかったため、共有していません。\n下の結果は自分だけに表示されています。",
  "ownAccount.notInChannel":
    "このセッションを見られる非公開チャンネルに今は参加していないため、投稿しませんでした。\nチャンネルに参加してから、自分の作業でもう一度投稿を依頼してください。",
  "ownAccount.notChecked":
    "このセッションを見られる非公開チャンネルに参加しているか確認できないため、投稿しませんでした。\n連携アカウントで Slack アカウントを確認してから、自分の作業でもう一度投稿を依頼してください。",
  "ownAccount.declined":
    "このセッションでは自分の{server}アカウントを使用しません。\n使用する場合は、新しいセッションでご依頼ください。",
  "ownAccount.connectLapsed":
    "24時間以内にアカウントが連携されなかったため、作業を開始しませんでした。\n必要な場合は、もう一度ご依頼ください。",
  "ownAccount.startRefused":
    "作業を開始できませんでした。\nエージェント管理者にお問い合わせください。",
  "ownAccount.startFailed":
    "作業を開始できませんでした。\nしばらくしてから、もう一度ご依頼ください。",
  "ownAccount.disconnected":
    "{server}との連携が切れたため、作業を完了できませんでした。\n[アカウントを再連携]してから、もう一度ご依頼ください。",
  "ownAccount.by": "{name} さんの {server} アカウントを使用",
  "ownAccount.bySomeone": "依頼した人の {server} アカウントを使用",
  "ownAccount.postedBy": "{name} さんが投稿",
  "ownAccount.postedBySomeone": "依頼した人が投稿",
  "ownAccount.open": "自分の作業を見る",
  "ownAccount.table": "回答内の表",
};
