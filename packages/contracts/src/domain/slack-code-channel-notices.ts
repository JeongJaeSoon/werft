import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // The first line of the code channel, from Werft.
  codeChannelOpened:
    "부탁을 받아 이 작업을 여기로 옮겼어요. 여기서는 저를 부르지 않고 써도 답해요. 끝나면 결과가 원래 스레드에도 올라갑니다.",
  // In the thread the work was in; `{channel}` is the code channel.
  codeChannelMoved:
    "{time}에 이 작업을 {channel} 채널로 옮겼어요. 이 스레드에서 저를 불러도 같은 작업에 전해져요. 끝나면 결과를 여기에도 올릴게요.",
  // In place of words the people in the channel may not all read.
  codeChannelHeld:
    "원래 채널에 있는 사람만 있을 때 여기에 답합니다. 내용은 웹의 세션에서 볼 수 있어요.",
  codeChannelHeldInThread:
    "코드 채널에 있는 사람이 모두 이 채널에도 있을 때만 여기에서 내용을 주고받아요. 내용은 웹의 세션에서 볼 수 있어요.",
  codeChannelInputHeld:
    "코드 채널에 있는 사람이 모두 이 채널에도 있을 때만 여기에서 내용을 주고받아요. 그래서 이 글은 작업에 전하지 않았어요. 코드 채널에 직접 써 주세요.",
  // In a thread whose ask went to work in a code channel, with its link.
  codeChannelRouted: "코드 채널에서 이어서 할게요 ↗",
  // The same of what the agent came back to by itself: nobody wrote just now.
  codeChannelWokenHeld:
    "다시 살펴보고 이어서 하려던 일을 작업에 전하지 않았어요. 코드 채널에 있는 사람이 모두 이 채널에도 있을 때만 여기에서 내용을 주고받아요. 필요하면 코드 채널에 직접 써 주세요.",
  // A run of a routine whose thread's work is there; the last names no next run.
  routineCodeChannelHeld:
    "'{name}' 루틴이 이번 회차를 코드 채널의 작업에 맡기지 못했어요. 코드 채널에 있는 사람이 모두 이 채널에도 있을 때만 여기에서 내용을 주고받아요. 다음 회차에 다시 확인해요. 그 전에 필요하면 코드 채널에 직접 써 주세요.",
  routineCodeChannelHeldLast:
    "'{name}' 루틴이 이번 회차를 코드 채널의 작업에 맡기지 못했어요. 코드 채널에 있는 사람이 모두 이 채널에도 있을 때만 여기에서 내용을 주고받아요. 필요하면 코드 채널에 직접 써 주세요.",
  codeChannelDone: "코드 채널로 옮긴 작업이 끝났어요.",
  codeChannelEndedOnWeb: "코드 채널로 옮긴 작업을 사람이 웹에서 끝냈어요.",
  codeChannelPullRequest: "PR을 열었어요.",
  codeChannelCancelled: "코드 채널로 옮긴 작업이 취소됐어요.",
  codeChannelLeftIdle: "코드 채널로 옮긴 작업이 활동이 없어 닫혔어요.",
  codeChannelFailed: "코드 채널로 옮긴 작업을 끝내지 못했어요.",
  // A person archived the code channel.
  codeChannelArchived: "코드 채널이 보관되어 멈췄어요",
  // To someone who writes in the channel of work that is over, alone.
  codeChannelOver:
    "이 채널에서 하던 작업은 끝났어요. 더 맡기려면 원래 스레드에서 저를 불러 주세요.",
  // Once, in a channel whose conversation an owner hid. It says neither why nor
  // which channel the work came from.
  codeChannelHidden:
    "이 채널에서는 더 답하지 않아요. 다른 채널의 새 스레드에서 저를 멘션해 주세요",
  // To whoever asked for the move, alone.
  codeChannelNotApproved:
    "이 에이전트의 Slack 앱에 코드 채널 권한이 아직 승인되지 않았어요. 이 스레드에서 이어서 할게요.",
  codeChannelDisabled:
    "이 Slack 워크스페이스에서는 코드 채널을 쓸 수 없어요. 이 스레드에서 이어서 할게요.",
  codeChannelShared:
    "다른 조직과 공유한 채널의 작업은 코드 채널로 옮기지 않아요. 이 스레드에서 이어서 할게요.",
  codeChannelDirect:
    "개인 대화의 작업은 코드 채널로 옮기지 않아요. 여기에서 이어서 할게요.",
  codeChannelPrivateSession:
    "웹에서 볼 사람을 좁힌 작업은 코드 채널로 옮기지 않아요.",
  codeChannelRestricted:
    "Slack이 이 앱의 채널 만들기를 허락하지 않았어요. Slack 관리자에게 물어봐 주세요. 이 스레드에서 이어서 할게요.",
  codeChannelUserNotEnabled:
    "Slack이 이 스레드를 시작한 사람에게 코드 채널을 열어 주지 않았어요. 이 스레드에서 이어서 할게요.",
  codeChannelKindUnknown:
    "이 채널이 비공개인지 확인하지 못해 코드 채널을 열지 않았어요. 이 스레드에서 이어서 할게요.",
  codeChannelNoThread:
    "이 작업은 Slack 스레드에서 하고 있지 않아 코드 채널로 옮길 수 없어요.",
  codeChannelEnded: "이미 끝난 작업은 코드 채널로 옮길 수 없어요.",
  codeChannelNotPermitted: "이 작업을 코드 채널로 옮길 권한이 없어요.",
  codeChannelOpenFailed:
    "코드 채널을 열지 못했어요. 이 스레드에서 이어서 할게요.",
  codeChannelThere: "이 작업은 이미 코드 채널에서 하고 있어요.",
  // Of work begun in a code channel, not moved to it.
  codeChannelNested:
    "코드 채널에서 하는 작업은 다른 코드 채널로 옮기지 않아요. 여기에서 이어서 할게요. 새 채널이 필요하면 원래 스레드나 다른 채널의 새 스레드에서 부탁해 주세요.",
  codeChannelOpening: "코드 채널을 여는 중이에요.",
  // To who presses a card of the work without being in its code channel.
  codeChannelOnly:
    "승인하거나 답하려면 이 작업의 코드 채널에도 들어가 있어야 해요. 아직이면 그 채널에 있는 사람에게 초대를 부탁해 주세요. 이미 들어가 있으면 잠시 뒤 다시 눌러 주세요.",
} as const;

/** What Werft says of work moved to a Slack code channel. */
export const SLACK_CODE_CHANNEL_NOTICES = {
  ko,
  ja: {
    codeChannelOpened:
      "依頼を受けて、この作業をここに移しました。ここでは私を呼ばずに書いても答えます。終わると、結果が元のスレッドにも投稿されます。",
    codeChannelMoved:
      "{time}にこの作業を {channel} チャンネルに移しました。このスレッドで私を呼んでも、同じ作業に届きます。終わったら結果をここにも投稿します。",
    codeChannelHeld:
      "元のチャンネルにいる人だけのときに、ここで答えます。内容は Web のセッションで見られます。",
    codeChannelHeldInThread:
      "コードチャンネルにいる人が全員このチャンネルにもいるときだけ、ここで内容をやり取りします。内容は Web のセッションで見られます。",
    codeChannelInputHeld:
      "コードチャンネルにいる人が全員このチャンネルにもいるときだけ、ここで内容をやり取りします。そのため、この投稿は作業に渡していません。コードチャンネルに直接書いてください。",
    codeChannelRouted: "コードチャンネルで続けます ↗",
    codeChannelWokenHeld:
      "もう一度確認しましたが、続けて行うつもりだったことは作業に渡していません。コードチャンネルにいる人が全員このチャンネルにもいるときだけ、ここで内容をやり取りします。必要なら、コードチャンネルに直接書いてください。",
    routineCodeChannelHeld:
      "ルーティン「{name}」の今回の実行は、コードチャンネルの作業に渡していません。コードチャンネルにいる人が全員このチャンネルにもいるときだけ、ここで内容をやり取りします。次の実行でもう一度確認します。その前に必要なら、コードチャンネルに直接書いてください。",
    routineCodeChannelHeldLast:
      "ルーティン「{name}」の今回の実行は、コードチャンネルの作業に渡していません。コードチャンネルにいる人が全員このチャンネルにもいるときだけ、ここで内容をやり取りします。必要なら、コードチャンネルに直接書いてください。",
    codeChannelDone: "コードチャンネルに移した作業が終わりました。",
    codeChannelEndedOnWeb:
      "コードチャンネルに移した作業は、ウェブから手動で終了されました。",
    codeChannelPullRequest: "PR を開きました。",
    codeChannelCancelled: "コードチャンネルに移した作業は取り消されました。",
    codeChannelLeftIdle:
      "コードチャンネルに移した作業は、活動がないため閉じました。",
    codeChannelFailed: "コードチャンネルに移した作業を終えられませんでした。",
    codeChannelArchived: "コードチャンネルがアーカイブされたため、止まりました",
    codeChannelOver:
      "このチャンネルで行っていた作業は終わりました。続きを頼むには、元のスレッドで私を呼んでください。",
    codeChannelHidden:
      "このチャンネルではこれ以上お答えしません。別のチャンネルの新しいスレッドで私をメンションしてください",
    codeChannelNotApproved:
      "このエージェントの Slack アプリには、コードチャンネルの権限がまだ承認されていません。このスレッドで続けます。",
    codeChannelDisabled:
      "この Slack ワークスペースではコードチャンネルを使えません。このスレッドで続けます。",
    codeChannelShared:
      "ほかの組織と共有しているチャンネルの作業は、コードチャンネルに移しません。このスレッドで続けます。",
    codeChannelDirect:
      "個人の会話の作業は、コードチャンネルに移しません。ここで続けます。",
    codeChannelPrivateSession:
      "Web で見られる人を絞った作業は、コードチャンネルに移しません。",
    codeChannelRestricted:
      "Slack がこのアプリのチャンネル作成を許可しませんでした。Slack の管理者に確認してください。このスレッドで続けます。",
    codeChannelUserNotEnabled:
      "Slack が、このスレッドを始めた人にコードチャンネルを開けませんでした。このスレッドで続けます。",
    codeChannelKindUnknown:
      "このチャンネルが非公開か確認できなかったため、コードチャンネルを開きませんでした。このスレッドで続けます。",
    codeChannelNoThread:
      "この作業は Slack のスレッドで進めていないため、コードチャンネルに移せません。",
    codeChannelEnded: "すでに終わった作業は、コードチャンネルに移せません。",
    codeChannelNotPermitted:
      "この作業をコードチャンネルに移す権限がありません。",
    codeChannelOpenFailed:
      "コードチャンネルを開けませんでした。このスレッドで続けます。",
    codeChannelThere: "この作業はすでにコードチャンネルで進めています。",
    codeChannelNested:
      "コードチャンネルで進めている作業は、別のコードチャンネルに移しません。ここで続けます。新しいチャンネルが必要なら、元のスレッドか、別のチャンネルの新しいスレッドで頼んでください。",
    codeChannelOpening: "コードチャンネルを開いています。",
    codeChannelOnly:
      "承認や回答をするには、この作業のコードチャンネルにも参加している必要があります。まだの場合は、チャンネルにいる人に招待を依頼してください。すでに参加している場合は、少し待ってからもう一度押してください。",
  },
  en: {
    codeChannelOpened:
      "I was asked to move this work here. I answer here without being called. When it is done, the result is posted in the original thread too.",
    codeChannelMoved:
      "This work moved to {channel} at {time}. Calling me in this thread still reaches the same work. When it is done, I post the result here too.",
    codeChannelHeld:
      "I answer here when only people in the original channel are here. You can read the work in its session on the web.",
    codeChannelHeldInThread:
      "I share the work here only while everyone in the code channel is in this channel too. You can read it in its session on the web.",
    codeChannelInputHeld:
      "I take messages here only while everyone in the code channel is in this channel too, so this one did not reach the work. Please write it in the code channel.",
    codeChannelRouted: "Continuing in the code channel ↗",
    codeChannelWokenHeld:
      "I looked again but did not pass the next step on to the work. I pass things on from here only while everyone in the code channel is in this channel too. If it is still needed, please write it in the code channel.",
    routineCodeChannelHeld:
      "The routine '{name}' did not hand this run to the work in the code channel. I pass things on from here only while everyone in the code channel is in this channel too. I will check again on the next run. If it is needed before then, please write it in the code channel.",
    routineCodeChannelHeldLast:
      "The routine '{name}' did not hand this run to the work in the code channel. I pass things on from here only while everyone in the code channel is in this channel too. If it is still needed, please write it in the code channel.",
    codeChannelDone: "The work moved to a code channel is done.",
    codeChannelEndedOnWeb:
      "The work moved to a code channel was ended by someone on the web.",
    codeChannelPullRequest: "I opened a pull request.",
    codeChannelCancelled: "The work moved to a code channel was cancelled.",
    codeChannelLeftIdle:
      "The work moved to a code channel was closed for inactivity.",
    codeChannelFailed: "The work moved to a code channel did not finish.",
    codeChannelArchived: "Stopped because the code channel was archived",
    codeChannelOver:
      "The work in this channel is over. To ask for more, call me in the original thread.",
    codeChannelHidden:
      "I no longer answer in this channel. Mention me in a new thread in another channel",
    codeChannelNotApproved:
      "This agent's Slack app does not have its code channel permission approved yet. I will go on in this thread.",
    codeChannelDisabled:
      "Code channels are not available in this Slack workspace. I will go on in this thread.",
    codeChannelShared:
      "I do not move work to a code channel from a channel shared with another organization. I will go on in this thread.",
    codeChannelDirect:
      "I do not move work to a code channel from a direct message. I will go on here.",
    codeChannelPrivateSession:
      "I do not move work to a code channel once fewer people may see it on the web.",
    codeChannelRestricted:
      "Slack did not let this app create a channel. Please ask a Slack admin. I will go on in this thread.",
    codeChannelUserNotEnabled:
      "Slack does not offer code channels to the person who started this thread. I will go on in this thread.",
    codeChannelKindUnknown:
      "I could not confirm whether this channel is private, so I did not open a code channel. I will go on in this thread.",
    codeChannelNoThread:
      "This work is not going on in a Slack thread, so it cannot move to a code channel.",
    codeChannelEnded: "Work that has ended cannot move to a code channel.",
    codeChannelNotPermitted:
      "You do not have permission to move this work to a code channel.",
    codeChannelOpenFailed:
      "I could not open a code channel. I will go on in this thread.",
    codeChannelThere: "This work is already in a code channel.",
    codeChannelNested:
      "I do not move work from one code channel to another. I will go on here. If you need a new channel, ask in the original thread or in a new thread in another channel.",
    codeChannelOpening: "The code channel is being opened.",
    codeChannelOnly:
      "To approve or answer, you also need to be in this work's code channel. If you aren't, ask someone in it to invite you. If you already are, try again in a moment.",
  },
} as const satisfies Readonly<
  Record<UserLocale, Readonly<Record<keyof typeof ko, string>>>
>;
