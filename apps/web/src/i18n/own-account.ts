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
  "ownAccount.working":
    "내 {server} 계정을 씁니다. 답은 올리기 전에 먼저 보여 드립니다.",
  "ownAccount.declined":
    "이 세션에서는 내 {server} 계정을 쓰지 않습니다. 쓰려면 새 세션에서 부탁해 주세요.",
  "ownAccount.unposted": "올리지 않았습니다.",
  "ownAccount.unposted.notInChannel":
    "이 세션을 보는 비공개 채널에 지금 없어서 올리지 않았습니다. 채널에 들어간 뒤 내 작업에서 다시 올려 달라고 해 주세요.",
  "ownAccount.unposted.unconfirmed":
    "이 세션을 보는 비공개 채널에 있는지 확인하지 못해 올리지 않았습니다. 연동 계정에서 Slack 계정을 확인한 뒤 내 작업에서 다시 올려 달라고 해 주세요.",
  "ownAccount.stopped": "이 일은 여기서 멈췄습니다.",
  "ownAccount.state.confirm": "확인 필요",
  "ownAccount.state.connect": "연결 필요",
  "ownAccount.state.waiting": "{name} 님의 확인을 기다립니다",
  "ownAccount.state.waitingSomeone": "부탁한 사람의 확인을 기다립니다",
  "ownAccount.waiting": "{name} 님의 확인을 기다립니다.",
  "ownAccount.waitingSomeone": "부탁한 사람의 확인을 기다립니다.",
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
  "ownAccount.working":
    "Your {server} account is used. You see the answer before anyone else does.",
  "ownAccount.declined":
    "Your {server} account is not used in this session. To use it, ask in a new session.",
  "ownAccount.unposted": "Nothing was posted.",
  "ownAccount.unposted.notInChannel":
    "Nothing was posted: you are not in the private channel whose people see this session. Join the channel, then ask in your work to have it posted again.",
  "ownAccount.unposted.unconfirmed":
    "Nothing was posted: whether you are in the private channel whose people see this session could not be checked. Check your Slack account under Linked accounts, then ask in your work to have it posted again.",
  "ownAccount.stopped": "This work stopped here.",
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
  "ownAccount.working":
    "自分の {server} アカウントを使います。回答は投稿する前に、先にお見せします。",
  "ownAccount.declined":
    "このセッションでは自分の {server} アカウントを使いません。使うには、新しいセッションで依頼してください。",
  "ownAccount.unposted": "投稿しませんでした。",
  "ownAccount.unposted.notInChannel":
    "このセッションを見られる非公開チャンネルに今は参加していないため、投稿しませんでした。チャンネルに参加してから、自分の作業でもう一度投稿を依頼してください。",
  "ownAccount.unposted.unconfirmed":
    "このセッションを見られる非公開チャンネルに参加しているか確認できないため、投稿しませんでした。連携アカウントで Slack アカウントを確認してから、自分の作業でもう一度投稿を依頼してください。",
  "ownAccount.stopped": "この作業はここで止まりました。",
  "ownAccount.state.confirm": "確認が必要",
  "ownAccount.state.connect": "接続が必要",
  "ownAccount.state.waiting": "{name} さんの確認を待っています",
  "ownAccount.state.waitingSomeone": "依頼した人の確認を待っています",
  "ownAccount.waiting": "{name} さんの確認を待っています。",
  "ownAccount.waitingSomeone": "依頼した人の確認を待っています。",
  "ownAccount.by": "{name} さんの {server} アカウントを使用",
  "ownAccount.bySomeone": "依頼した人の {server} アカウントを使用",
  "ownAccount.postedBy": "{name} さんが投稿",
  "ownAccount.postedBySomeone": "依頼した人が投稿",
  "ownAccount.open": "自分の作業を見る",
  "ownAccount.table": "回答内の表",
};
