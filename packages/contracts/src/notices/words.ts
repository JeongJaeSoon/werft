import { type NoticeText, say } from "./definition.ts";

// Words more than one notice uses.

export const LABEL = {
  reason: say("이유", "Reason", "理由"),
  deleteAt: say("삭제 예정", "Deletes on", "削除予定"),
  deletedAt: say("삭제 시각", "Deleted", "削除日時"),
  bookedBy: say("예약한 사람", "Scheduled by", "予約した人"),
  agent: say("에이전트", "Agent", "エージェント"),
  slackPosts: say("Slack 글", "Slack posts", "Slack の投稿"),
  back: say("다시 보려면", "To see it again", "再度見るには"),
  addedBy: say("추가한 사람", "Added by", "追加した人"),
  invitedBy: say("초대한 사람", "Invited by", "招待した人"),
  changedBy: say("바꾼 사람", "Changed by", "変更した人"),
  before: say(
    "이전 프라이머리 오너",
    "Previous primary owner",
    "以前のプライマリーオーナー",
  ),
  deletions: say(
    "삭제 예정인 대화",
    "Conversations to be deleted",
    "削除予定の会話",
  ),
  stopped: say("중단된 것", "Stopped", "停止したもの"),
  members: say("멤버", "Members", "メンバー"),
  agentsLeft: say(
    "관리자 없는 에이전트",
    "Agents with no manager",
    "管理者のいないエージェント",
  ),
  invites: say("취소한 초대", "Invites cancelled", "取り消した招待"),
  unread: say(
    "확인하지 못한 때",
    "Not checked since",
    "確認できなくなった日時",
  ),
  until: say("승인 전까지", "Until approved", "承認するまで"),
  package: say("패키지", "Package", "パッケージ"),
  where: say("설치한 곳", "Installed in", "インストール先"),
  session: say("세션", "Session", "セッション"),
  work: say("하던 일", "Was doing", "作業内容"),
  channel: say("채널", "Channel", "チャンネル"),
  time: say("시각", "Time", "日時"),
  answerBy: say("답변 기한", "Answer by", "回答期限"),
  level: say("설정한 수준", "Set to", "設定レベル"),
  ran: say("실제 수준", "Started at", "実際のレベル"),
  since: say("시작", "Since", "開始"),
  signals: say("차단된 것", "Blocked", "ブロックされたもの"),
  addresses: say("주소", "Addresses", "アドレス"),
  team: say("담당 팀", "Team", "担当チーム"),
} as const;

export const AN_OWNER = say("오너", "An owner", "オーナー");
export const OPERATOR = say(
  "서버 운영자",
  "The server's operator",
  "サーバーの運用者",
);

/** What is asked of whoever did not expect it. */
export const ASK = {
  tellOwner: say(
    "직접 한 일이 아니라면 바로 오너에게 알리세요.",
    "If this wasn't you, tell an owner right away.",
    "心当たりがない場合は、すぐにオーナーに知らせてください。",
  ),
  added: say(
    "모르는 일이라면 추가한 사람이나 다른 오너에게 확인하세요.",
    "If you didn't expect this, ask them or another owner.",
    "心当たりがない場合は、追加した人か他のオーナーに確認してください。",
  ),
  invited: say(
    "모르는 일이라면 초대한 사람이나 다른 오너에게 확인하세요.",
    "If you didn't expect this, ask them or another owner.",
    "心当たりがない場合は、招待した人か他のオーナーに確認してください。",
  ),
  operator: say(
    "모르는 일이라면 서버 운영자에게 확인하세요.",
    "If you didn't expect this, ask the server's operator.",
    "心当たりがない場合は、サーバーの運用者に確認してください。",
  ),
} as const;

/** How many names one line gives before the rest are counted. */
const NAMED = 10;

/** Names on one line; the rest are counted. */
export function listed(names: readonly string[]): NoticeText {
  const shown = names.slice(0, NAMED);
  const more = names.length - shown.length;
  return say(
    `${shown.join(", ")}${more > 0 ? ` 외 ${more}개` : ""}`,
    `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`,
    `${shown.join("、")}${more > 0 ? `、ほか ${more} 件` : ""}`,
  );
}

export const counted = (count: number): NoticeText =>
  say(`${count}개`, `${count}`, `${count} 件`);
