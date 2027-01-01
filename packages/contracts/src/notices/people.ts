import {
  type NoticeAgent,
  type NoticePerson,
  type NoticeText,
  notice,
  say,
} from "./definition.ts";
import { ASK, counted, LABEL, listed, OPERATOR } from "./words.ts";

const MEMBERS = {
  label: say("멤버 열기", "Open members", "メンバーを開く"),
  path: "/members",
};

/** The names of the agents the reader may see. */
export const agentNames = (agents: readonly NoticeAgent[]): string[] =>
  agents.flatMap(({ name }) => (name ? [name] : []));

/** The line and what is left to do of agents that have no manager still. */
export const managerless = (agents: readonly NoticeAgent[]) => {
  const [first] = agentNames(agents);
  return first === undefined
    ? undefined
    : say(
        `${first}의 관리자 정하기`,
        `Choose a manager for ${first}`,
        `${first}の管理者を決める`,
      );
};

export const CHECK_LEFT = say(
  "떠난 사람인지 확인하기",
  "Check whether they left",
  "退職したか確認する",
);

const SLACK_OFF = {
  line: say(
    "Slack 계정이 비활성화됨",
    "Slack account deactivated",
    "Slack アカウントが無効化された",
  ),
  row: say(
    "Slack 계정이 비활성화됨",
    "Slack account deactivated",
    "Slack アカウントが無効",
  ),
};

type OwnerAdded = {
  person: NoticePerson;
  /** Null for the server's operator. */
  by: NoticePerson | null;
  /** `own_invite`: the reader invited them. `you`: the reader is the owner. */
  via: "role_change" | "invite" | "own_invite";
  you: boolean;
};

const addedNote = ({ by, via }: OwnerAdded): NoticeText => {
  if (by === null) return ASK.operator;
  switch (via) {
    case "own_invite":
      return say(
        "직접 초대하지 않았다면 바로 다른 오너에게 알리세요.",
        "If you didn't send this invite, tell another owner right away.",
        "招待した覚えがない場合は、すぐに別のオーナーに知らせてください。",
      );
    case "invite":
      return ASK.invited;
    case "role_change":
      return ASK.added;
  }
};

const addedFact = ({ by, you }: OwnerAdded): NoticeText => {
  if (by === null) {
    return say(
      "서버 운영자가 추가",
      "Added by the server's operator",
      "サーバーの運用者が追加",
    );
  }
  if (you) return say("나를 추가", "Added you", "自分を追加");
  const name = by.name ?? "";
  return say(`${name} 님이 추가`, `Added by ${name}`, `${name}さんが追加`);
};

/** Why an owner was not disabled, and what to do about them. */
const blockedNote = (primaryOwner: boolean): NoticeText =>
  say(
    `${primaryOwner ? "프라이머리 오너라서 비활성화하지 않고 로그인과 개인 API 키만 막았습니다." : "이 사람이 없으면 워크스페이스를 관리할 수 없게 되어 비활성화하지 않고, 로그인과 개인 API 키만 막았습니다."} 오너 역할은 그대로입니다. 회사를 떠난 사람이라면 서버 운영자에게 다른 오너를 프라이머리 오너로 지정해 달라고 하세요. 로그인할 수 있는 다른 오너가 자리를 이어받으면 비활성화됩니다. 계속 일하는 사람이라면 멤버 화면에서 막은 것을 풀 수 있습니다.`,
    `${primaryOwner ? "They are the primary owner" : "The workspace could not be managed without them"}, so they were not disabled: only their login and personal API keys are blocked. They are still an owner. If they left the company, ask the server operator to name another owner as the primary owner. Once another owner who can log in takes their place, they are disabled. If they still work with you, you can lift the block on the members screen.`,
    `${primaryOwner ? "プライマリーオーナーのため" : "この人がいないとワークスペースを管理できなくなるため"}、無効化はせず、ログインと個人の API キーだけを停止しました。オーナーのロールはそのままです。退職した人であれば、サーバーの運用者に、ほかのオーナーをプライマリーオーナーに指定するよう依頼してください。ログインできるほかのオーナーが引き継ぐと、この人は無効化されます。引き続き働く人であれば、メンバー画面で停止を解除できます。`,
  );

export const PEOPLE_NOTICES = {
  owner_added: notice<OwnerAdded>()({
    to: "owner",
    app: "werft",
    old: ["admin_added"],
    about: say("새 오너가 생김", "Somebody becomes an owner", "オーナーの追加"),
    web: "tab",
    band: true,
    view: (f) => ({
      icon: "user-round-plus",
      title: f.you
        ? say(
            "오너가 되었습니다",
            "You are now an owner",
            "オーナーになりました",
          )
        : say(
            "{person} 님이 오너가 되었습니다",
            "{person} is now an owner",
            "{person}さんがオーナーになりました",
          ),
      ...(!f.you && { named: { person: f.person } }),
      lines: [
        [
          f.via === "role_change" ? LABEL.addedBy : LABEL.invitedBy,
          f.by ?? OPERATOR,
        ],
      ],
      note: addedNote(f),
      open: MEMBERS,
      row: {
        short: f.you
          ? say("내가 오너가 됨", "You are an owner", "自分がオーナーに")
          : say("오너 추가", "Owner added", "オーナーの追加"),
        who: f.you ? f.by : f.person,
        fact: addedFact(f),
      },
    }),
  }),

  primary_owner_received: notice<{
    /** Null where nobody was before. */
    from: NoticePerson | null;
    /** The server's operator changed it. */
    by_operator: boolean;
    /** Conversations waiting to be deleted, counted as it is sent or opened. */
    deletions?: number;
    /** The reader is the primary owner now, looked at as it is opened. */
    still?: boolean;
  }>()({
    to: "self",
    app: "werft",
    old: ["primary_owner_received"],
    about: say(
      "내가 프라이머리 오너가 됨",
      "You become the primary owner",
      "自分がプライマリーオーナーになった",
    ),
    web: "tab",
    band: (f) => f.still === true,
    view(f) {
      const handed = !f.by_operator && f.from !== null;
      return {
        icon: "crown",
        title: handed
          ? say(
              "{from} 님이 프라이머리 오너를 나에게 넘겼습니다",
              "{from} made you the primary owner",
              "{from}さんからプライマリーオーナーを引き継ぎました",
            )
          : say(
              "프라이머리 오너가 되었습니다",
              "You are now the primary owner",
              "プライマリーオーナーになりました",
            ),
        ...(handed && f.from && { named: { from: f.from } }),
        lines: [
          ...(f.by_operator && f.from ? [[LABEL.before, f.from] as const] : []),
          ...(f.by_operator ? [[LABEL.changedBy, OPERATOR] as const] : []),
          ...(f.deletions
            ? [[LABEL.deletions, counted(f.deletions)] as const]
            : []),
        ],
        open: {
          label: say(
            "워크스페이스 설정 열기",
            "Open workspace settings",
            "ワークスペース設定を開く",
          ),
          path: "/settings/workspace",
        },
        row: {
          short: say(
            "프라이머리 오너가 됨",
            "You are the primary owner",
            "プライマリーオーナーに就任",
          ),
          who: f.from,
          fact: f.by_operator
            ? say(
                "서버 운영자가 바꿈",
                "By the server's operator",
                "サーバーの運用者が変更",
              )
            : say("나에게 넘김", "Handed over to you", "自分に譲渡"),
        },
      };
    },
  }),

  primary_owner_given: notice<{
    to: NoticePerson;
    by_operator: boolean;
    /** The reader is the primary owner now, looked at as it is opened. */
    still?: boolean;
  }>()({
    to: "self",
    app: "werft",
    old: ["primary_owner_given"],
    about: say(
      "내가 맡던 프라이머리 오너가 다른 사람으로 바뀜",
      "The primary owner role moves from you to somebody else",
      "自分のプライマリーオーナーが別の人に変わった",
    ),
    web: "tab",
    band: (f) => f.still === false,
    first: true,
    view: (f) => ({
      icon: "crown",
      title: f.by_operator
        ? say(
            "프라이머리 오너가 {to} 님으로 바뀌었습니다",
            "{to} is now the primary owner",
            "プライマリーオーナーが{to}さんに変わりました",
          )
        : say(
            "{to} 님에게 프라이머리 오너를 넘겼습니다",
            "You made {to} the primary owner",
            "{to}さんにプライマリーオーナーを譲渡しました",
          ),
      named: { to: f.to },
      lines: f.by_operator ? [[LABEL.changedBy, OPERATOR]] : [],
      note: f.by_operator ? ASK.operator : ASK.tellOwner,
      open: MEMBERS,
      row: {
        short: say(
          "프라이머리 오너 바뀜",
          "Primary owner changed",
          "プライマリーオーナーの変更",
        ),
        who: f.to,
        fact: f.by_operator
          ? say(
              "서버 운영자가 바꿈",
              "By the server's operator",
              "サーバーの運用者が変更",
            )
          : say("내가 넘김", "Handed over by you", "自分が譲渡"),
      },
    }),
  }),

  member_access_ended: notice<
    { person: NoticePerson } & (
      | {
          how: "disabled";
          /** Those the change left with no manager. */
          agents: NoticeAgent[];
          /** Those of them that have none still; absent where not looked up. */
          waiting?: NoticeAgent[];
          invites: number;
        }
      | {
          how: "blocked";
          /** Only as they are that: another owner can sign in. */
          primary_owner?: true;
          /** Their sign-in is still blocked. */
          waiting?: boolean;
        }
      | { how: "still_in" }
    )
  >()({
    to: "owner",
    app: "werft",
    old: ["member_access_ended"],
    about: say(
      "멤버의 Slack 계정이 비활성화되어 Werft 계정이나 로그인이 막힘",
      "A member's Slack account is deactivated, which ends their access to Werft",
      "メンバーの Slack アカウントが無効化され、Werft のアカウントやログインが停止した",
    ),
    web: "tab",
    view(f) {
      const named = { person: f.person };
      switch (f.how) {
        case "disabled": {
          const agents = agentNames(f.agents);
          const todo = managerless(f.waiting ?? []);
          return {
            icon: "user-round-x",
            title: say(
              "{person} 님의 Werft 계정이 비활성화되었습니다",
              "{person}'s Werft account was disabled",
              "{person}さんの Werft アカウントが無効化されました",
            ),
            named,
            lines: [
              [LABEL.reason, SLACK_OFF.line],
              [
                LABEL.stopped,
                say(
                  "로그인, 개인 API 키와 연결, 하던 일",
                  "Sign-in, personal API keys and connections, running work",
                  "ログイン、個人の API キーと接続、実行中の作業",
                ),
              ],
              ...(agents.length > 0
                ? [[LABEL.agentsLeft, listed(agents)] as const]
                : []),
              ...(f.invites > 0
                ? [[LABEL.invites, counted(f.invites)] as const]
                : []),
            ],
            note: say(
              "멤버 화면에서 다시 활성화할 수 있습니다.",
              "You can re-enable them on the members screen.",
              "メンバー画面で再有効化できます。",
            ),
            open: MEMBERS,
            row: {
              short: say(
                "계정 비활성화",
                "Account disabled",
                "アカウントの無効化",
              ),
              who: f.person,
              fact: SLACK_OFF.row,
              ...(todo && { todo }),
            },
          };
        }
        case "blocked":
          return {
            icon: "lock-keyhole",
            title: say(
              "{person} 님의 로그인을 막았습니다",
              "{person} can no longer sign in",
              "{person}さんのログインを停止しました",
            ),
            named,
            lines: [[LABEL.reason, SLACK_OFF.line]],
            note: blockedNote(f.primary_owner === true),
            open: MEMBERS,
            row: {
              short: say("로그인 막음", "Sign-in blocked", "ログインの停止"),
              who: f.person,
              fact: SLACK_OFF.row,
              ...(f.waiting && { todo: CHECK_LEFT }),
            },
          };
        case "still_in":
          return {
            icon: "user-round-minus",
            title: say(
              "{person} 님의 Slack 계정 하나가 비활성화되었습니다",
              "One of {person}'s Slack accounts was deactivated",
              "{person}さんの Slack アカウントの 1 つが無効化されました",
            ),
            named,
            lines: [],
            note: say(
              "다른 Slack 계정이 있어 그대로 두었습니다. 회사를 떠났다면 멤버 화면에서 비활성화하세요.",
              "They have another Slack account, so nothing changed here. If they left, disable them on the members screen.",
              "別の Slack アカウントがあるため、変更していません。退職した場合は、メンバー画面で無効化してください。",
            ),
            open: MEMBERS,
            row: {
              short: say(
                "Slack 계정 비활성화",
                "Slack account deactivated",
                "Slack アカウントの無効化",
              ),
              who: f.person,
              fact: say(
                "Werft 계정은 그대로",
                "Werft account unchanged",
                "Werft アカウントはそのまま",
              ),
            },
          };
      }
    },
  }),
} as const;
