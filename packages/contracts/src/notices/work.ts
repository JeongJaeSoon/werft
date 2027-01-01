import type { LateWork, LateWorkCameOut } from "../domain/late-work.ts";
import type {
  EndingAskedAs,
  EndingCause,
  UnconfirmedWorkKind,
} from "../domain/unconfirmed-work.ts";
import {
  type NoticeAgent,
  type NoticeSession,
  type NoticeText,
  notice,
  say,
  typed,
} from "./definition.ts";
import { LABEL } from "./words.ts";

/** As long as a title may stand on one line of a message. */
const TITLE_MAX = 80;

/** A session's title as its line has it: one line, shortened. */
export function titleLine(title: string): NoticeText {
  const chars = [...title.replace(/\s+/g, " ").trim()];
  const shown =
    chars.length > TITLE_MAX
      ? `${chars.slice(0, TITLE_MAX - 1).join("")}…`
      : chars.join("");
  return typed(shown);
}

const sessionLine = ({ title }: NoticeSession) =>
  title ? [[LABEL.session, titleLine(title)] as const] : [];

const openSession = (f: NoticeSession) =>
  f.opens === true
    ? {
        label: say("세션 열기", "Open the session", "セッションを開く"),
        path: `/sessions/${f.session}`,
      }
    : null;

const WORK: Readonly<Record<UnconfirmedWorkKind, NoticeText>> = {
  push: say("GitHub에 올리기", "Push to GitHub", "GitHub へのプッシュ"),
  tool: say("외부 도구 호출", "Outside tool call", "外部ツールの呼び出し"),
  other: say(
    "외부 주소에 보낸 요청",
    "Request to an outside address",
    "外部アドレスへのリクエスト",
  ),
};

const ENDED: Readonly<Record<EndingCause, NoticeText>> = {
  closed: say(
    "세션이 닫혔습니다",
    "A session was closed",
    "セッションが終了しました",
  ),
  wait_expired: say(
    "답이 없어 세션이 끊겼습니다",
    "A session was cut off because no one answered",
    "回答がなかったため、セッションが中断されました",
  ),
  cut_off: say(
    "세션이 중간에 끊겼습니다",
    "A session was cut off",
    "セッションが途中で中断されました",
  ),
  handed_cut_off: say(
    "세션이 중간에 끊겼습니다",
    "A session was cut off",
    "セッションが途中で中断されました",
  ),
  saves_failing: say(
    "세션의 변경 사항을 저장하지 못하고 있습니다",
    "Changes in a session can't be saved",
    "セッションの変更を保存できていません",
  ),
  handed_unconfirmed: say(
    "맡긴 일이 끝났는지 아직 확인하지 못했습니다",
    "It is not confirmed yet whether the work handed on has finished",
    "任せた作業が終わったかどうか、まだ確認できていません",
  ),
};

const UNCONFIRMED = say(
  "하던 일이 외부 서비스에 이미 반영되었을 수 있습니다. 끝났는지는 확인하지 못했습니다.",
  "Its work may already have reached outside services. We could not confirm whether it finished.",
  "作業がすでに外部サービスに反映されている可能性があります。終わったかどうかは確認できませんでした。",
);
const CAME_OUT: Readonly<
  Record<
    LateWorkCameOut["work"],
    Readonly<Record<LateWorkCameOut["result"], NoticeText>>
  >
> = {
  comment: {
    done: say(
      "GitHub 댓글은 올라갔습니다.",
      "The GitHub comment was posted.",
      "GitHub のコメントは投稿されました。",
    ),
    not_done: say(
      "GitHub 댓글은 올라가지 않았습니다.",
      "The GitHub comment was not posted.",
      "GitHub のコメントは投稿されませんでした。",
    ),
  },
  merge: {
    done: say(
      "PR은 병합되었습니다.",
      "The PR was merged.",
      "PR はマージされました。",
    ),
    not_done: say(
      "PR은 병합되지 않았습니다.",
      "The PR was not merged.",
      "PR はマージされませんでした。",
    ),
  },
  workflow_run: {
    done: say(
      "워크플로 실행은 시작되었습니다.",
      "The workflow run was started.",
      "ワークフローの実行は開始されました。",
    ),
    not_done: say(
      "워크플로 실행은 시작되지 않았습니다.",
      "The workflow run was not started.",
      "ワークフローの実行は開始されませんでした。",
    ),
  },
};

/** What came out since, each once, then that the rest is not known. */
const cameOut = ({ came_out, left }: LateWork): NoticeText =>
  sentences(
    ...new Set(came_out.map(({ work, result }) => CAME_OUT[work][result])),
    left ? UNCONFIRMED : undefined,
  );

const LOST_UNSAVED = say(
  "끝내 저장하지 못하면 변경 사항과 대화가 사라집니다.",
  "If saving keeps failing, the changes and the conversation are lost.",
  "保存できないままだと、変更と会話は失われます。",
);
const NOT_FAILED = say(
  "일하던 실행에서 15분 넘게 소식이 없어 계속 확인하고 있습니다. 실패했다는 뜻은 아닙니다.",
  "Nothing has been heard from its run for more than 15 minutes, and we keep checking. This does not mean that it failed.",
  "作業していた実行から15分以上応答がないため、確認を続けています。失敗したという意味ではありません。",
);

/** What its reader can do in the session, which only one who sees it can. */
const NEXT: Readonly<Partial<Record<EndingCause, NoticeText>>> = {
  cut_off: say(
    "세션에 이어서 말하면 마지막으로 저장한 때부터 이어 갑니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다.",
    "Send a message in the session and it goes on from the last save. The files changed after that are gone.",
    "セッションに続けてメッセージを送ると、最後に保存した時点から続けます。その後に変更したファイルは残っていません。",
  ),
  saves_failing: say(
    "변경 사항을 남기려면 지금 그 세션에서 GitHub에 올려 달라고 하세요.",
    "To keep the changes, ask in that session now to push them to GitHub.",
    "変更を残すには、今そのセッションで GitHub にプッシュするよう依頼してください。",
  ),
  handed_unconfirmed: say(
    "기다려도 됩니다. 그만 기다리려면 그 세션에서 [세션 종료]를 누르세요.",
    "You can wait. To stop waiting, press [End session] in that session.",
    "このまま待つこともできます。待つのをやめる場合は、そのセッションで[セッションを終了]を押してください。",
  ),
};
const UNSEEN = {
  requester: say(
    "지금은 볼 수 없는 세션이라 내용은 적지 않았습니다. 확인이 필요하면 오너에게 세션 ID를 알려 주세요.",
    "You can no longer see this session, so its content is left out. To have it checked, give an owner the session ID.",
    "現在は閲覧できないセッションのため、内容は記載していません。確認が必要な場合は、オーナーにセッション ID を伝えてください。",
  ),
  manager: say(
    "볼 수 없는 세션이라 다른 내용은 적지 않았습니다.",
    "You cannot see this session, so nothing else of it is here.",
    "閲覧できないセッションのため、ほかの内容は記載していません。",
  ),
};

const sentences = (...texts: (NoticeText | undefined)[]): NoticeText => {
  const some = texts.filter((text) => text !== undefined);
  return say(
    some.map((text) => text.ko).join(" "),
    some.map((text) => text.en).join(" "),
    some.map((text) => text.ja).join(""),
  );
};

export const WORK_NOTICES = {
  approval_waiting: notice<
    | {
        state: "waiting";
        agent: NoticeAgent;
        session: NoticeSession;
        /** The public channel the work is in. */
        channel: string | null;
        /** When the request expires. */
        at: string;
      }
    | { state: "over"; agent: NoticeAgent }
  >()({
    to: "self",
    app: "agent",
    old: ["approvalCallDm", "approvalCallOver"],
    about: say(
      "에이전트의 일이 내 답을 기다림",
      "An agent's work waits for your answer",
      "エージェントの作業が自分の回答を待っている",
    ),
    web: "inbox",
    view(f) {
      if (f.state === "over") {
        return {
          title: say(
            "이제 답하지 않아도 됩니다",
            "You no longer need to answer",
            "回答は不要になりました",
          ),
          lines: [[LABEL.agent, f.agent]],
          open: null,
        };
      }
      return {
        title: f.agent.name
          ? say(
              "{agent} 에이전트가 답을 기다립니다",
              "{agent} is waiting for your answer",
              "{agent} が回答を待っています",
            )
          : say(
              "에이전트가 답을 기다립니다",
              "An agent is waiting for your answer",
              "エージェントが回答を待っています",
            ),
        named: { agent: f.agent },
        lines: [
          ...sessionLine(f.session),
          ...(f.channel === null
            ? []
            : [[LABEL.channel, { channel: f.channel }] as const]),
          [LABEL.answerBy, { at: f.at, day: true }],
        ],
        open: {
          label: say("답하러 가기", "Answer", "回答する"),
          path: `/sessions/${f.session.session}`,
        },
      };
    },
  }),

  session_ended: notice<{
    cause: EndingCause;
    as: EndingAskedAs;
    agent: NoticeAgent;
    session: NoticeSession;
    /** What it was doing outside as it ended. */
    work: readonly UnconfirmedWorkKind[];
    /** Where who sees the session can look on GitHub. */
    urls: readonly string[];
    at: string;
    /** No push can keep what was not saved. */
    unpushable?: boolean;
    /** What of the work was confirmed since, for who sees the session. */
    late?: LateWork;
  }>()({
    to: "self",
    app: "agent",
    old: [
      "ending.failing",
      "ending.closed",
      "ending.expired",
      "ending.cut_off",
      "ending.unconfirmed",
    ],
    about: say(
      "맡긴 세션이 닫히거나 끊김, 저장하지 못함, 끝났는지 확인하지 못함",
      "A session you asked for is closed or cut off, can't be saved, or is not confirmed to have finished",
      "依頼したセッションの終了や中断、保存の失敗、完了の未確認",
    ),
    web: "inbox",
    view(f) {
      const sees = f.session.opens === true;
      const what =
        f.cause === "saves_failing"
          ? LOST_UNSAVED
          : f.cause === "handed_unconfirmed"
            ? NOT_FAILED
            : sees && f.late
              ? cameOut(f.late)
              : UNCONFIRMED;
      const hidden = UNSEEN[f.as === "requester" ? "requester" : "manager"];
      const next =
        f.cause === "saves_failing" && f.unpushable ? undefined : NEXT[f.cause];
      const work = f.work.map((kind) => WORK[kind]);
      return {
        title: ENDED[f.cause],
        lines: [
          ...sessionLine(f.session),
          [LABEL.agent, f.agent],
          ...(sees || f.as === "requester"
            ? []
            : [[LABEL.time, { at: f.at }] as const]),
          ...(work.length === 0
            ? []
            : [
                [
                  LABEL.work,
                  say(
                    work.map((text) => text.ko).join(", "),
                    work.map((text) => text.en).join(", "),
                    work.map((text) => text.ja).join("、"),
                  ),
                ] as const,
              ]),
        ],
        note: sentences(what, sees ? next : hidden),
        links: (sees ? f.urls : []).map((url) => ({
          label: say("GitHub에서 확인", "Check on GitHub", "GitHub で確認"),
          url,
        })),
        open: openSession(f.session),
        // An owner who cannot see the session is not given its id.
        ...((sees || f.as === "requester") && {
          ref: f.session.session.slice(0, 8),
        }),
      };
    },
  }),

  work_finished: notice<{ agent: NoticeAgent; url: string }>()({
    to: "self",
    app: "agent",
    old: ["emoji.finished"],
    about: say(
      "🔔을 붙인 일이 끝남",
      "Work you put 🔔 on finishes",
      "🔔 を付けた作業が終わった",
    ),
    web: "none",
    view: ({ agent, url }) => ({
      title: agent.name
        ? say(
            "{agent} 에이전트가 부탁한 일을 마쳤습니다",
            "{agent} finished what you asked for",
            "{agent} が依頼された作業を終えました",
          )
        : say(
            "에이전트가 부탁한 일을 마쳤습니다",
            "An agent finished what you asked for",
            "エージェントが依頼された作業を終えました",
          ),
      named: { agent },
      lines: [],
      links: [{ label: say("결과 보기", "See the result", "結果を見る"), url }],
      // What it opens is the post in Slack.
      open: null,
    }),
  }),
} as const;
