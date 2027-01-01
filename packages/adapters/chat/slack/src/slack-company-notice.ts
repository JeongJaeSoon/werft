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

/** What is told of a member whose account came apart, by their address. */
type Apart =
  | "held"
  | "unlinked"
  | "unlinked_off"
  | "primary_owner"
  | "renamed"
  | "unnumbered"
  | "sign_in_changed";

/**
 * The sentences for whoever is in them; the same address is named once. What
 * to do is `stuck` for those who cannot sign in and connect an account.
 */
const apart = (
  facts: Extract<Company, { kind: "company_accounts_off" }>["facts"],
  all: (names: string[]) => string,
  stuck: string,
  words: Record<Apart, (who: string, or: (todo: string) => string) => string>,
) =>
  (Object.keys(words) as Apart[]).flatMap((as) => {
    const names = [...new Set(facts[as])];
    const isStuck = (name: string) => facts.stuck.includes(name);
    const can = names.filter((name) => !isStuck(name));
    const cannot = names.filter(isStuck);
    return [
      ...(can.length === 0 ? [] : [words[as](all(can), (todo) => todo)]),
      ...(cannot.length === 0 ? [] : [words[as](all(cannot), () => stuck)]),
    ];
  });

/** Those blocked, apart from the one who is so only as the primary owner. */
const blockedIn = (
  facts: Extract<Company, { kind: "company_accounts_off" }>["facts"],
) => {
  const primary = facts.blocked_primary_owner;
  const at = primary === undefined ? -1 : facts.blocked.indexOf(primary);
  return { primary, others: facts.blocked.filter((_, i) => i !== at) };
};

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
    const stuck = `같은 사람이라도 로그인해 ${from} 계정을 연결할 수 있는 다른 수단이 없습니다. 전에 쓰던 방법으로 로그인되지 않으면 멤버 화면에서 다시 활성화해도 들어올 방법이 없습니다. 그때는 비활성 상태에서 이 이메일로 초대하세요. 새 계정으로 시작하고 예전 대화는 보이지 않습니다.`;
    const fresh =
      "새 사람이면 이 이메일로 초대하세요. 새 계정으로 시작합니다. 앞서 쓰던 사람이 활성 상태면 먼저 멤버 화면에서 비활성화하세요.";
    const blocked = blockedIn(facts);
    const handOver =
      "서버 운영자에게 다른 오너를 프라이머리 오너로 지정해 달라고 하세요. 로그인할 수 있는 다른 오너가 자리를 이어받으면 비활성화됩니다.";
    return {
      title:
        facts.disabled.length > 0
          ? "멤버를 비활성화했습니다"
          : facts.blocked.length > 0
            ? "오너의 로그인을 막았습니다"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "누구의 계정인지 정하지 못했습니다"
              : facts.unlinked.length + facts.unlinked_off.length > 0
                ? "회사 계정과 연결이 끊긴 멤버가 있습니다"
                : facts.held.length > 0
                  ? "다른 사람의 계정에 남아 있는 이메일입니다"
                  : "멤버와 이어 주지 않은 회사 계정이 있습니다",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `${from}에서 계정이 비활성화되어 Werft에서도 비활성화했습니다: ${all(facts.disabled)}. 되돌리려면 ${from}에서 다시 활성화하세요. 그래도 돌아오지 않으면 멤버 화면에서 다시 활성화하세요.`,
            ]),
        ...(facts.agents.length === 0
          ? []
          : [`관리자가 없어진 에이전트: ${all(facts.agents)}.`]),
        ...(facts.invites === 0
          ? []
          : [
              `비활성화된 사람이 보낸 초대 ${facts.invites}개가 취소되었습니다.`,
            ]),
        ...(blocked.others.length === 0
          ? []
          : [
              `${from}에서 계정이 비활성화되어 로그인과 개인 API 키만 막았습니다: ${all(blocked.others)}. 이 사람이 없으면 워크스페이스를 관리할 수 없게 되어 오너 역할은 그대로입니다. ${handOver}`,
            ]),
        ...(blocked.primary === undefined
          ? []
          : [
              `${from}에서 계정이 비활성화되었습니다: ${blocked.primary}. 프라이머리 오너라서 비활성화하지 않고 로그인과 개인 API 키만 막았습니다. 오너 역할은 그대로입니다. ${handOver}`,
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
        ...apart(facts, all, stuck, {
          held: (who, or) =>
            `${from}에서 다른 계정이 쓰는 이메일이 앞서 쓰던 사람의 Werft 계정에 남아 있습니다: ${who}. ${fresh} ${or(`같은 사람이면 비활성 상태일 때는 멤버 화면에서 다시 활성화하세요. 새 ${from} 계정은 본인이 전에 쓰던 방법으로 로그인해 내 계정의 로그인 수단에서 연결해야 합니다. 앞의 ${from} 연결이 있으면 먼저 해제해야 합니다.`)}`,
          unlinked: (who, or) =>
            `${from}에서 계정의 번호(externalId)가 바뀌어 멤버와 연결이 끊겼습니다: ${who}. 이제 ${from}에서 이 사람을 비활성화해도 Werft에서는 비활성화되지 않습니다. 회사를 떠난 사람이면 멤버 화면에서 직접 비활성화하세요. ${or(`같은 사람이 그대로 쓰면 본인이 로그인해 내 계정의 로그인 수단에서 ${from} 계정을 연결해야 다시 이어집니다. 앞의 ${from} 연결이 있으면 먼저 해제해야 합니다.`)}`,
          unlinked_off: (who, or) =>
            `${from}에서 계정의 번호(externalId)가 바뀌어, 비활성화된 멤버와 연결이 끊겼습니다: ${who}. 이제 ${from}에서 계정을 활성화해도 저절로 돌아오지 않습니다. ${or(`같은 사람이면 멤버 화면에서 다시 활성화하세요. 그 뒤 본인이 전에 쓰던 방법으로 로그인해 내 계정의 로그인 수단에서 ${from} 계정을 연결하면 이어집니다.`)} 새 사람이면 이 이메일로 초대하세요. 새 계정으로 시작합니다.`,
          primary_owner: (who) =>
            `${from}의 새 계정이 프라이머리 오너의 것인지 알 수 없어 잇지 않았습니다: ${who}. 새 계정으로는 로그인할 수 없고, ${from}에서 새 계정을 비활성화해도 프라이머리 오너의 로그인은 막히지 않습니다. 전에 연결한 로그인 수단은 그대로 쓸 수 있습니다. 프라이머리 오너가 회사를 떠나면 다른 오너에게 프라이머리 오너를 넘긴 뒤 직접 비활성화하세요.`,
          renamed: (who, or) =>
            `${from}에서 계정이 다시 활성화되었지만 이메일이 비활성화되기 전과 달라, 멤버를 그대로 두었습니다: ${who}. ${or("같은 사람이면 멤버 화면에서 다시 활성화하세요. 로그인만 막혀 있으면 로그인 막은 것을 푸세요.")} 새 사람이면 ${from} 계정의 지금 이메일로 초대하세요. 새 계정으로 시작합니다.`,
          unnumbered: (who, or) =>
            `${from}에서 계정의 번호(externalId)를 보내지 않아 같은 사람의 계정인지 알 수 없습니다: ${who}. 그래서 ${from}에서 계정을 다시 활성화해도 멤버가 저절로 돌아오지 않습니다. ${or(`같은 사람이면 ${from} 계정이 활성 상태인지 확인한 뒤, 멤버 화면에서 다시 활성화하세요. 로그인만 막혀 있으면 로그인 막은 것을 푸세요. 그 뒤에도 멤버 화면에 회사 계정과 연결이 끊겼다고 보이면, 본인이 전에 쓰던 방법으로 로그인해 내 계정의 로그인 수단에서 연결해야 합니다.`)} 다음부터 저절로 돌아오게 하려면 ${from}에서 번호를 externalId로 보내도록 설정하세요.`,
          sign_in_changed: (who, or) =>
            `${from}에서 전과 다른 로그인 계정이 이 이메일로 들어오려고 해 막았습니다: ${who}. 멤버를 다시 활성화해도 풀리지 않습니다. ${or(`같은 사람이면 비밀번호 같은 다른 방법으로 로그인해, 내 계정의 로그인 수단에서 앞의 ${from} 연결을 해제하고 다시 연결하세요.`)} ${fresh}`,
        }),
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
    const stuck = `Even if it is the same person, they have no other way to log in and connect their ${from} account. If the way they logged in before no longer works, re-enabling them on the members screen does not let them in either. In that case, invite this email while they are disabled: they start with a new account and do not see their earlier conversations.`;
    const fresh =
      "For a new person, invite this email: they start with a new account. If the person who had it before is active, disable them on the members screen first.";
    const blocked = blockedIn(facts);
    const handOver =
      "Ask the server operator to name another owner as the primary owner. Once another owner who can log in takes their place, they are disabled.";
    return {
      title:
        facts.disabled.length > 0
          ? "Members were disabled"
          : facts.blocked.length > 0
            ? "An owner's login was blocked"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "Could not tell whose account it is"
              : facts.unlinked.length + facts.unlinked_off.length > 0
                ? "Members are no longer linked to their company accounts"
                : facts.held.length > 0
                  ? "An email stays with someone else's account"
                  : "A company account was not linked to a member",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `Their ${from} accounts were deactivated, so Werft disabled them too: ${all(facts.disabled)}. To undo it, reactivate them in ${from}. If they do not come back, re-enable them on the members screen.`,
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
        ...(blocked.others.length === 0
          ? []
          : [
              `Their ${from} accounts were deactivated, and only their login and personal API keys are blocked: ${all(blocked.others)}. The workspace could not be managed without them, so they are still an owner. ${handOver}`,
            ]),
        ...(blocked.primary === undefined
          ? []
          : [
              `Their ${from} account was deactivated: ${blocked.primary}. They are the primary owner, so they were not disabled: only their login and personal API keys are blocked. They are still an owner. ${handOver}`,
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
        ...apart(facts, all, stuck, {
          held: (who, or) =>
            `Another ${from} account now uses an email that stays with the Werft account of the person who had it before: ${who}. ${fresh} ${or(`For the same person, re-enable them on the members screen if they are disabled. They have to connect the new ${from} account themselves: log in the way they did before and open Sign-in methods in My account. An earlier ${from} connection has to be disconnected first.`)}`,
          unlinked: (who, or) =>
            `An account was given another ID (externalId) in ${from} and is no longer linked to its member: ${who}. Deactivating this person in ${from} no longer disables them in Werft. If they left the company, disable them on the members screen. ${or(`If the same person still uses it, they link it again by logging in and connecting their ${from} account under Sign-in methods in My account. An earlier ${from} connection has to be disconnected first.`)}`,
          unlinked_off: (who, or) =>
            `An account was given another ID (externalId) in ${from} and is no longer linked to its disabled member: ${who}. Activating it in ${from} no longer brings them back. ${or(`For the same person, re-enable them on the members screen. They then link it by logging in the way they did before and connecting their ${from} account under Sign-in methods in My account.`)} For a new person, invite this email: they start with a new account.`,
          primary_owner: (who) =>
            `Werft could not tell if a new ${from} account is the primary owner's, so it was not linked: ${who}. Nobody can log in with the new account, and deactivating it in ${from} does not block the primary owner's login. Sign-in methods they connected before still work. If the primary owner leaves the company, hand the role over to another owner, then disable them yourself.`,
          renamed: (who, or) =>
            `An account was activated again in ${from}, but with another email than it had when it was deactivated, so the member stays as they are: ${who}. ${or("For the same person, re-enable them on the members screen, or unblock their login if only that is blocked.")} For a new person, invite the email the ${from} account has now: they start with a new account.`,
          unnumbered: (who, or) =>
            `${from} did not send an ID (externalId) for an account, so Werft cannot tell if it is the same person's: ${who}. That is why activating it again in ${from} does not bring the member back. ${or(`For the same person, check that the ${from} account is active, then re-enable them on the members screen, or unblock their login if only that is blocked. If the members screen still says their company account is not linked, they have to log in the way they did before and connect it under Sign-in methods in My account.`)} To have members come back by themselves from now on, set ${from} to send an ID as externalId.`,
          sign_in_changed: (who, or) =>
            `Another ${from} sign-in account than before tried to log in with this email and was refused: ${who}. Re-enabling the member does not change that. ${or(`If it is the same person, they log in another way, such as with a password, then disconnect ${from} under Sign-in methods in My account and connect it again.`)} ${fresh}`,
        }),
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
    const stuck = `同じ人であっても、ログインして ${from} のアカウントを連携できる別の方法がありません。以前の方法でログインできない場合は、メンバー画面で再有効化しても参加する方法がありません。その場合は、無効な状態のまま、このメールアドレスを招待してください。新しいアカウントで始まり、以前の会話は表示されません。`;
    const fresh =
      "新しい人の場合は、このメールアドレスを招待してください。新しいアカウントで始まります。以前使っていた人が有効な状態であれば、先にメンバー画面で無効化してください。";
    const blocked = blockedIn(facts);
    const handOver =
      "サーバーの運用者に、ほかのオーナーをプライマリーオーナーに指定するよう依頼してください。ログインできるほかのオーナーが引き継ぐと、この人は無効化されます。";
    return {
      title:
        facts.disabled.length > 0
          ? "メンバーを無効化しました"
          : facts.blocked.length > 0
            ? "オーナーのログインを停止しました"
            : facts.unmatched.length + facts.held_off.length > 0
              ? "誰のアカウントか特定できませんでした"
              : facts.unlinked.length + facts.unlinked_off.length > 0
                ? "会社のアカウントとの対応付けが外れたメンバーがいます"
                : facts.held.length > 0
                  ? "ほかの人のアカウントに残っているメールアドレスです"
                  : "メンバーに対応付けていない会社のアカウントがあります",
      body: [
        ...(facts.disabled.length === 0
          ? []
          : [
              `${from} でアカウントが無効化されたため、Werft でも無効化しました: ${all(facts.disabled)}。元に戻すには ${from} で再有効化してください。それでも戻らない場合は、メンバー画面で再有効化してください。`,
            ]),
        ...(facts.agents.length === 0
          ? []
          : [`管理者がいなくなったエージェント: ${all(facts.agents)}。`]),
        ...(facts.invites === 0
          ? []
          : [
              `無効化された人が送った招待 ${facts.invites} 件が取り消されました。`,
            ]),
        ...(blocked.others.length === 0
          ? []
          : [
              `${from} でアカウントが無効化されたため、ログインと個人の API キーだけを停止しました: ${all(blocked.others)}。この人がいないとワークスペースを管理できなくなるため、オーナーのロールはそのままです。${handOver}`,
            ]),
        ...(blocked.primary === undefined
          ? []
          : [
              `${from} でアカウントが無効化されました: ${blocked.primary}。プライマリーオーナーのため、無効化はせず、ログインと個人の API キーだけを停止しました。オーナーのロールはそのままです。${handOver}`,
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
        ...apart(facts, all, stuck, {
          held: (who, or) =>
            `${from} で別のアカウントが使っているメールアドレスが、以前使っていた人の Werft アカウントに残っています: ${who}。${fresh}${or(`同じ人の場合は、無効な状態であればメンバー画面で再有効化してください。新しい ${from} のアカウントは、本人が以前の方法でログインし、アカウント画面のログイン方法で連携する必要があります。以前の ${from} の連携がある場合は、先に解除する必要があります。`)}`,
          unlinked: (who, or) =>
            `${from} でアカウントの番号（externalId）が変わり、メンバーとの対応付けが外れました: ${who}。今後 ${from} でこの人を無効化しても、Werft では無効化されません。退職した人の場合は、メンバー画面で無効化してください。${or(`同じ人が使い続ける場合は、本人がログインし、アカウント画面のログイン方法で ${from} のアカウントを連携すると再び対応付きます。以前の ${from} の連携がある場合は、先に解除する必要があります。`)}`,
          unlinked_off: (who, or) =>
            `${from} でアカウントの番号（externalId）が変わり、無効化されたメンバーとの対応付けが外れました: ${who}。今後 ${from} でアカウントを有効にしても、自動では戻りません。${or(`同じ人の場合は、メンバー画面で再有効化してください。そのあと本人が以前の方法でログインし、アカウント画面のログイン方法で ${from} のアカウントを連携すると対応付きます。`)}新しい人の場合は、このメールアドレスを招待してください。新しいアカウントで始まります。`,
          primary_owner: (who) =>
            `${from} の新しいアカウントがプライマリーオーナーのものか確認できないため、対応付けていません: ${who}。新しいアカウントではログインできず、${from} で新しいアカウントを無効化してもプライマリーオーナーのログインは停止されません。以前に連携したログイン方法はそのまま使えます。プライマリーオーナーが退職する場合は、ほかのオーナーにプライマリーオーナーを引き継いでから、無効化してください。`,
          renamed: (who, or) =>
            `${from} でアカウントが再び有効になりましたが、メールアドレスが無効化される前と違うため、メンバーはそのままにしました: ${who}。${or("同じ人の場合は、メンバー画面で再有効化してください。ログインだけが停止されている場合は、停止を解除してください。")}新しい人の場合は、${from} のアカウントの現在のメールアドレスを招待してください。新しいアカウントで始まります。`,
          unnumbered: (who, or) =>
            `${from} からアカウントの番号（externalId）が送られていないため、同じ人のアカウントか確認できません: ${who}。そのため、${from} でアカウントを再び有効にしても、メンバーは自動では戻りません。${or(`同じ人の場合は、${from} のアカウントが有効か確認してから、メンバー画面で再有効化してください。ログインだけが停止されている場合は、停止を解除してください。そのあともメンバー画面に会社アカウントとの対応付けなしと表示される場合は、本人が以前の方法でログインし、アカウント画面のログイン方法で連携する必要があります。`)}今後自動で戻るようにするには、${from} で番号を externalId として送るよう設定してください。`,
          sign_in_changed: (who, or) =>
            `${from} で以前とは別のログインアカウントがこのメールアドレスでログインしようとしたため、拒否しました: ${who}。メンバーを再有効化しても解消しません。${or(`同じ人の場合は、パスワードなど別の方法でログインし、アカウント画面のログイン方法で以前の ${from} の連携を解除してから、もう一度連携してください。`)}${fresh}`,
        }),
      ].join(""),
      link: "メンバーを開く",
      path: MEMBERS,
    };
  },
};
