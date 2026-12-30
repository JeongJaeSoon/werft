import type { UserLocale } from "@werft-ai/contracts";
import type { MemberNotice } from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of what the owners are told about the accounts of a sign-in
// provider: whom it turned off, what ended, and where to undo it.

type Company = Extract<
  MemberNotice,
  { kind: "company_accounts_off" | "company_accounts_unread" }
>;

/** Names told in one message before the rest are counted. */
const NAMED = 10;

const named = (
  names: string[],
  comma: string,
  rest: (count: number) => string,
) =>
  names.length <= NAMED
    ? names.join(comma)
    : `${names.slice(0, NAMED).join(comma)}${rest(names.length - NAMED)}`;

const MEMBERS = "/members";
const settings = (providerId: string) =>
  `/settings/workspace/login/${providerId}`;

export const COMPANY_WORDS: Readonly<
  Record<UserLocale, (notice: Company) => NoticeWords>
> = {
  ko: ({ kind, facts }) => {
    const from = facts.provider_name;
    if (kind === "company_accounts_unread") {
      return {
        title: `${from} 계정을 확인하지 못하고 있습니다`,
        body: "다시 연결할 때까지 회사에서 비활성화된 사람이 Werft에서는 비활성화되지 않습니다. 로그인 설정에서 Google 관리자가 다시 연결해야 합니다. 확인하지 못한 때: ",
        until: { at: facts.since, after: "부터." },
        link: "로그인 설정 열기",
        path: settings(facts.provider_id),
      };
    }
    const all = (names: string[]) =>
      named(names, ", ", (count) => ` 외 ${count}`);
    return {
      title:
        facts.disabled.length > 0
          ? "멤버를 비활성화했습니다"
          : facts.blocked.length > 0
            ? "오너의 로그인을 막았습니다"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "누구의 계정인지 정하지 못했습니다"
              : "다른 사람의 계정에 남아 있는 이메일입니다",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `${from}에서 계정이 비활성화되어 Werft에서도 비활성화했습니다: ${all(facts.disabled)}. 되돌리려면 ${from}에서 다시 활성화하세요.`,
            ]),
        ...(facts.agents.length === 0
          ? []
          : [`관리자가 없어진 에이전트: ${all(facts.agents)}.`]),
        ...(facts.invites === 0
          ? []
          : [
              `비활성화된 사람이 보낸 초대 ${facts.invites}개가 취소되었습니다.`,
            ]),
        ...(facts.blocked.length === 0
          ? []
          : [
              `${from}에서 계정이 비활성화되어 로그인과 개인 API 키만 막았습니다: ${all(facts.blocked)}. 이 사람이 없으면 워크스페이스를 관리할 수 없게 되어 오너 역할은 그대로입니다. 서버 운영자에게 다른 오너를 프라이머리 오너로 지정해 달라고 하세요. 로그인할 수 있는 다른 오너가 자리를 이어받으면 비활성화됩니다.`,
            ]),
        ...(facts.unmatched.length === 0
          ? []
          : [
              `여러 멤버의 이메일이 한 ${from} 계정에 함께 등록되어 있어 누구의 계정인지 정하지 못했습니다: ${all(facts.unmatched)}. 이 계정이 비활성화되어도 Werft에서는 아무도 비활성화하지 않습니다. 회사를 떠난 사람은 멤버 화면에서 직접 비활성화하세요.`,
            ]),
        ...(facts.held_off.length === 0
          ? []
          : [
              `${from}에서 비활성화된 계정의 이메일을 쓰는 멤버가 있지만, 같은 사람인지 알 수 없어 아무도 비활성화하지 않았습니다: ${all(facts.held_off)}. 그 멤버와 이어진 계정이 따로 있거나, 이어져 있던 계정이 삭제되었습니다. 같은 사람이 회사를 떠났다면 멤버 화면에서 직접 비활성화하세요.`,
            ]),
        ...(facts.held.length === 0
          ? []
          : [
              `${from}에서 다른 계정이 쓰는 이메일이 앞서 쓰던 사람의 Werft 계정에 남아 있습니다: ${all(facts.held)}. 새 사람은 이 주소로 들어올 수 없습니다. 새 사람이면 회사에서 다른 주소를 받아 그 주소로 초대하세요. 같은 사람이면 멤버 화면에서 앞의 계정을 다시 활성화하세요. 활성 상태이면 비활성화한 뒤 다시 활성화하세요.`,
            ]),
      ].join(" "),
      link: "멤버 열기",
      path: MEMBERS,
    };
  },
  en: ({ kind, facts }) => {
    const from = facts.provider_name;
    if (kind === "company_accounts_unread") {
      return {
        title: `${from} accounts cannot be checked`,
        body: "Until it is connected again, people your company turns off are not disabled in Werft. A Google administrator has to reconnect it in the login settings. Not checked since ",
        until: { at: facts.since, after: "." },
        link: "Open login settings",
        path: settings(facts.provider_id),
      };
    }
    const all = (names: string[]) =>
      named(names, ", ", (count) => ` and ${count} more`);
    return {
      title:
        facts.disabled.length > 0
          ? "Members were disabled"
          : facts.blocked.length > 0
            ? "An owner's login was blocked"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "Could not tell whose account it is"
              : "An email stays with someone else's account",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `Their ${from} accounts were deactivated, so Werft disabled them too: ${all(facts.disabled)}. To undo it, reactivate them in ${from}.`,
            ]),
        ...(facts.agents.length === 0
          ? []
          : [`Agents left without a manager: ${all(facts.agents)}.`]),
        ...(facts.invites === 0
          ? []
          : [
              facts.invites === 1
                ? "1 invite they sent was canceled."
                : `${facts.invites} invites they sent were canceled.`,
            ]),
        ...(facts.blocked.length === 0
          ? []
          : [
              `Their ${from} accounts were deactivated, and only their login and personal API keys are blocked: ${all(facts.blocked)}. The workspace could not be managed without them, so they are still an owner. Ask the server operator to name another owner as the primary owner. Once another owner who can log in takes their place, they are disabled.`,
            ]),
        ...(facts.unmatched.length === 0
          ? []
          : [
              `One ${from} account has the emails of several members, so Werft could not tell whose it is: ${all(facts.unmatched)}. Nobody is disabled in Werft when this account is deactivated. Disable whoever left the company on the members screen.`,
            ]),
        ...(facts.held_off.length === 0
          ? []
          : [
              `A member has the email of an account that was deactivated in ${from}, but Werft could not tell if it is the same person, so nobody was disabled: ${all(facts.held_off)}. That member has another account there, or the one they had was deleted. If the same person left the company, disable them on the members screen.`,
            ]),
        ...(facts.held.length === 0
          ? []
          : [
              `Another ${from} account now uses an email that stays with the Werft account of the person who had it before: ${all(facts.held)}. A new person cannot join with this address. For a new person, get them another address at your company and invite that one. For the same person, turn the earlier account back on in the members screen; if it is on, disable it first.`,
            ]),
      ].join(" "),
      link: "Open members",
      path: MEMBERS,
    };
  },
  ja: ({ kind, facts }) => {
    const from = facts.provider_name;
    if (kind === "company_accounts_unread") {
      return {
        title: `${from} のアカウントを確認できていません`,
        body: "接続し直すまで、会社で無効化された人は Werft では無効化されません。ログイン設定で Google 管理者が接続し直す必要があります。確認できなくなった日時: ",
        until: { at: facts.since, after: "。" },
        link: "ログイン設定を開く",
        path: settings(facts.provider_id),
      };
    }
    const all = (names: string[]) =>
      named(names, "、", (count) => `、ほか ${count}`);
    return {
      title:
        facts.disabled.length > 0
          ? "メンバーを無効化しました"
          : facts.blocked.length > 0
            ? "オーナーのログインを停止しました"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "誰のアカウントか特定できませんでした"
              : "ほかの人のアカウントに残っているメールアドレスです",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `${from} でアカウントが無効化されたため、Werft でも無効化しました: ${all(facts.disabled)}。元に戻すには ${from} で再有効化してください。`,
            ]),
        ...(facts.agents.length === 0
          ? []
          : [`管理者がいなくなったエージェント: ${all(facts.agents)}。`]),
        ...(facts.invites === 0
          ? []
          : [
              `無効化された人が送った招待 ${facts.invites} 件が取り消されました。`,
            ]),
        ...(facts.blocked.length === 0
          ? []
          : [
              `${from} でアカウントが無効化されたため、ログインと個人の API キーだけを停止しました: ${all(facts.blocked)}。この人がいないとワークスペースを管理できなくなるため、オーナーのロールはそのままです。サーバーの運用者に、ほかのオーナーをプライマリーオーナーに指定するよう依頼してください。ログインできるほかのオーナーが引き継ぐと、この人は無効化されます。`,
            ]),
        ...(facts.unmatched.length === 0
          ? []
          : [
              `複数のメンバーのメールアドレスが 1 つの ${from} アカウントに登録されているため、誰のアカウントか特定できませんでした: ${all(facts.unmatched)}。このアカウントが無効化されても、Werft では誰も無効化しません。退職した人はメンバー画面で無効化してください。`,
            ]),
        ...(facts.held_off.length === 0
          ? []
          : [
              `${from} で無効化されたアカウントのメールアドレスを使うメンバーがいますが、同じ人か確認できないため、誰も無効化していません: ${all(facts.held_off)}。そのメンバーに対応付いたアカウントが別にあるか、対応付いていたアカウントが削除されています。同じ人が退職した場合は、メンバー画面で無効化してください。`,
            ]),
        ...(facts.held.length === 0
          ? []
          : [
              `${from} で別のアカウントが使っているメールアドレスが、以前使っていた人の Werft アカウントに残っています: ${all(facts.held)}。新しい人は、このアドレスでは参加できません。新しい人の場合は、会社で別のアドレスを発行し、そのアドレスを招待してください。同じ人の場合は、メンバー画面で以前のアカウントを再有効化してください。有効な状態であれば、いったん無効化してから再有効化してください。`,
            ]),
      ].join(""),
      link: "メンバーを開く",
      path: MEMBERS,
    };
  },
};
