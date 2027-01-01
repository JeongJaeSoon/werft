import { type Apart, COMPANY_SENTENCES } from "./company-words.ts";
import {
  type NoticeAddress,
  type NoticeAgent,
  type NoticeIcon,
  type NoticePerson,
  type NoticeText,
  notice,
  say,
  typed,
} from "./definition.ts";
import { agentNames, CHECK_LEFT, managerless } from "./people.ts";
import { counted, LABEL, listed } from "./words.ts";

// What a sign-in provider's word did to members' access, and what it left
// undecided. The last cases name people by their address here.

/** The facts that are addresses. */
type Addressed = Apart | "unmatched" | "held_off" | "stuck";

type AccountsOff = {
  /** The provider's name. */
  from: string;
  disabled: NoticePerson[];
  /** Only their sign-ins ended: the workspace cannot do without them. */
  blocked: NoticePerson[];
  /** The one of `blocked` who is so only as the primary owner. */
  blocked_primary_owner?: NoticePerson;
  /** The pending invites that ended with those disabled. */
  invites: number;
  /** The agents left with no active manager. */
  agents: NoticeAgent[];
  /** What of it is not done yet, as it is opened. */
  waiting?: { agents: NoticeAgent[]; blocked: boolean };
  /** `stuck`: those who cannot sign in and connect an account. */
} & Record<Addressed, NoticeAddress[]>;

/** One title, and every paragraph told under it. */
type Case = {
  title: NoticeText;
  short: NoticeText;
  icon: NoticeIcon;
  who: readonly string[];
  fact: NoticeText;
  notes: NoticeText[];
};

const namesOf = (people: readonly NoticePerson[]) =>
  people.map(({ name }) => name ?? "");
const mailsOf = (addresses: readonly NoticeAddress[]) =>
  addresses.flatMap(({ mail }) => mail || []);

const each = (
  make: (words: ReturnType<(typeof COMPANY_SENTENCES)["ko"]>) => string,
  from: string,
): NoticeText =>
  say(
    make(COMPANY_SENTENCES.ko(from)),
    make(COMPANY_SENTENCES.en(from)),
    make(COMPANY_SENTENCES.ja(from)),
  );

/** The paragraphs of one case: what to do is another one for the stuck. */
function apart(f: AccountsOff, as: Apart): NoticeText[] {
  const names = [...new Set(mailsOf(f[as]))];
  const stuck = new Set(mailsOf(f.stuck));
  const isStuck = (name: string) => stuck.has(name);
  const can = names.filter((name) => !isStuck(name));
  const cannot = names.filter(isStuck);
  return [
    ...(can.length === 0
      ? []
      : [each((words) => words[as](words.all(can), (todo) => todo), f.from)]),
    ...(cannot.length === 0
      ? []
      : [
          each(
            (words) => words[as](words.all(cannot), () => words.stuck),
            f.from,
          ),
        ]),
  ];
}

const TO_CHECK = say(
  "회사 계정 확인 필요",
  "Company account to check",
  "会社アカウントの確認が必要",
);

const offRow = (from: string) =>
  say(
    `${from} 계정이 비활성화됨`,
    `${from} account deactivated`,
    `${from} アカウントが無効`,
  );

const disabledTitle = (names: readonly string[]): NoticeText =>
  names.length === 1
    ? say(
        "{person} 님의 Werft 계정이 비활성화되었습니다",
        "{person}'s Werft account was disabled",
        "{person}さんの Werft アカウントが無効化されました",
      )
    : say(
        `멤버 ${names.length}명의 Werft 계정이 비활성화되었습니다`,
        `The Werft accounts of ${names.length} members were disabled`,
        `メンバー ${names.length} 人の Werft アカウントが無効化されました`,
      );

/** The one blocked is named in words where the title is not the notice's own. */
const blockedTitle = (names: readonly string[], one: string): NoticeText =>
  names.length === 1
    ? say(
        `${one} 님의 로그인을 막았습니다`,
        `${one} can no longer sign in`,
        `${one}さんのログインを停止しました`,
      )
    : say(
        `오너 ${names.length}명의 로그인을 막았습니다`,
        `${names.length} owners can no longer sign in`,
        `オーナー ${names.length} 人のログインを停止しました`,
      );

/** Those blocked, apart from the one who is so only as the primary owner. */
function blockedNotes(f: AccountsOff): NoticeText[] {
  const primary = f.blocked_primary_owner;
  const at =
    primary === undefined
      ? -1
      : f.blocked.findIndex(({ user, name }) =>
          primary.user === null ? name === primary.name : user === primary.user,
        );
  const others = namesOf(f.blocked.filter((_, index) => index !== at));
  return [
    ...(others.length === 0
      ? []
      : [each((words) => words.blocked(words.all(others)), f.from)]),
    ...(primary === undefined
      ? []
      : [
          each(
            (words) => words.blocked_primary_owner(primary.name ?? ""),
            f.from,
          ),
        ]),
  ];
}

/** The cases that are so, the one that matters most first. */
function casesOf(f: AccountsOff): Case[] {
  const disabled = namesOf(f.disabled);
  const blocked = namesOf(f.blocked);
  const unmatched = mailsOf(f.unmatched);
  const heldOff = mailsOf(f.held_off);
  const cases: Case[] = [
    {
      title: disabledTitle(disabled),
      short: say("계정 비활성화", "Account disabled", "アカウントの無効化"),
      icon: "user-round-x",
      who: disabled,
      fact: offRow(f.from),
      notes:
        disabled.length === 0
          ? []
          : [
              say(
                `되돌리려면 ${f.from}에서 다시 활성화하세요. 그래도 돌아오지 않으면 멤버 화면에서 다시 활성화하세요.`,
                `To undo it, reactivate them in ${f.from}. If they do not come back, re-enable them on the members screen.`,
                `元に戻すには ${f.from} で再有効化してください。それでも戻らない場合は、メンバー画面で再有効化してください。`,
              ),
            ],
    },
    {
      title: blockedTitle(blocked, "{person}"),
      short: say("로그인 막음", "Sign-in blocked", "ログインの停止"),
      icon: "lock-keyhole",
      who: blocked,
      fact: offRow(f.from),
      notes: blockedNotes(f),
    },
    {
      title: say(
        "누구의 계정인지 정하지 못했습니다",
        "Could not tell whose account it is",
        "誰のアカウントか特定できませんでした",
      ),
      short: TO_CHECK,
      icon: "unlink",
      who: [...unmatched, ...heldOff],
      fact: say(
        "누구의 계정인지 모름",
        "Unknown whose account it is",
        "誰のアカウントか不明",
      ),
      notes: [
        ...(unmatched.length === 0
          ? []
          : [each((words) => words.unmatched(words.all(unmatched)), f.from)]),
        ...(heldOff.length === 0
          ? []
          : [each((words) => words.held_off(words.all(heldOff)), f.from)]),
      ],
    },
    {
      title: say(
        "회사 계정과 연결이 끊긴 멤버가 있습니다",
        "Members are no longer linked to their company accounts",
        "会社のアカウントとの対応付けが外れたメンバーがいます",
      ),
      short: TO_CHECK,
      icon: "unlink",
      who: mailsOf([...f.unlinked, ...f.unlinked_off]),
      fact: say(
        "멤버와 연결이 끊김",
        "No longer linked to a member",
        "メンバーとの対応付けが外れた",
      ),
      notes: [...apart(f, "unlinked"), ...apart(f, "unlinked_off")],
    },
    {
      title: say(
        "다른 사람의 계정에 남아 있는 이메일입니다",
        "An email stays with someone else's account",
        "ほかの人のアカウントに残っているメールアドレスです",
      ),
      short: TO_CHECK,
      icon: "unlink",
      who: mailsOf(f.held),
      fact: say(
        "이메일이 다른 사람에게 남아 있음",
        "The email stays with someone else",
        "メールアドレスが別の人に残っている",
      ),
      notes: apart(f, "held"),
    },
    {
      title: say(
        "멤버와 이어 주지 않은 회사 계정이 있습니다",
        "A company account was not linked to a member",
        "メンバーに対応付けていない会社のアカウントがあります",
      ),
      short: TO_CHECK,
      icon: "unlink",
      who: mailsOf([
        ...f.primary_owner,
        ...f.renamed,
        ...f.unnumbered,
        ...f.sign_in_changed,
      ]),
      fact: say(
        "멤버와 연결되지 않음",
        "Not linked to a member",
        "メンバーに対応付いていない",
      ),
      notes: [
        ...apart(f, "primary_owner"),
        ...apart(f, "renamed"),
        ...apart(f, "unnumbered"),
        ...apart(f, "sign_in_changed"),
      ],
    },
  ];
  return cases.filter(({ notes }) => notes.length > 0);
}

/** Paragraphs, each on a line of its own. */
const paragraphs = (notes: readonly NoticeText[]): NoticeText =>
  say(
    notes.map(({ ko }) => ko).join("\n"),
    notes.map(({ en }) => en).join("\n"),
    notes.map(({ ja }) => ja).join("\n"),
  );

/** One name, and how many more. */
function firstOf(names: readonly string[]): NoticeText {
  const [first = "", ...rest] = [...new Set(names)];
  return rest.length === 0
    ? typed(first)
    : say(
        `${first} 외 ${rest.length}명`,
        `${first} and ${rest.length} more`,
        `${first}、ほか ${rest.length} 人`,
      );
}

export const COMPANY_NOTICES = {
  company_accounts_off: notice<AccountsOff>()({
    to: "owner",
    app: "werft",
    old: ["company_accounts_off"],
    about: say(
      "회사 로그인 서비스가 계정을 비활성화했거나, 누구의 계정인지 확인해야 함",
      "Your company's sign-in service deactivates accounts, or it is unclear whose they are",
      "会社のログインサービスがアカウントを無効化した、または誰のアカウントか確認が必要",
    ),
    web: "tab",
    view(f) {
      const [first, ...others] = casesOf(f);
      // A row always has a case; without one, only the members' screen helps.
      const top = first ?? {
        title: TO_CHECK,
        short: TO_CHECK,
        icon: "unlink" as const,
        who: [],
        fact: offRow(f.from),
        notes: [],
      };
      const agents = agentNames(f.agents);
      const [person] = f.disabled.length > 0 ? f.disabled : f.blocked;
      const todo =
        managerless(f.waiting?.agents ?? []) ??
        (f.waiting?.blocked ? CHECK_LEFT : undefined);
      return {
        icon: top.icon,
        title: top.title,
        ...(person && { named: { person } }),
        lines:
          f.disabled.length === 0
            ? []
            : [
                [
                  LABEL.reason,
                  say(
                    `${f.from} 계정이 비활성화됨`,
                    `${f.from} account deactivated`,
                    `${f.from} アカウントが無効化された`,
                  ),
                ],
                ...(f.disabled.length > 1
                  ? [[LABEL.members, listed(namesOf(f.disabled))] as const]
                  : []),
                ...(agents.length > 0
                  ? [[LABEL.agentsLeft, listed(agents)] as const]
                  : []),
                ...(f.invites > 0
                  ? [[LABEL.invites, counted(f.invites)] as const]
                  : []),
              ],
        ...(top.notes.length > 0 && { note: paragraphs(top.notes) }),
        more: others.map(({ title, short, who, notes }) => ({
          title:
            short === TO_CHECK
              ? title
              : blockedTitle(who, who.length === 1 ? (who[0] ?? "") : ""),
          note: paragraphs(notes),
        })),
        open: {
          label: say("멤버 열기", "Open members", "メンバーを開く"),
          path: "/members",
        },
        row: {
          short: top.short,
          who: firstOf(top.who),
          fact: top.fact,
          ...(todo && { todo }),
        },
      };
    },
  }),

  company_accounts_unread: notice<{
    from: string;
    provider: string;
    since: string;
    /** They still are not, as it is opened. */
    waiting?: boolean;
  }>()({
    to: "owner",
    app: "werft",
    old: ["company_accounts_unread"],
    about: say(
      "회사 로그인 서비스의 계정을 확인하지 못함",
      "The accounts of your company's sign-in service can't be checked",
      "会社のログインサービスのアカウントを確認できない",
    ),
    web: "tab",
    view: (f) => ({
      icon: "unplug",
      title: say(
        "{from} 계정을 확인하지 못하고 있습니다",
        "{from} accounts cannot be checked",
        "{from} のアカウントを確認できていません",
      ),
      named: { from: typed(f.from) },
      lines: [[LABEL.unread, { at: f.since }]],
      note: say(
        "다시 연결할 때까지 회사에서 비활성화된 사람이 Werft에서는 비활성화되지 않습니다. 로그인 설정에서 Google 관리자가 다시 연결해야 합니다.",
        "Until it is connected again, people your company turns off are not disabled in Werft. A Google administrator has to reconnect it in the login settings.",
        "接続し直すまで、会社で無効化された人は Werft では無効化されません。ログイン設定で Google 管理者が接続し直す必要があります。",
      ),
      open: {
        label: say(
          "로그인 설정 열기",
          "Open login settings",
          "ログイン設定を開く",
        ),
        path: `/settings/workspace/login/${f.provider}`,
      },
      row: {
        short: say(
          "회사 계정 확인 실패",
          "Company accounts not checked",
          "会社アカウントの確認失敗",
        ),
        who: typed(f.from),
        fact: say(
          "비활성화가 반영되지 않음",
          "Deactivations don't reach Werft",
          "無効化が反映されない",
        ),
        ...(f.waiting && {
          todo: say("다시 연결하기", "Reconnect it", "接続し直す"),
        }),
      },
    }),
  }),
} as const;
