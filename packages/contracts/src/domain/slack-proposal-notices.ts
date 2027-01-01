import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A task the agent proposed on its own: its [Start] button, and what the
  // presser alone is told when the press starts nothing.
  proposalStart: "시작",
  proposalExpired:
    "이 제안은 기한이 지나 닫혔어요. 필요하면 저를 멘션해 다시 요청해 주세요",
  proposalAlreadyStarted:
    "이 제안은 이미 시작됐어요. 스레드의 진행 글을 봐 주세요",
  proposalUnavailable:
    "지금은 이 제안을 시작할 수 없어요. 잠시 뒤 다시 눌러 주세요",
  // What pressing again would not change.
  proposalThreadTaken:
    "이 스레드에는 이미 다른 작업이 열려 있어요. 새 스레드에서 저를 멘션해 다시 요청해 주세요",
  proposalTooMuchText:
    "제안에 담긴 글이 너무 많아 시작할 수 없어요. 저를 멘션해 작업을 다시 요청해 주세요",
  proposalRecordsGone:
    "이 제안을 만든 기록이 정리되어 시작할 수 없어요. 저를 멘션해 작업을 다시 요청해 주세요",
  proposalNotStarted:
    "작업을 시작하지 못했어요. 에이전트 관리자에게 문의해 주세요",
  // To its starter alone, when the task's session could not open yet.
  proposalStartUnfinished:
    "지금은 시작을 마치지 못했어요. 잠시 뒤 다시 누르면 이어서 열어요",
  // A look-around proposal's issue or pull request, read again at the press.
  proposalTargetGone: "원본이 없어져 시작하지 않았어요",
  proposalTargetClosed: "그사이 닫혀서 시작하지 않았어요",
  proposalTargetUnread: "지금 확인할 수 없어요. 잠시 뒤 다시 눌러 주세요",
  // To a guest, or one whose kind is not known, alone: the proposal's
  // look-around watched other channels.
  proposalMembersOnly: "이 제안은 워크스페이스 멤버만 시작할 수 있어요",
  // To its starter alone, when the reply it started with could not be read
  // again for the task's first turn.
  proposalStartWordsUnread:
    "처음 답에 쓴 말을 다시 읽지 못해서, 그 말을 빼고 초안만으로 작업을 열었어요",
  // To its presser alone, when what was said in the thread after the card
  // could not be read. A mention there surely reaches the work; a reply
  // without one is judged first.
  proposalLaterPostsUnread:
    "카드 뒤에 스레드에서 한 말을 읽지 못해서, 제안에 있던 내용만으로 시작했어요. 바뀐 것이 있으면 이 스레드에서 멘션해 다시 써 주세요",
  // The same where nothing said in the thread is read: another organization
  // shares the channel.
  proposalLaterPostsNotRead:
    "이 채널에서는 스레드에서 한 말을 읽지 않아서, 제안에 있던 내용만으로 시작했어요. 더할 것이 있으면 이 스레드에서 멘션해 써 주세요.",
  // A look-around run's post over what it proposed, `{name}` its routine and
  // `{count}` the proposals, each a card in its thread.
  lookAroundPostHeading:
    "'{name}' 둘러보기에서 할 만한 일을 {count}개 찾았어요. 스레드의 제안마다 [시작]을 누르면 작업을 열어요.",
  // Werft's post a task started from a card in a look-around run's list
  // works under.
  lookAroundStartPost:
    "둘러보기 제안에서 작업을 시작했어요. 이 스레드에서 진행해요.",
} as const;

export const SLACK_PROPOSAL_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    proposalStart: "開始",
    proposalExpired:
      "この提案は期限が切れたため閉じました。必要なら私をメンションしてもう一度依頼してください",
    proposalAlreadyStarted:
      "この提案はすでに始まっています。スレッドの進行メッセージをご覧ください",
    proposalUnavailable:
      "今はこの提案を開始できません。しばらくしてからもう一度押してください",
    proposalThreadTaken:
      "このスレッドでは別の作業がすでに開いています。新しいスレッドで私をメンションして、もう一度依頼してください",
    proposalTooMuchText:
      "この提案に含まれる内容が多すぎて開始できません。私をメンションして、もう一度作業を依頼してください",
    proposalRecordsGone:
      "この提案の元になった記録が整理されたため、開始できません。私をメンションして、もう一度作業を依頼してください",
    proposalNotStarted:
      "作業を始められませんでした。エージェント管理者に連絡してください",
    proposalStartUnfinished:
      "今は開始を完了できませんでした。しばらくしてからもう一度押すと、続きから開きます",
    proposalTargetGone: "元の項目がなくなったため、開始しませんでした",
    proposalTargetClosed: "その間に閉じられたため、開始しませんでした",
    proposalTargetUnread:
      "今は確認できません。しばらくしてからもう一度押してください",
    proposalMembersOnly:
      "この提案を開始できるのは、ワークスペースのメンバーだけです",
    proposalStartWordsUnread:
      "最初の返信をもう一度読めなかったため、その言葉を除いて下書きだけで作業を開きました",
    proposalLaterPostsUnread:
      "カードのあとにスレッドで書かれた内容を読めなかったため、提案の内容だけで始めました。変わったことがあれば、このスレッドでメンションしてもう一度書いてください",
    proposalLaterPostsNotRead:
      "このチャンネルではスレッドで書かれた内容を読まないため、提案の内容だけで始めました。付け加えることがあれば、このスレッドでメンションして書いてください。",
    lookAroundPostHeading:
      "「{name}」の見回りで、取り組めそうなことが{count}件見つかりました。スレッドの提案ごとに［開始］を押すと作業を開きます。",
    lookAroundStartPost:
      "見回りの提案から作業を始めました。このスレッドで進めます。",
  },
  en: {
    proposalStart: "Start",
    proposalExpired:
      "This proposal expired and is closed. Mention me to ask again if you still need it",
    proposalAlreadyStarted:
      "This proposal has already started. See the progress message in the thread",
    proposalUnavailable:
      "This proposal can't start right now. Press again in a moment",
    proposalThreadTaken:
      "Another task is already open in this thread. Mention me in a new thread to ask again",
    proposalTooMuchText:
      "This proposal holds too much text to start. Mention me to ask for the task again",
    proposalRecordsGone:
      "The records this proposal came from were cleaned up, so it can't start. Mention me to ask for the task again",
    proposalNotStarted:
      "The task couldn't be started. Contact the agent's manager",
    proposalStartUnfinished:
      "Starting didn't finish just now. Press again in a moment to carry on",
    proposalTargetGone: "The original is gone, so it didn't start",
    proposalTargetClosed: "It was closed in the meantime, so it didn't start",
    proposalTargetUnread:
      "This can't be checked right now. Press again in a moment",
    proposalMembersOnly:
      "Only members of the workspace can start this proposal",
    proposalStartWordsUnread:
      "Your first reply couldn't be read again, so the task opened with the draft alone, without it",
    proposalLaterPostsUnread:
      "What was said in the thread after the card couldn't be read, so this started from the proposal alone. If anything changed, mention me in this thread and write it again",
    proposalLaterPostsNotRead:
      "What people say in threads isn't read in this channel, so this started from the proposal alone. If there's anything to add, mention me in this thread and write it.",
    lookAroundPostHeading:
      "The '{name}' look-around found {count} things worth doing. Press [Start] on a proposal in the thread to open its task.",
    lookAroundStartPost:
      "Started work from a look-around proposal. It goes on in this thread.",
  },
};
