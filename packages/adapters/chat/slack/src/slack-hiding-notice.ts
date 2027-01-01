import type { ConversationDeleteReason, UserLocale } from "@werft-ai/contracts";
import type {
  DeletionSettled,
  MemberNotice,
  NoticedConversation,
} from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of the notices about a hidden or deleted conversation. What
// stays in Slack is said to each who may still delete it there.

export type HidingNotice = Extract<
  MemberNotice,
  { kind: `conversation_${string}` }
>;

type Phrases = {
  place: Readonly<Record<NoticedConversation["place"], string>>;
  deleteReason: Readonly<Record<ConversationDeleteReason, string>>;
};

const KO: Phrases = {
  place: { dm: "DM", thread: "스레드", web: "세션" },
  deleteReason: {
    personal_data: "개인정보가 들어감",
    secret: "비밀값이 들어감",
    requested: "당사자나 고객이 삭제를 요청함",
    other: "그 밖",
  },
};

const EN: Phrases = {
  place: { dm: "DM", thread: "thread", web: "session" },
  deleteReason: {
    personal_data: "Holds personal data",
    secret: "Holds a secret",
    requested: "The person or a customer asked for it",
    other: "Other",
  },
};

const JA: Phrases = {
  // A space before Latin letters.
  place: { dm: " DM", thread: "スレッド", web: "セッション" },
  deleteReason: {
    personal_data: "個人情報が含まれている",
    secret: "秘密の値が含まれている",
    requested: "本人または顧客から削除の依頼があった",
    other: "その他",
  },
};

const standsInSlack = ({ place, in_slack }: NoticedConversation) =>
  in_slack ?? place !== "web";

type Over = Pick<NoticeWords, "title" | "body">;

/** What the notice of a booked deletion says once it is past calling off. */
export const DELETION_OVER: Readonly<
  Record<UserLocale, (settled: DeletionSettled | null) => Over>
> = {
  ko: (settled) => ({
    title: "대화 삭제 예약이 끝났습니다",
    body:
      settled === null
        ? "하실 일은 없습니다."
        : {
            cancelled: `세션 ID ${settled.short_id}의 삭제 예약이 취소됐습니다. 하실 일은 없습니다.`,
            begun: `세션 ID ${settled.short_id}의 예약한 때가 지나 이제 취소할 수 없습니다.`,
          }[settled.state],
  }),
  en: (settled) => ({
    title: "A scheduled deletion is settled",
    body:
      settled === null
        ? "There is nothing to do."
        : {
            cancelled: `The scheduled deletion of session ID ${settled.short_id} was cancelled. There is nothing to do.`,
            begun: `The scheduled time for session ID ${settled.short_id} has passed, so it can no longer be cancelled.`,
          }[settled.state],
  }),
  ja: (settled) => ({
    title: "会話の削除予約は終了しました",
    body:
      settled === null
        ? "必要な操作はありません。"
        : {
            cancelled: `セッション ID ${settled.short_id} の削除予約は取り消されました。必要な操作はありません。`,
            begun: `セッション ID ${settled.short_id} は予約した日時を過ぎたため、もう取り消せません。`,
          }[settled.state],
  }),
};

export const HIDING_WORDS: Readonly<
  Record<UserLocale, (notice: HidingNotice) => NoticeWords>
> = {
  ko: (notice) => {
    const of = ({ agent_name, place }: NoticedConversation) =>
      `${agent_name === null ? "" : `${agent_name} `}에이전트와 나눈 ${KO.place[place]}`;
    const now = (talk: NoticedConversation) =>
      `이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다.${standsInSlack(talk) ? " Slack에 쓴 글은 남아 있으니 필요하면 직접 삭제하세요." : ""}`;
    const home = { link: "콘솔 열기", path: "/" };
    const hidden = (id: string) => ({
      link: "숨긴 대화 열기",
      path: `/sessions/hidden/${id}`,
    });
    switch (notice.kind) {
      case "conversation_hidden_yours":
        return {
          title: "대화 하나를 오너가 숨겼습니다",
          body: `${of(notice.facts)} 하나를 오너가 숨겼습니다(세션 ID ${notice.facts.short_id}). ${now(notice.facts)} 다시 보아야 하면 오너에게 세션 ID를 알려 주세요.`,
          ...home,
        };
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        return {
          title: "대화 삭제가 예약됐습니다",
          body: `${facts.booker_name} 님이 대화 삭제를 예약했습니다. ${of(facts)}, 세션 ID ${facts.short_id}. ${facts.reason_written ? "적은 이유는 감사 기록에 있습니다." : `이유: ${KO.deleteReason[facts.reason]}.`} `,
          until: { at: facts.delete_after, after: "까지 취소할 수 있습니다." },
          ...hidden(facts.hidden_id),
        };
      }
      case "conversation_deletion_scheduled_yours":
        return {
          title: "대화 하나를 오너가 삭제합니다",
          body: `${of(notice.facts)} 하나의 삭제를 오너가 예약했습니다(세션 ID ${notice.facts.short_id}). ${now(notice.facts)} 그대로 두어야 하면 오너에게 세션 ID를 알려 주세요. `,
          until: {
            at: notice.facts.delete_after,
            after: "까지 오너가 취소할 수 있고, 그 뒤에는 되돌릴 수 없습니다.",
          },
          ...home,
        };
      case "conversation_deletion_cancelled":
        return {
          title: "예약한 대화 삭제가 취소됐습니다",
          body: `세션 ID ${notice.facts.short_id}의 삭제를 오너가 취소했습니다. 대화는 삭제되지 않았고 ${notice.facts.returned ? "예약하기 전으로 돌아갔습니다" : "숨긴 채로 있습니다"}.`,
          ...(notice.facts.hidden_id === null
            ? home
            : hidden(notice.facts.hidden_id)),
        };
      case "conversation_deletions_released":
        return {
          title: "예약한 대화 삭제가 풀렸습니다",
          body: `예약한 대화 삭제 ${notice.facts.count}개가 풀렸습니다. 대화는 삭제되지 않았고 예약하기 전으로 돌아갔습니다. 삭제가 필요하면 다시 예약하세요.`,
          link: "숨긴 대화 열기",
          path: "/sessions/hidden",
        };
    }
  },
  en: (notice) => {
    const of = ({ agent_name, place }: NoticedConversation) =>
      `${EN.place[place]} with ${agent_name ?? "an agent"}`;
    const now = (talk: NoticedConversation) =>
      `You can no longer see it in the console, and the agent no longer reads it.${standsInSlack(talk) ? " What you wrote in Slack is still there, so delete it yourself if you need to." : ""}`;
    const home = { link: "Open the console", path: "/" };
    const hidden = (id: string) => ({
      link: "Open the hidden conversation",
      path: `/sessions/hidden/${id}`,
    });
    switch (notice.kind) {
      case "conversation_hidden_yours":
        return {
          title: "An owner hid one of your conversations",
          body: `An owner hid a ${of(notice.facts)} (session ID ${notice.facts.short_id}). ${now(notice.facts)} If you need it back, give an owner the session ID.`,
          ...home,
        };
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        return {
          title: "A conversation is set to be deleted",
          body: `${facts.booker_name} scheduled the deletion of a conversation: ${of(facts)}, session ID ${facts.short_id}. ${facts.reason_written ? "The reason they wrote is in the audit log." : `Reason: ${EN.deleteReason[facts.reason]}.`} You can cancel it until `,
          until: { at: facts.delete_after, after: "." },
          ...hidden(facts.hidden_id),
        };
      }
      case "conversation_deletion_scheduled_yours":
        return {
          title: "An owner is deleting one of your conversations",
          body: `An owner scheduled the deletion of a ${of(notice.facts)} (session ID ${notice.facts.short_id}). ${now(notice.facts)} If it has to stay, give an owner the session ID. An owner can cancel it until `,
          until: {
            at: notice.facts.delete_after,
            after: "; after that it cannot be undone.",
          },
          ...home,
        };
      case "conversation_deletion_cancelled":
        return {
          title: "Scheduled deletion cancelled",
          body: `An owner cancelled the deletion of session ID ${notice.facts.short_id}. The conversation was not deleted and ${notice.facts.returned ? "is back to how it was before" : "stays hidden"}.`,
          ...(notice.facts.hidden_id === null
            ? home
            : hidden(notice.facts.hidden_id)),
        };
      case "conversation_deletions_released": {
        const { count } = notice.facts;
        return {
          title:
            count === 1
              ? "Scheduled deletion called off"
              : "Scheduled deletions called off",
          body:
            count === 1
              ? "1 scheduled conversation deletion was called off. The conversation was not deleted and is back to how it was before. Schedule it again if you still want it deleted."
              : `${count} scheduled conversation deletions were called off. The conversations were not deleted and are back to how they were before. Schedule them again if you still want them deleted.`,
          link: "Open hidden conversations",
          path: "/sessions/hidden",
        };
      }
    }
  },
  ja: (notice) => {
    const of = ({ agent_name, place }: NoticedConversation) =>
      `${agent_name === null ? "エージェント" : `${agent_name} `}との${JA.place[place]}`;
    const now = (talk: NoticedConversation) =>
      `コンソールでは見られなくなり、エージェントも読みません。${standsInSlack(talk) ? "Slack に書いたメッセージは残っているので、必要なら自分で削除してください。" : ""}`;
    const home = { link: "コンソールを開く", path: "/" };
    const hidden = (id: string) => ({
      link: "非表示の会話を開く",
      path: `/sessions/hidden/${id}`,
    });
    switch (notice.kind) {
      case "conversation_hidden_yours":
        return {
          title: "会話の 1 つをオーナーが非表示にしました",
          body: `${of(notice.facts)}の 1 つをオーナーが非表示にしました（セッション ID ${notice.facts.short_id}）。${now(notice.facts)}再度見る必要がある場合は、オーナーにセッション ID を伝えてください。`,
          ...home,
        };
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        return {
          title: "会話の削除が予約されました",
          body: `${facts.booker_name} さんが会話の削除を予約しました。${of(facts)}、セッション ID ${facts.short_id}。${facts.reason_written ? "入力された理由は監査ログにあります。" : `理由: ${JA.deleteReason[facts.reason]}。`}`,
          until: { at: facts.delete_after, after: "まで取り消せます。" },
          ...hidden(facts.hidden_id),
        };
      }
      case "conversation_deletion_scheduled_yours":
        return {
          title: "会話の 1 つをオーナーが削除します",
          body: `${of(notice.facts)}の 1 つの削除をオーナーが予約しました（セッション ID ${notice.facts.short_id}）。${now(notice.facts)}残す必要がある場合は、オーナーにセッション ID を伝えてください。`,
          until: {
            at: notice.facts.delete_after,
            after: "まではオーナーが取り消せます。その後は元に戻せません。",
          },
          ...home,
        };
      case "conversation_deletion_cancelled":
        return {
          title: "予約した会話の削除が取り消されました",
          body: `セッション ID ${notice.facts.short_id} の削除をオーナーが取り消しました。会話は削除されず、${notice.facts.returned ? "予約する前の状態に戻りました" : "非表示のままです"}。`,
          ...(notice.facts.hidden_id === null
            ? home
            : hidden(notice.facts.hidden_id)),
        };
      case "conversation_deletions_released":
        return {
          title: "予約した会話の削除が解除されました",
          body: `予約した会話の削除 ${notice.facts.count} 件が解除されました。会話は削除されず、予約する前の状態に戻りました。削除が必要なら、もう一度予約してください。`,
          link: "非表示の会話を開く",
          path: "/sessions/hidden",
        };
    }
  },
};
