import type { ConversationDeleteReason } from "../domain/hidden-conversations.ts";
import {
  type NoticeAgent,
  type NoticePerson,
  type NoticeText,
  notice,
  say,
} from "./definition.ts";
import { AN_OWNER, LABEL } from "./words.ts";

// Nothing said in a conversation is in any of these, its title included, nor
// who asked for it.

/** A conversation by the agent it was with and the start of its id. */
export type NoticedTalk = { id: string; agent: NoticeAgent };

/** `written`: whoever booked it typed a reason, which the audit log keeps. */
export type DeletionReason = ConversationDeleteReason | "written";

const REASON = new Map<DeletionReason, NoticeText>([
  [
    "personal_data",
    say("개인정보가 들어감", "Holds personal data", "個人情報が含まれている"),
  ],
  [
    "secret",
    say(
      "비밀 값이 들어감",
      "Holds a secret value",
      "シークレットが含まれている",
    ),
  ],
  [
    "requested",
    say(
      "당사자나 고객이 삭제를 요청함",
      "The person or a customer asked for it",
      "本人または顧客から削除の依頼があった",
    ),
  ],
  ["other", say("그 밖", "Other", "その他")],
  [
    "written",
    say(
      "직접 적음 (감사 기록에서 볼 수 있음)",
      "Written by hand (see the audit log)",
      "直接入力（監査ログで確認できます）",
    ),
  ],
]);
const reasonOf = (reason: DeletionReason): NoticeText =>
  REASON.get(reason) ?? say(reason, reason, reason);

const STAYS_HIDDEN = say(
  "대화는 계속 숨겨져 있습니다.",
  "The conversation stays hidden.",
  "会話は引き続き非表示です。",
);
const RETURNED = say(
  "대화는 예약하기 전으로 돌아갔습니다.",
  "The conversation is back to how it was before.",
  "会話は予約する前の状態に戻りました。",
);
const STAYS_HIDDEN_ROW = say(
  "대화는 계속 숨겨져 있음",
  "The conversation stays hidden",
  "会話は非表示のまま",
);
const RETURNED_ROW = say(
  "예약하기 전으로 돌아감",
  "Back to how it was before",
  "予約前の状態に戻った",
);

const openHidden = (hidden: string) => ({
  label: say(
    "숨긴 대화 열기",
    "Open the hidden conversation",
    "非表示の会話を開く",
  ),
  path: `/sessions/hidden/${hidden}`,
});

/** What is still in Slack, told to who may delete it there. */
const slackPosts = [
  LABEL.slackPosts,
  say(
    "남아 있음. 필요하면 직접 삭제",
    "Still there. Delete them if needed",
    "残っています。必要に応じてご自身で削除してください",
  ),
] as const;

const UNSEEN = say(
  "이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다.",
  "You can no longer see it in the console, and the agent no longer reads it.",
  "コンソールでは見られなくなり、エージェントも読みません。",
);

type DeletionStands =
  | { state: "booked" }
  | { state: "cancelled"; over: NoticePerson | null; returned: boolean }
  | { state: "deleted" };

export const CONVERSATION_NOTICES = {
  conversation_deletion: notice<
    {
      talk: NoticedTalk;
      hidden: string;
      by: NoticePerson;
      reason: DeletionReason;
      at: string;
    } & DeletionStands
  >()({
    to: "primary_owner",
    app: "werft",
    old: ["conversation_deletion_scheduled"],
    about: say(
      "대화 삭제를 예약하거나 취소함, 예정대로 삭제됨",
      "A conversation's deletion is scheduled, cancelled or carried out",
      "会話の削除の予約、取り消し、完了",
    ),
    web: "tab",
    view(f) {
      const agent = [LABEL.agent, f.talk.agent] as const;
      switch (f.state) {
        case "booked":
          return {
            icon: "clock",
            title: say(
              "{by} 님이 대화 삭제를 예약했습니다",
              "{by} scheduled a conversation for deletion",
              "{by}さんが会話の削除を予約しました",
            ),
            named: { by: f.by },
            lines: [
              [LABEL.reason, reasonOf(f.reason)],
              [
                LABEL.deleteAt,
                {
                  at: f.at,
                  day: true,
                  said: say(
                    "{at} (그전까지 취소 가능)",
                    "{at} (cancel before then)",
                    "{at}（それまで取り消し可能）",
                  ),
                },
              ],
              agent,
            ],
            open: openHidden(f.hidden),
            ref: f.talk.id,
            row: {
              short: say(
                "대화 삭제 예약",
                "Conversation deletion scheduled",
                "会話の削除予約",
              ),
              who: f.by,
              fact: {
                at: f.at,
                day: true,
                said: say("{at}에 삭제", "Deletes {at}", "{at}に削除"),
              },
            },
          };
        case "cancelled":
          return {
            icon: "undo-2",
            title:
              f.over === null
                ? say(
                    "대화 삭제 예약이 취소되었습니다",
                    "The deletion of a conversation was cancelled",
                    "会話の削除予約が取り消されました",
                  )
                : say(
                    "{by} 님이 대화 삭제 예약을 취소했습니다",
                    "{by} cancelled the deletion of a conversation",
                    "{by}さんが会話の削除予約を取り消しました",
                  ),
            ...(f.over && { named: { by: f.over } }),
            lines: [agent],
            note: f.returned ? RETURNED : STAYS_HIDDEN,
            open: f.returned ? null : openHidden(f.hidden),
            ref: f.talk.id,
            row: {
              short: say(
                "대화 삭제 취소",
                "Conversation deletion cancelled",
                "会話の削除取り消し",
              ),
              who: f.over,
              fact: f.returned ? RETURNED_ROW : STAYS_HIDDEN_ROW,
            },
          };
        case "deleted":
          return {
            icon: "trash-2",
            title: say(
              "대화가 예정대로 삭제되었습니다",
              "A conversation was deleted as scheduled",
              "会話が予定どおり削除されました",
            ),
            lines: [
              [LABEL.bookedBy, f.by],
              [LABEL.reason, reasonOf(f.reason)],
              [LABEL.deletedAt, { at: f.at }],
              agent,
            ],
            open: {
              label: say(
                "대화 상태 보기",
                "See the conversation's status",
                "会話の状態を見る",
              ),
              path: `/sessions/hidden/${f.hidden}`,
            },
            ref: f.talk.id,
            row: {
              short: say(
                "대화 삭제 완료",
                "Conversation deleted",
                "会話の削除完了",
              ),
              who: f.by,
              fact: reasonOf(f.reason),
            },
          };
      }
    },
  }),

  your_conversation_deletion: notice<
    {
      talk: NoticedTalk;
      /** It was also said in Slack. */
      in_slack: boolean;
      at: string;
    } & (
      | { state: "booked" }
      | { state: "cancelled"; returned: boolean }
      | { state: "deleted" }
    )
  >()({
    to: "self",
    app: "werft",
    old: ["conversation_deletion_scheduled_yours"],
    about: say(
      "내가 말한 대화의 삭제를 오너가 예약하거나 취소함, 예정대로 삭제됨",
      "An owner schedules or cancels the deletion of a conversation you spoke in, or it is carried out",
      "自分が話した会話の削除をオーナーが予約または取り消した、または予定どおり削除された",
    ),
    web: "tab",
    view(f) {
      const agent = [LABEL.agent, f.talk.agent] as const;
      // No screen of the console shows it to who spoke in it.
      const unopened = { open: null, ref: f.talk.id };
      switch (f.state) {
        case "booked":
          return {
            icon: "clock",
            title: say(
              "오너가 내 대화의 삭제를 예약했습니다",
              "An owner scheduled your conversation for deletion",
              "オーナーがあなたの会話の削除を予約しました",
            ),
            lines: [
              [LABEL.deleteAt, { at: f.at, day: true }],
              agent,
              ...(f.in_slack ? [slackPosts] : []),
            ],
            note: say(
              "그대로 두어야 하면 오너에게 세션 ID를 알려 주세요.",
              "If it has to stay, give an owner the session ID.",
              "残す必要がある場合は、オーナーにセッション ID を伝えてください。",
            ),
            ...unopened,
            row: {
              short: say(
                "내 대화 삭제 예약",
                "Your conversation's deletion scheduled",
                "自分の会話の削除予約",
              ),
              who: AN_OWNER,
              fact: {
                at: f.at,
                day: true,
                said: say("{at}에 삭제", "Deletes {at}", "{at}に削除"),
              },
            },
          };
        case "cancelled":
          return {
            icon: "undo-2",
            title: say(
              "오너가 내 대화의 삭제 예약을 취소했습니다",
              "An owner cancelled the deletion of your conversation",
              "オーナーがあなたの会話の削除予約を取り消しました",
            ),
            lines: [agent],
            note: f.returned ? RETURNED : STAYS_HIDDEN,
            ...unopened,
            row: {
              short: say(
                "내 대화 삭제 취소",
                "Your conversation's deletion cancelled",
                "自分の会話の削除取り消し",
              ),
              who: AN_OWNER,
              fact: f.returned ? RETURNED_ROW : STAYS_HIDDEN_ROW,
            },
          };
        case "deleted":
          return {
            icon: "trash-2",
            title: say(
              "내 대화가 예정대로 삭제되었습니다",
              "Your conversation was deleted as scheduled",
              "あなたの会話が予定どおり削除されました",
            ),
            lines: [
              [LABEL.deletedAt, { at: f.at }],
              agent,
              ...(f.in_slack ? [slackPosts] : []),
            ],
            ...unopened,
            row: {
              short: say(
                "내 대화 삭제 완료",
                "Your conversation deleted",
                "自分の会話の削除完了",
              ),
              who: AN_OWNER,
              fact: {
                at: f.at,
                said: say("{at}에 삭제됨", "Deleted {at}", "{at}に削除"),
              },
            },
          };
      }
    },
  }),

  your_conversation_hidden: notice<{
    talk: NoticedTalk;
    in_slack: boolean;
  }>()({
    to: "self",
    app: "werft",
    old: ["conversation_hidden_yours"],
    about: say(
      "내가 말한 대화를 오너가 숨김",
      "An owner hides a conversation you spoke in",
      "自分が話した会話をオーナーが非表示にした",
    ),
    web: "tab",
    view: (f) => ({
      icon: "eye-off",
      title: say(
        "오너가 내 대화를 숨겼습니다",
        "An owner hid your conversation",
        "オーナーがあなたの会話を非表示にしました",
      ),
      lines: [
        [LABEL.agent, f.talk.agent],
        ...(f.in_slack ? [slackPosts] : []),
        [
          LABEL.back,
          say(
            "오너에게 세션 ID 전달",
            "Give an owner the session ID",
            "オーナーにセッション ID をお伝えください",
          ),
        ],
      ],
      note: UNSEEN,
      // No screen of the console shows it to who spoke in it.
      open: null,
      ref: f.talk.id,
      row: {
        short: say(
          "내 대화 숨김",
          "Your conversation hidden",
          "自分の会話の非表示",
        ),
        who: AN_OWNER,
        fact: f.talk.agent,
      },
    }),
  }),

  your_deletion_cancelled: notice<{
    talk: NoticedTalk;
    /** Null once it is hidden no more. */
    hidden: string | null;
    by: NoticePerson | null;
  }>()({
    to: "self",
    app: "werft",
    old: ["conversation_deletion_cancelled"],
    about: say(
      "내가 예약한 대화 삭제를 다른 오너가 취소함",
      "Another owner cancels a deletion you scheduled",
      "自分が予約した会話の削除を他のオーナーが取り消した",
    ),
    web: "tab",
    view: (f) => ({
      icon: "undo-2",
      title:
        f.by === null
          ? say(
              "내가 예약한 대화 삭제가 취소되었습니다",
              "The deletion you scheduled was cancelled",
              "あなたが予約した会話の削除が取り消されました",
            )
          : say(
              "{by} 님이 내가 예약한 대화 삭제를 취소했습니다",
              "{by} cancelled the deletion you scheduled",
              "あなたが予約した会話の削除を、{by}さんが取り消しました",
            ),
      ...(f.by && { named: { by: f.by } }),
      lines: [[LABEL.agent, f.talk.agent]],
      note: f.hidden === null ? RETURNED : STAYS_HIDDEN,
      open: f.hidden === null ? null : openHidden(f.hidden),
      ref: f.talk.id,
      row: {
        short: say(
          "내 삭제 예약 취소",
          "Your deletion cancelled",
          "自分の削除予約の取り消し",
        ),
        who: f.by,
        fact: f.hidden === null ? RETURNED_ROW : STAYS_HIDDEN_ROW,
      },
    }),
  }),

  deletions_released: notice<{ count: number }>()({
    to: "primary_owner",
    app: "werft",
    old: ["conversation_deletions_released"],
    about: say(
      "백업에서 복원해 대화 삭제까지 7일을 다시 셈",
      "The 7 days before a deletion start over after a restore from a backup",
      "バックアップからの復元で、会話の削除までの 7 日を数え直した",
    ),
    web: "tab",
    band: true,
    view: ({ count }) => ({
      icon: "clock",
      title: say(
        `삭제 예정인 대화 ${count}개의 7일을 처음부터 다시 셉니다`,
        count === 1
          ? "The 7 days before 1 scheduled deletion started over"
          : `The 7 days before ${count} scheduled deletions started over`,
        `削除予定の会話 ${count} 件の 7 日を最初から数え直します`,
      ),
      lines: [],
      note: say(
        "데이터베이스가 백업에서 복원된 것 같습니다. 전에 취소한 삭제가 있으면 숨긴 대화에서 다시 취소하세요.",
        count === 1
          ? "The database seems to have been restored from a backup. If you had cancelled this deletion, cancel it again under Hidden conversations."
          : "The database seems to have been restored from a backup. If you had cancelled any of these deletions, cancel them again under Hidden conversations.",
        "データベースがバックアップから復元されたようです。以前に取り消した削除があれば、「非表示の会話」でもう一度取り消してください。",
      ),
      open: {
        label: say(
          "숨긴 대화 열기",
          "Open hidden conversations",
          "非表示の会話を開く",
        ),
        path: "/sessions/hidden",
      },
      row: {
        short: say(
          "삭제까지 7일 다시 셈",
          "7 days started over",
          "削除までの 7 日の数え直し",
        ),
        who: null,
        fact: say(
          `대화 ${count}개, 백업에서 복원한 뒤`,
          count === 1
            ? "1 conversation, after a restore from a backup"
            : `${count} conversations, after a restore from a backup`,
          `会話 ${count} 件、バックアップからの復元後`,
        ),
      },
    }),
  }),
} as const;
