/**
 * The part of `SLACK_NOTICE_MESSAGES` that whoever presses a routine's card is
 * told when the card did not do what it says.
 */
export const SLACK_ROUTINE_CARD_NOTICES = {
  ko: {
    routineCardNoRight:
      "이 버튼은 루틴을 만든 사람, 에이전트 관리자, 담당 팀, 워크스페이스 오너만 누를 수 있어요. 그중 한 명에게 부탁해 주세요",
    routineCardNotInChannel:
      "결과가 비공개 채널에 올라가는 루틴이라 그 채널에 있는 사람만 누를 수 있어요",
    routineCardChanged:
      "카드가 나온 뒤에 루틴이 바뀌어서 아무것도 하지 않았어요. 지금 내용으로 고친 카드를 보고 다시 눌러 주세요",
    routineCardOver: "이미 처리한 카드예요",
    routineCardRunning:
      "앞 회차가 아직 끝나지 않아서 지금은 돌릴 수 없어요. 끝난 뒤에 다시 눌러 주세요",
    routineCardTimePast:
      "정한 때가 이미 지나서 이대로는 할 수 없어요. 새로운 때를 정해 다시 부탁해 주세요",
    routineCardUnlinked:
      "Slack 계정을 연결한 사람만 누를 수 있어요. 웹 콘솔에서 Slack 계정을 연결해 주세요",
    routineCardUnavailable: "지금은 하지 못했어요. 잠시 뒤 다시 눌러 주세요",
  },
  ja: {
    routineCardNoRight:
      "このボタンを押せるのは、ルーティンを作成した人、エージェントの管理者、担当チーム、ワークスペースのオーナーだけです。いずれかの人に依頼してください",
    routineCardNotInChannel:
      "結果が非公開チャンネルに投稿されるルーティンのため、そのチャンネルにいる人だけが押せます",
    routineCardChanged:
      "カードが表示された後にルーティンが変わったため、何もしていません。今の内容に直したカードを確認して、もう一度押してください",
    routineCardOver: "すでに処理済みのカードです",
    routineCardRunning:
      "前の回がまだ終わっていないため、今は実行できません。終わってからもう一度押してください",
    routineCardTimePast:
      "決めた日時がすでに過ぎているため、このままではできません。新しい日時でもう一度依頼してください",
    routineCardUnlinked:
      "Slackアカウントを連携した人だけが押せます。WebコンソールでSlackアカウントを連携してください",
    routineCardUnavailable:
      "今はできませんでした。しばらくしてからもう一度押してください",
  },
  en: {
    routineCardNoRight:
      "Only whoever made the routine, an agent manager, the managing team or a workspace owner can press this. Ask one of them",
    routineCardNotInChannel:
      "This routine posts to a private channel, so only people in that channel can press this",
    routineCardChanged:
      "The routine changed after this card went up, so nothing was done. The card now shows how it is: check it and press again",
    routineCardOver: "This card was already handled",
    routineCardRunning:
      "Its last run hasn't finished, so it can't run now. Press again once it has",
    routineCardTimePast:
      "The time it was set for has passed, so this can't be done as it is. Ask again with a new time",
    routineCardUnlinked:
      "Only someone who linked their Slack account can press this. Link yours in the web console",
    routineCardUnavailable:
      "This couldn't be done right now. Press again in a moment",
  },
} as const;
