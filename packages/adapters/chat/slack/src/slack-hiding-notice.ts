import type {
  ConversationDeleteReason,
  HiddenConversationReason,
  UserLocale,
} from "@werft-ai/contracts";
import type {
  DeletionSettled,
  HideAskSettled,
  MemberNotice,
  NoticedConversation,
} from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of the notices about a hidden conversation. An owner who hid
// one is named to the primary owner alone, and what stays in Slack is said to
// each who may still delete it there.

export type HidingNotice = Extract<
  MemberNotice,
  { kind: `conversation_${string}` }
>;

type Told = Extract<HidingNotice, { facts: { restored_by: unknown } }>;

type Phrases = {
  place: Readonly<Record<NoticedConversation["place"], string>>;
  reason: Readonly<Record<HiddenConversationReason, string>>;
  deleteReason: Readonly<Record<ConversationDeleteReason, string>>;
  back: Readonly<Record<Told["facts"]["restored_by"], string>>;
};

/** A notice queued before the roles were renamed says "admin" for an owner. */
const back = ({ back }: Phrases, by: Told["facts"]["restored_by"]) =>
  back[by] ?? back.owner;

const KO: Phrases = {
  place: { dm: "DM", thread: "스레드", web: "세션" },
  reason: {
    sensitive: "개인정보나 비밀값이 들어감",
    mistake: "잘못 만든 대화",
    other: "그 밖",
    asked: "본인이 부탁함",
  },
  deleteReason: {
    personal_data: "개인정보가 들어감",
    secret: "비밀값이 들어감",
    requested: "당사자나 고객이 삭제를 요청함",
    other: "그 밖",
  },
  back: {
    owner: "다시 보아야 하면 오너에게 세션 ID를 알려 주세요.",
    primary_owner:
      "다시 보아야 하면 프라이머리 오너에게 세션 ID를 알려 주세요.",
  },
};

const EN: Phrases = {
  place: { dm: "DM", thread: "thread", web: "session" },
  reason: {
    sensitive: "Holds personal data or a secret",
    mistake: "Started by mistake",
    other: "Other",
    asked: "Asked for by the person",
  },
  deleteReason: {
    personal_data: "Holds personal data",
    secret: "Holds a secret",
    requested: "The person or a customer asked for it",
    other: "Other",
  },
  back: {
    owner: "If you need it back, give an owner the session ID.",
    primary_owner:
      "If you need it back, give the primary owner the session ID.",
  },
};

const JA: Phrases = {
  // A space before Latin letters.
  place: { dm: " DM", thread: "スレッド", web: "セッション" },
  reason: {
    sensitive: "個人情報や秘密の値が含まれている",
    mistake: "誤って作成した会話",
    other: "その他",
    asked: "本人からの依頼",
  },
  deleteReason: {
    personal_data: "個人情報が含まれている",
    secret: "秘密の値が含まれている",
    requested: "本人または顧客から削除の依頼があった",
    other: "その他",
  },
  back: {
    owner:
      "再度見る必要がある場合は、オーナーにセッション ID を伝えてください。",
    primary_owner:
      "再度見る必要がある場合は、プライマリーオーナーにセッション ID を伝えてください。",
  },
};

type Over = Pick<NoticeWords, "title" | "body">;

/** What a request to hide a conversation says once it is settled. */
export const HIDE_ASK_OVER: Readonly<
  Record<UserLocale, (settled: HideAskSettled | null) => Over>
> = {
  ko: (settled) => {
    const what = {
      hidden: (name: string) =>
        `${name} 님이 부탁한 대화를 오너가 숨겼습니다. `,
      refused: (name: string) =>
        `${name} 님이 부탁한 대화를 오너가 숨기지 않기로 했습니다. `,
      cancelled: (name: string) =>
        `${name} 님이 대화를 숨겨 달라는 부탁을 취소했습니다. `,
    };
    return {
      title: "대화 숨기기 부탁이 끝났습니다",
      body: `${settled === null ? "" : what[settled.state](settled.requester_name)}하실 일은 없습니다.`,
    };
  },
  en: (settled) => {
    const what = {
      hidden: (name: string) =>
        `An owner hid the conversation ${name} asked about. `,
      refused: (name: string) =>
        `An owner decided not to hide the conversation ${name} asked about. `,
      cancelled: (name: string) =>
        `${name} withdrew the request to hide a conversation. `,
    };
    return {
      title: "A request to hide a conversation is settled",
      body: `${settled === null ? "" : what[settled.state](settled.requester_name)}There is nothing to do.`,
    };
  },
  ja: (settled) => {
    const what = {
      hidden: (name: string) =>
        `${name} さんが依頼した会話をオーナーが非表示にしました。`,
      refused: (name: string) =>
        `${name} さんが依頼した会話について、オーナーは非表示にしないことにしました。`,
      cancelled: (name: string) =>
        `${name} さんが会話を非表示にする依頼を取り消しました。`,
    };
    return {
      title: "会話を非表示にする依頼は終了しました",
      body: `${settled === null ? "" : what[settled.state](settled.requester_name)}必要な操作はありません。`,
    };
  },
};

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
    const home = { link: "콘솔 열기", path: "/" };
    const now = ({ place, restored_by }: Told["facts"]) =>
      `이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다. 이 대화에서 적거나 고친 기억도 함께 숨겼습니다.${place === "web" ? "" : " Slack에 쓴 글은 남아 있으니 필요하면 직접 삭제하세요."} ${back(KO, restored_by)}`;
    switch (notice.kind) {
      case "conversation_hidden": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `, 요청한 사람 ${facts.requester_name}`;
        return {
          title: "대화를 숨겼습니다",
          body: `${facts.hider_name} 님이 대화를 숨겼습니다. ${of(facts)}${by}, 세션 ID ${facts.short_id}. 이유: ${KO.reason[facts.reason]}.${facts.place === "web" ? "" : " 아직 남아 있는 것: Slack에 올라간 글."}`,
          link: "숨긴 대화 열기",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_hidden_yours":
        return {
          title: "대화 하나를 오너가 숨겼습니다",
          body: `${of(notice.facts)} 하나를 오너가 숨겼습니다(세션 ID ${notice.facts.short_id}). ${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_done":
        return {
          title: "부탁하신 대화를 숨겼습니다",
          body: `부탁하신 대화를 오너가 숨겼습니다(${of(notice.facts)}, 세션 ID ${notice.facts.short_id}). ${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_refused":
        return {
          title: "부탁하신 대화를 숨기지 않기로 했습니다",
          body: `부탁하신 대화를 오너가 숨기지 않기로 했습니다(${of(notice.facts)}, 세션 ID ${notice.facts.short_id}). 대화는 지금처럼 보고 이어서 쓸 수 있습니다. 필요하면 다시 부탁할 수 있습니다.`,
          ...home,
        };
      case "conversation_hide_asked": {
        const { requester_name, reason } = notice.facts;
        return {
          title: "대화 숨기기 부탁이 왔습니다",
          body: `${requester_name} 님이 자기 대화를 숨겨 달라고 부탁했습니다.${reason === null ? "" : ` 이유: ${KO.reason[reason]}.`} 내용은 보이지 않으며, 숨길지는 콘솔에서 정합니다.`,
          link: "부탁 보기",
          path: "/sessions/hidden",
        };
      }
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `, 요청한 사람 ${facts.requester_name}`;
        return {
          title: "대화 삭제가 예약됐습니다",
          body: `${facts.booker_name} 님이 대화 삭제를 예약했습니다. ${of(facts)}${by}, 세션 ID ${facts.short_id}. 이유: ${KO.deleteReason[facts.reason]}. ${facts.memory ? "이 대화에서 적거나 고친 기억도 함께 삭제합니다. " : ""}`,
          until: { at: facts.delete_after, after: "까지 취소할 수 있습니다." },
          link: "숨긴 대화 열기",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_deletion_cancelled":
        return {
          title: "예약한 대화 삭제가 취소됐습니다",
          body: `예약하신 대화 삭제를 프라이머리 오너가 취소했습니다(세션 ID ${notice.facts.short_id}). 대화는 삭제되지 않았고 숨긴 채로 있습니다.`,
          link: "숨긴 대화 열기",
          path: `/sessions/hidden/${notice.facts.hidden_id}`,
        };
      case "conversation_deletions_released":
        return {
          title: "예약한 대화 삭제가 풀렸습니다",
          body: `예약한 대화 삭제 ${notice.facts.count}개가 풀렸습니다. 대화는 삭제되지 않았고 숨긴 채로 있습니다. 삭제가 필요하면 다시 예약하세요.`,
          link: "숨긴 대화 열기",
          path: "/sessions/hidden",
        };
    }
  },
  en: (notice) => {
    const of = ({ agent_name, place }: NoticedConversation) =>
      `${EN.place[place]} with ${agent_name ?? "an agent"}`;
    const home = { link: "Open the console", path: "/" };
    const now = ({ place, restored_by }: Told["facts"]) =>
      `You can no longer see it in the console, and the agent no longer reads it. The memory written or edited in it was hidden too.${place === "web" ? "" : " What you wrote in Slack is still there, so delete it yourself if you need to."} ${back(EN, restored_by)}`;
    switch (notice.kind) {
      case "conversation_hidden": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `, requested by ${facts.requester_name}`;
        return {
          title: "A conversation was hidden",
          body: `${facts.hider_name} hid a conversation: ${of(facts)}${by}, session ID ${facts.short_id}. Reason: ${EN.reason[facts.reason]}.${facts.place === "web" ? "" : " Still there: what was posted in Slack."}`,
          link: "Open the hidden conversation",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_hidden_yours":
        return {
          title: "An owner hid one of your conversations",
          body: `An owner hid a ${of(notice.facts)} (session ID ${notice.facts.short_id}). ${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_done":
        return {
          title: "The conversation you asked about is hidden",
          body: `An owner hid the conversation you asked about (${of(notice.facts)}, session ID ${notice.facts.short_id}). ${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_refused":
        return {
          title: "The conversation you asked about stays visible",
          body: `An owner decided not to hide the conversation you asked about (${of(notice.facts)}, session ID ${notice.facts.short_id}). You can see it and go on with it as before. You can ask again if you need to.`,
          ...home,
        };
      case "conversation_hide_asked": {
        const { requester_name, reason } = notice.facts;
        return {
          title: "Someone asked to hide a conversation",
          body: `${requester_name} asked to hide a conversation of theirs.${reason === null ? "" : ` Reason: ${EN.reason[reason]}.`} You will not see what it says; decide in the console.`,
          link: "Open the requests",
          path: "/sessions/hidden",
        };
      }
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `, requested by ${facts.requester_name}`;
        return {
          title: "A conversation is set to be deleted",
          body: `${facts.booker_name} scheduled the deletion of a conversation: ${of(facts)}${by}, session ID ${facts.short_id}. Reason: ${EN.deleteReason[facts.reason]}. ${facts.memory ? "The memory written or edited in it is deleted too. " : ""}You can cancel it until `,
          until: { at: facts.delete_after, after: "." },
          link: "Open the hidden conversation",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_deletion_cancelled":
        return {
          title: "Scheduled deletion cancelled",
          body: `The primary owner cancelled the conversation deletion you scheduled (session ID ${notice.facts.short_id}). The conversation was not deleted and stays hidden.`,
          link: "Open the hidden conversation",
          path: `/sessions/hidden/${notice.facts.hidden_id}`,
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
              ? "1 scheduled conversation deletion was called off. The conversation was not deleted and stays hidden. Schedule it again if you still want it deleted."
              : `${count} scheduled conversation deletions were called off. The conversations were not deleted and stay hidden. Schedule them again if you still want them deleted.`,
          link: "Open hidden conversations",
          path: "/sessions/hidden",
        };
      }
    }
  },
  ja: (notice) => {
    const of = ({ agent_name, place }: NoticedConversation) =>
      `${agent_name === null ? "エージェント" : `${agent_name} `}との${JA.place[place]}`;
    const home = { link: "コンソールを開く", path: "/" };
    const now = ({ place, restored_by }: Told["facts"]) =>
      `コンソールでは見られなくなり、エージェントも読みません。この会話で書いた、または直したメモリも一緒に非表示にしました。${place === "web" ? "" : "Slack に書いたメッセージは残っているので、必要なら自分で削除してください。"}${back(JA, restored_by)}`;
    switch (notice.kind) {
      case "conversation_hidden": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `、依頼者 ${facts.requester_name}`;
        return {
          title: "会話が非表示になりました",
          body: `${facts.hider_name} さんが会話を非表示にしました。${of(facts)}${by}、セッション ID ${facts.short_id}。理由: ${JA.reason[facts.reason]}。${facts.place === "web" ? "" : "残っているもの: Slack に投稿されたメッセージ。"}`,
          link: "非表示の会話を開く",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_hidden_yours":
        return {
          title: "会話の 1 つをオーナーが非表示にしました",
          body: `${of(notice.facts)}の 1 つをオーナーが非表示にしました（セッション ID ${notice.facts.short_id}）。${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_done":
        return {
          title: "依頼された会話を非表示にしました",
          body: `依頼された会話をオーナーが非表示にしました（${of(notice.facts)}、セッション ID ${notice.facts.short_id}）。${now(notice.facts)}`,
          ...home,
        };
      case "conversation_hide_refused":
        return {
          title: "依頼された会話は非表示になりません",
          body: `依頼された会話について、オーナーは非表示にしないことにしました（${of(notice.facts)}、セッション ID ${notice.facts.short_id}）。会話はこれまでどおり閲覧でき、続きを書けます。必要なら、もう一度依頼できます。`,
          ...home,
        };
      case "conversation_hide_asked": {
        const { requester_name, reason } = notice.facts;
        return {
          title: "会話を非表示にする依頼が届きました",
          body: `${requester_name} さんが自分の会話を非表示にするよう依頼しました。${reason === null ? "" : `理由: ${JA.reason[reason]}。`}内容は表示されません。非表示にするかどうかはコンソールで決めます。`,
          link: "依頼を見る",
          path: "/sessions/hidden",
        };
      }
      case "conversation_deletion_scheduled": {
        const { facts } = notice;
        const by =
          facts.requester_name === null
            ? ""
            : `、依頼者 ${facts.requester_name}`;
        return {
          title: "会話の削除が予約されました",
          body: `${facts.booker_name} さんが会話の削除を予約しました。${of(facts)}${by}、セッション ID ${facts.short_id}。理由: ${JA.deleteReason[facts.reason]}。${facts.memory ? "この会話で書いた、または直したメモリも一緒に削除します。" : ""}`,
          until: { at: facts.delete_after, after: "まで取り消せます。" },
          link: "非表示の会話を開く",
          path: `/sessions/hidden/${facts.hidden_id}`,
        };
      }
      case "conversation_deletion_cancelled":
        return {
          title: "予約した会話の削除が取り消されました",
          body: `予約された会話の削除を、プライマリーオーナーが取り消しました（セッション ID ${notice.facts.short_id}）。会話は削除されず、非表示のままです。`,
          link: "非表示の会話を開く",
          path: `/sessions/hidden/${notice.facts.hidden_id}`,
        };
      case "conversation_deletions_released":
        return {
          title: "予約した会話の削除が解除されました",
          body: `予約した会話の削除 ${notice.facts.count} 件が解除されました。会話は削除されず、非表示のままです。削除が必要なら、もう一度予約してください。`,
          link: "非表示の会話を開く",
          path: "/sessions/hidden",
        };
    }
  },
};
