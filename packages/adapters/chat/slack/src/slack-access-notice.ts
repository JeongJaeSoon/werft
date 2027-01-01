import type { UserLocale } from "@werft-ai/contracts";
import type { MemberNotice } from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of what the owners are told when Slack turned a member's
// account off: who, what ended, and where to turn it on again.

type Facts = Extract<MemberNotice, { kind: "member_access_ended" }>["facts"];

const PATH = "/members";

export const ACCESS_WORDS: Readonly<
  Record<UserLocale, (facts: Facts) => NoticeWords>
> = {
  ko: (facts) => {
    const name = facts.member_name;
    const why = `Slack에서 ${name} 님의 계정이 비활성화되었습니다.`;
    const link = { link: "멤버 열기", path: PATH };
    switch (facts.how) {
      case "disabled":
        return {
          title: "멤버를 비활성화했습니다",
          body: [
            why,
            "그래서 Werft에서도 비활성화했습니다. 웹 로그인과 개인 API 키, 개인 연결이 끊기고 돌던 턴이 멈췄습니다.",
            ...(facts.agents.length === 0
              ? []
              : [`관리자가 없어진 에이전트: ${facts.agents.join(", ")}.`]),
            ...(facts.invites === 0
              ? []
              : [`이 사람이 보낸 초대 ${facts.invites}개가 취소되었습니다.`]),
            "멤버 화면에서 다시 활성화할 수 있습니다.",
          ].join(" "),
          ...link,
        };
      case "blocked":
        return {
          title: "오너의 로그인을 막았습니다",
          body: `${why} ${facts.primary_owner ? "프라이머리 오너라서 비활성화하지 않고 로그인과 개인 API 키만 막았습니다." : "이 사람이 없으면 워크스페이스를 관리할 수 없게 되어 비활성화하지 않고, 로그인과 개인 API 키만 막았습니다."} 오너 역할은 그대로입니다. 회사를 떠난 사람이라면 서버 운영자에게 다른 오너를 프라이머리 오너로 지정해 달라고 하세요. 로그인할 수 있는 다른 오너가 자리를 이어받으면 비활성화됩니다. 계속 일하는 사람이라면 멤버 화면에서 막은 것을 풀 수 있습니다.`,
          ...link,
        };
      case "still_in":
        return {
          title: "멤버의 Slack 계정 하나가 비활성화되었습니다",
          body: `${why} 연결한 다른 Slack 계정이 살아 있어 Werft에서는 아무것도 바꾸지 않았습니다. 회사를 떠난 사람이라면 멤버 화면에서 비활성화하세요.`,
          ...link,
        };
    }
  },
  en: (facts) => {
    const name = facts.member_name;
    const why = `${name}'s Slack account was deactivated.`;
    const link = { link: "Open members", path: PATH };
    switch (facts.how) {
      case "disabled":
        return {
          title: "A member was disabled",
          body: [
            why,
            "So Werft disabled them too. Their web logins, personal API keys and personal connections ended, and their running turns stopped.",
            ...(facts.agents.length === 0
              ? []
              : [`Agents left without a manager: ${facts.agents.join(", ")}.`]),
            ...(facts.invites === 0
              ? []
              : [
                  facts.invites === 1
                    ? "1 invite they sent was canceled."
                    : `${facts.invites} invites they sent were canceled.`,
                ]),
            "You can re-enable them on the members screen.",
          ].join(" "),
          ...link,
        };
      case "blocked":
        return {
          title: "An owner's login was blocked",
          body: `${why} ${facts.primary_owner ? "They are the primary owner" : "The workspace could not be managed without them"}, so they were not disabled: only their login and personal API keys are blocked. They are still an owner. If they left the company, ask the server operator to name another owner as the primary owner. Once another owner who can log in takes their place, they are disabled. If they still work with you, you can lift the block on the members screen.`,
          ...link,
        };
      case "still_in":
        return {
          title: "One of a member's Slack accounts was deactivated",
          body: `${why} Another Slack account they connected is still active, so nothing changed in Werft. If they left the company, disable them on the members screen.`,
          ...link,
        };
    }
  },
  ja: (facts) => {
    const name = facts.member_name;
    const why = `Slack で${name} さんのアカウントが無効化されました。`;
    const link = { link: "メンバーを開く", path: PATH };
    switch (facts.how) {
      case "disabled":
        return {
          title: "メンバーを無効化しました",
          body: [
            why,
            "そのため Werft でも無効化しました。Web ログイン、個人の API キー、個人の接続が切れ、実行中のターンが停止しました。",
            ...(facts.agents.length === 0
              ? []
              : [
                  `管理者がいなくなったエージェント: ${facts.agents.join("、")}。`,
                ]),
            ...(facts.invites === 0
              ? []
              : [`この人が送った招待 ${facts.invites} 件が取り消されました。`]),
            "メンバー画面で再有効化できます。",
          ].join(""),
          ...link,
        };
      case "blocked":
        return {
          title: "オーナーのログインを停止しました",
          body: `${why}${facts.primary_owner ? "プライマリーオーナーのため" : "この人がいないとワークスペースを管理できなくなるため"}、無効化はせず、ログインと個人の API キーだけを停止しました。オーナーのロールはそのままです。退職した人であれば、サーバーの運用者に、ほかのオーナーをプライマリーオーナーに指定するよう依頼してください。ログインできるほかのオーナーが引き継ぐと、この人は無効化されます。引き続き働く人であれば、メンバー画面で停止を解除できます。`,
          ...link,
        };
      case "still_in":
        return {
          title: "メンバーの Slack アカウントの 1 つが無効化されました",
          body: `${why}連携しているほかの Slack アカウントが有効なため、Werft では何も変更していません。退職した人であれば、メンバー画面で無効化してください。`,
          ...link,
        };
    }
  },
};
