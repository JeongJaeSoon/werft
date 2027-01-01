import { describe, expect, test } from "bun:test";
import type { UserLocale } from "@werft-ai/contracts";
import type {
  MemberNotice,
  MemberNoticeClaim,
  MemberNoticeOver,
  MemberNoticeSettle,
} from "@werft-ai/platform";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import {
  createSlackLastNotice,
  createSlackMemberNotices,
  slackMemberNoticeMessage,
  slackMemberNoticeOverMessage,
  slackMemberNoticeSettle,
} from "./slack-member-notice.ts";

const CONSOLE = "https://werft.example.invalid";
const KEY: MemberNotice = {
  kind: "api_key_revoked",
  facts: { key_name: "deploy script" },
};
const RECEIVED: MemberNotice = {
  kind: "primary_owner_received",
  facts: { from_name: "Park" },
};
const GIVEN: MemberNotice = {
  kind: "primary_owner_given",
  facts: { to_name: "Kim", by: "self" },
};
const HAD = {
  agent_id: "a1",
  agent_name: "문서",
  place: "thread",
  short_id: "0a1b2c3d",
} as const;
const SCHEDULED = {
  kind: "conversation_deletion_scheduled",
  facts: {
    ...HAD,
    hidden_id: "h1",
    booker_name: "Park",
    requester_name: null,
    reason: "personal_data",
    reason_written: false,
    delete_after: "2026-12-25T00:00:00.000Z",
  },
} as const satisfies MemberNotice;
const DELETING: MemberNotice = {
  kind: "conversation_deletion_scheduled_yours",
  facts: { ...HAD, delete_after: SCHEDULED.facts.delete_after },
};
const LINKED: MemberNotice = {
  kind: "login_method_linked",
  facts: { method: "Google" },
};
const UNLINKED: MemberNotice = {
  kind: "login_method_unlinked",
  facts: { method: null },
};
const ADDED: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: "지수", via: "role_change" },
};
const INVITED: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: "지수", via: "invite" },
};
const OWN_INVITE: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: "지수", via: "own_invite" },
};
const RECOVERED: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: null, via: "operator" },
};
const YOU_ADDED: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: "지수", via: "you_by_role_change" },
};
const YOU_RECOVERED: MemberNotice = {
  kind: "admin_added",
  facts: { owner_name: "민호", by_name: null, via: "you_by_operator" },
};
const FOUND: MemberNotice = {
  kind: "malicious_package_found",
  facts: { name: "foo-utils", version: "1.0.6" },
};
const TAKEN: MemberNotice = { ...FOUND, kind: "malicious_package_taken" };
const NO_ACCOUNTS: Extract<
  MemberNotice,
  { kind: "company_accounts_off" }
>["facts"] = {
  provider_id: "p-1",
  provider_name: "Hanbit SSO",
  disabled: [],
  blocked: [],
  unmatched: [],
  held: [],
  held_off: [],
  unlinked: [],
  unlinked_off: [],
  primary_owner: [],
  renamed: [],
  unnumbered: [],
  sign_in_changed: [],
  stuck: [],
  invites: 0,
  agents: [],
};

const message = (
  notice: MemberNotice,
  locale: "ko" | "en" | "ja" = "en",
  workspaceName = "Acme",
) => slackMemberNoticeMessage({ ...notice, locale, workspaceName }, CONSOLE);

const answer = (over: Partial<SlackSendResponse>): SlackSendResponse => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "1.0" },
  ...over,
});
const refusal = (error: string) => answer({ body: { ok: false, error } });

describe("what a notice says", () => {
  test.each([
    [
      KEY,
      "ko",
      "API 키가 폐기되었습니다\n오너가 회원님의 API 키(“deploy script”)를 폐기했습니다. 이 키를 쓰던 프로그램은 더 이상 Werft에 접속할 수 없습니다. 까닭은 콘솔에서 볼 수 있습니다.",
    ],
    [
      KEY,
      "en",
      "Your API key was revoked\nAn owner revoked your API key “deploy script”. Programs that used it can no longer reach Werft. The reason is in the console.",
    ],
    [
      KEY,
      "ja",
      "API キーが失効しました\nオーナーがあなたの API キー「deploy script」を失効しました。このキーを使っていたプログラムは Werft に接続できません。理由はコンソールで確認できます。",
    ],
    [
      { ...KEY, facts: { key_name: null } },
      "ko",
      "API 키가 폐기되었습니다\n오너가 회원님의 API 키를 폐기했습니다. 이 키를 쓰던 프로그램은 더 이상 Werft에 접속할 수 없습니다. 까닭은 콘솔에서 볼 수 있습니다.",
    ],
    [
      { ...KEY, facts: { key_name: null } },
      "en",
      "Your API key was revoked\nAn owner revoked your API key. Programs that used it can no longer reach Werft. The reason is in the console.",
    ],
    [
      { ...KEY, facts: { key_name: null } },
      "ja",
      "API キーが失効しました\nオーナーがあなたの API キーを失効しました。このキーを使っていたプログラムは Werft に接続できません。理由はコンソールで確認できます。",
    ],
    [
      { kind: "slack_apps_to_approve", facts: { count: 3 } },
      "ko",
      "승인할 Slack 앱이 있습니다\n새 버전의 Werft에 Slack 권한이 더 필요합니다. 회원님이 승인할 앱은 3개입니다. 승인하기 전에는 새 기능만 꺼져 있고 나머지는 그대로 움직입니다.",
    ],
    [
      { kind: "slack_apps_to_approve", facts: { count: 3 } },
      "en",
      "Slack apps are waiting for your approval\nThe new version of Werft needs more Slack permissions. You have 3 apps to approve. Until then, only the new features are off and everything else keeps working.",
    ],
    [
      { kind: "slack_apps_to_approve", facts: { count: 1 } },
      "en",
      "A Slack app is waiting for your approval\nThe new version of Werft needs more Slack permissions. You have 1 app to approve. Until then, only the new features are off and everything else keeps working.",
    ],
    [
      { kind: "slack_apps_to_approve", facts: { count: 3 } },
      "ja",
      "承認待ちの Slack アプリがあります\n新しいバージョンの Werft には Slack の権限の追加が必要です。あなたが承認するアプリは 3 個です。承認するまでは新機能だけがオフになり、ほかはそのまま動作します。",
    ],
    [
      { kind: "test", facts: {} },
      "ko",
      "시험 알림입니다\n보안 알림이 이렇게 도착합니다. 하실 일은 없습니다.",
    ],
    [
      { kind: "test", facts: {} },
      "en",
      "This is a test notice\nSecurity notices arrive like this. There is nothing to do.",
    ],
    [
      { kind: "test", facts: {} },
      "ja",
      "テスト通知です\nセキュリティ通知はこのように届きます。必要な操作はありません。",
    ],
    [
      RECEIVED,
      "ko",
      "프라이머리 오너가 되었습니다\nPark 님이 Acme의 프라이머리 오너를 회원님에게 넘겼습니다. 할 수 있는 일은 콘솔에서 볼 수 있습니다.",
    ],
    [
      GIVEN,
      "en",
      "You transferred the primary owner role\nYour account transferred the primary owner role of Acme to Kim. If this wasn't you, tell a workspace owner right away.",
    ],
    [
      { ...RECEIVED, facts: { from_name: null } },
      "en",
      "You are now the primary owner\nThe server's operator made you the primary owner of Acme. The console shows what you can do.",
    ],
    [
      { ...GIVEN, facts: { to_name: "Kim", by: "operator" } },
      "ja",
      "プライマリーオーナーが変わりました\nサーバーの運用者が、AcmeのプライマリーオーナーをあなたからKim さんに変更しました。心当たりがない場合は、ワークスペースオーナーに確認してください。",
    ],
    [
      {
        kind: "conversation_hidden_yours",
        facts: { ...HAD, agent_name: null },
      },
      "ko",
      "대화 하나를 오너가 숨겼습니다\n에이전트와 나눈 스레드 하나를 오너가 숨겼습니다(세션 ID 0a1b2c3d). 이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다. Slack에 쓴 글은 남아 있으니 필요하면 직접 삭제하세요. 다시 보아야 하면 오너에게 세션 ID를 알려 주세요.",
    ],
    [
      { kind: "conversation_hidden_yours", facts: { ...HAD, place: "web" } },
      "en",
      "An owner hid one of your conversations\nAn owner hid a session with 문서 (session ID 0a1b2c3d). You can no longer see it in the console, and the agent no longer reads it. If you need it back, give an owner the session ID.",
    ],
    [
      { kind: "conversation_hidden_yours", facts: { ...HAD, place: "dm" } },
      "ja",
      "会話の 1 つをオーナーが非表示にしました\n문서 との DMの 1 つをオーナーが非表示にしました（セッション ID 0a1b2c3d）。コンソールでは見られなくなり、エージェントも読みません。Slack に書いたメッセージは残っているので、必要なら自分で削除してください。再度見る必要がある場合は、オーナーにセッション ID を伝えてください。",
    ],
    ...(
      [
        [
          "ko",
          "대화 하나를 오너가 삭제합니다\n문서 에이전트와 나눈 DM 하나의 삭제를 오너가 예약했습니다(세션 ID 0a1b2c3d). 이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다. 그대로 두어야 하면 오너에게 세션 ID를 알려 주세요. <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>까지 오너가 취소할 수 있고, 그 뒤에는 되돌릴 수 없습니다.",
        ],
        [
          "en",
          "An owner is deleting one of your conversations\nAn owner scheduled the deletion of a DM with 문서 (session ID 0a1b2c3d). You can no longer see it in the console, and the agent no longer reads it. If it has to stay, give an owner the session ID. An owner can cancel it until <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>; after that it cannot be undone.",
        ],
        [
          "ja",
          "会話の 1 つをオーナーが削除します\n문서 との DMの 1 つの削除をオーナーが予約しました（セッション ID 0a1b2c3d）。コンソールでは見られなくなり、エージェントも読みません。残す必要がある場合は、オーナーにセッション ID を伝えてください。<!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>まではオーナーが取り消せます。その後は元に戻せません。",
        ],
      ] as const
    ).map(
      ([locale, text]) =>
        [
          {
            kind: "conversation_deletion_scheduled_yours",
            facts: {
              ...HAD,
              place: "dm",
              in_slack: false,
              delete_after: SCHEDULED.facts.delete_after,
            },
          },
          locale,
          text,
        ] as [MemberNotice, UserLocale, string],
    ),
    [
      SCHEDULED,
      "ko",
      "대화 삭제가 예약됐습니다\nPark 님이 대화 삭제를 예약했습니다. 문서 에이전트와 나눈 스레드, 세션 ID 0a1b2c3d. 이유: 개인정보가 들어감. <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>까지 취소할 수 있습니다.",
    ],
    [
      SCHEDULED,
      "en",
      "A conversation is set to be deleted\nPark scheduled the deletion of a conversation: thread with 문서, session ID 0a1b2c3d. Reason: Holds personal data. You can cancel it until <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>.",
    ],
    [
      {
        ...SCHEDULED,
        facts: { ...SCHEDULED.facts, reason: "other", reason_written: true },
      },
      "ja",
      "会話の削除が予約されました\nPark さんが会話の削除を予約しました。문서 とのスレッド、セッション ID 0a1b2c3d。入力された理由は監査ログにあります。<!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>まで取り消せます。",
    ],
    [
      DELETING,
      "ko",
      "대화 하나를 오너가 삭제합니다\n문서 에이전트와 나눈 스레드 하나의 삭제를 오너가 예약했습니다(세션 ID 0a1b2c3d). 이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다. Slack에 쓴 글은 남아 있으니 필요하면 직접 삭제하세요. 그대로 두어야 하면 오너에게 세션 ID를 알려 주세요. <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>까지 오너가 취소할 수 있고, 그 뒤에는 되돌릴 수 없습니다.",
    ],
    [
      DELETING,
      "en",
      "An owner is deleting one of your conversations\nAn owner scheduled the deletion of a thread with 문서 (session ID 0a1b2c3d). You can no longer see it in the console, and the agent no longer reads it. What you wrote in Slack is still there, so delete it yourself if you need to. If it has to stay, give an owner the session ID. An owner can cancel it until <!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>; after that it cannot be undone.",
    ],
    [
      DELETING,
      "ja",
      "会話の 1 つをオーナーが削除します\n문서 とのスレッドの 1 つの削除をオーナーが予約しました（セッション ID 0a1b2c3d）。コンソールでは見られなくなり、エージェントも読みません。Slack に書いたメッセージは残っているので、必要なら自分で削除してください。残す必要がある場合は、オーナーにセッション ID を伝えてください。<!date^1798156800^{date_short_pretty} {time}|2026-12-25T00:00:00.000Z>まではオーナーが取り消せます。その後は元に戻せません。",
    ],
    ...(
      [
        [
          "ko",
          "예약한 대화 삭제가 취소됐습니다\n세션 ID 0a1b2c3d의 삭제를 오너가 취소했습니다. 대화는 삭제되지 않았고 숨긴 채로 있습니다.",
        ],
        [
          "en",
          "Scheduled deletion cancelled\nAn owner cancelled the deletion of session ID 0a1b2c3d. The conversation was not deleted and stays hidden.",
        ],
        [
          "ja",
          "予約した会話の削除が取り消されました\nセッション ID 0a1b2c3d の削除をオーナーが取り消しました。会話は削除されず、非表示のままです。",
        ],
      ] as const
    ).map(([locale, text]) => [
      {
        kind: "conversation_deletion_cancelled",
        facts: { hidden_id: "h1", short_id: "0a1b2c3d" },
      },
      locale,
      text,
    ]),
    ...(
      [
        [
          "ko",
          "예약한 대화 삭제가 취소됐습니다\n세션 ID 0a1b2c3d의 삭제를 오너가 취소했습니다. 대화는 삭제되지 않았고 예약하기 전으로 돌아갔습니다.",
        ],
        [
          "en",
          "Scheduled deletion cancelled\nAn owner cancelled the deletion of session ID 0a1b2c3d. The conversation was not deleted and is back to how it was before.",
        ],
        [
          "ja",
          "予約した会話の削除が取り消されました\nセッション ID 0a1b2c3d の削除をオーナーが取り消しました。会話は削除されず、予約する前の状態に戻りました。",
        ],
      ] as const
    ).map(([locale, text]) => [
      {
        kind: "conversation_deletion_cancelled",
        facts: { hidden_id: null, short_id: "0a1b2c3d", returned: true },
      },
      locale,
      text,
    ]),
    [
      { kind: "conversation_deletions_released", facts: { count: 2 } },
      "ko",
      "삭제 예정인 대화의 7일을 다시 셉니다\n데이터베이스가 백업에서 복원된 것 같아, 삭제 예정인 대화 2개의 7일을 오늘부터 다시 셉니다. 전에 취소한 삭제가 있으면 다시 취소하세요.",
    ],
    [
      { kind: "conversation_deletions_released", facts: { count: 1 } },
      "en",
      "The 7 days before a deletion start over\nThe database seems to have been restored from a backup, so the 7 days of 1 conversation going to be deleted start over today. If you had cancelled a deletion before, cancel it again.",
    ],
    [
      LINKED,
      "ko",
      "로그인 방법이 연결되었습니다\n회원님 계정에 새 로그인 방법(Google)이 연결되었습니다. 직접 한 일이 아니라면 바로 연결을 해제하고 워크스페이스 오너에게 알리세요.",
    ],
    [
      LINKED,
      "en",
      "A sign-in method was connected\nA new sign-in method (Google) was connected to your account. If this wasn't you, disconnect it now and tell a workspace owner.",
    ],
    [
      LINKED,
      "ja",
      "ログイン方法が連携されました\nあなたのアカウントに新しいログイン方法（Google）が連携されました。心当たりがない場合は、すぐに連携を解除し、ワークスペースオーナーに知らせてください。",
    ],
    [
      UNLINKED,
      "ko",
      "로그인 방법의 연결이 해제되었습니다\n회원님 계정에서 로그인 방법(비밀번호)의 연결이 해제되었습니다. 이제 이 방법으로는 로그인할 수 없습니다. 직접 한 일이 아니라면 바로 워크스페이스 오너에게 알리세요.",
    ],
    [
      UNLINKED,
      "en",
      "A sign-in method was disconnected\nA sign-in method (password) was disconnected from your account. It can no longer be used to sign in. If this wasn't you, tell a workspace owner right away.",
    ],
    [
      UNLINKED,
      "ja",
      "ログイン方法の連携が解除されました\nあなたのアカウントからログイン方法（パスワード）の連携が解除されました。この方法ではログインできなくなりました。心当たりがない場合は、すぐにワークスペースオーナーに知らせてください。",
    ],
    [
      ADDED,
      "ko",
      "새 오너가 생겼습니다\n지수 님이 민호 님을 오너로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 오너에게 물어보세요.",
    ],
    [
      ADDED,
      "en",
      "There is a new owner\n지수 made 민호 an owner. If you didn't expect this, ask 지수 or another owner.",
    ],
    [
      ADDED,
      "ja",
      "新しいオーナーが追加されました\n지수 さんが민호 さんをオーナーに変更しました。心当たりがない場合は、変更した人か別のオーナーに確認してください。",
    ],
    [
      INVITED,
      "ko",
      "새 오너가 생겼습니다\n지수 님이 오너로 초대한 민호 님이 가입했습니다. 모르는 일이라면 초대한 사람이나 다른 오너에게 물어보세요.",
    ],
    [
      INVITED,
      "en",
      "There is a new owner\n민호 joined as an owner, invited by 지수. If you didn't expect this, ask who invited them or another owner.",
    ],
    [
      INVITED,
      "ja",
      "新しいオーナーが追加されました\n지수 さんがオーナーとして招待した민호 さんが参加しました。心当たりがない場合は、招待した人か別のオーナーに確認してください。",
    ],
    [
      OWN_INVITE,
      "ko",
      "새 오너가 생겼습니다\n회원님이 오너로 초대한 민호 님이 가입했습니다. 직접 초대하지 않았다면 바로 다른 오너에게 알리세요.",
    ],
    [
      OWN_INVITE,
      "en",
      "There is a new owner\n민호 joined as an owner, invited by you. If you didn't send this invite, tell another owner right away.",
    ],
    [
      OWN_INVITE,
      "ja",
      "新しいオーナーが追加されました\nあなたがオーナーとして招待した민호 さんが参加しました。招待した覚えがない場合は、すぐに別のオーナーに知らせてください。",
    ],
    [
      RECOVERED,
      "ko",
      "새 오너가 생겼습니다\n서버 운영자가 민호 님을 오너로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요.",
    ],
    [
      RECOVERED,
      "en",
      "There is a new owner\nThe server's operator made 민호 an owner. If you didn't expect this, ask the operator.",
    ],
    [
      RECOVERED,
      "ja",
      "新しいオーナーが追加されました\nサーバーの運用者が민호 さんをオーナーに設定しました。心当たりがない場合は、サーバーの運用者に確認してください。",
    ],
    [
      YOU_ADDED,
      "ko",
      "오너가 되었습니다\n지수 님이 회원님을 오너로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 오너에게 물어보세요.",
    ],
    [
      YOU_ADDED,
      "en",
      "You are now an owner\n지수 made you an owner. If you didn't expect this, ask 지수 or another owner.",
    ],
    [
      YOU_ADDED,
      "ja",
      "オーナーになりました\n지수 さんがあなたをオーナーに変更しました。心当たりがない場合は、変更した人か別のオーナーに確認してください。",
    ],
    [
      YOU_RECOVERED,
      "ko",
      "오너가 되었습니다\n서버 운영자가 회원님을 오너로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요.",
    ],
    [
      YOU_RECOVERED,
      "en",
      "You are now an owner\nThe server's operator made you an owner. If you didn't expect this, ask the operator.",
    ],
    [
      YOU_RECOVERED,
      "ja",
      "オーナーになりました\nサーバーの運用者があなたをオーナーに設定しました。心当たりがない場合は、サーバーの運用者に確認してください。",
    ],
    [
      FOUND,
      "ko",
      "설치한 패키지가 악성으로 확인됐습니다\n이 워크스페이스의 세션이 설치한 패키지(foo-utils 1.0.6)가 악성으로 확인됐습니다. 이 패키지를 설치한 세션에서 쓴 비밀 값을 교체하세요.",
    ],
    [
      TAKEN,
      "en",
      "An installed package was found to be malicious\nfoo-utils 1.0.6, which a session you started installed, was found to be malicious. Replace the secrets used in that session. If you can't, tell a workspace owner.",
    ],
    [
      TAKEN,
      "ja",
      "インストール済みのパッケージが悪意のあるものと確認されました\nあなたが開始したセッションがインストールした foo-utils 1.0.6 が、悪意のあるパッケージと確認されました。そのセッションで使ったシークレットを交換してください。交換する権限がない場合は、ワークスペースオーナーに知らせてください。",
    ],
  ] as [MemberNotice, "ko" | "en" | "ja", string][])(
    "%o in %s",
    (notice, locale, text) => {
      expect(message(notice, locale).text).toBe(text);
    },
  );

  test("the owners are told who Slack turned off, what ended or was left, and where to undo it", () => {
    const of = (
      how: "disabled" | "blocked" | "still_in",
      locale: "ko" | "en" | "ja",
    ) =>
      message(
        {
          kind: "member_access_ended",
          facts:
            how === "disabled"
              ? { how, member_name: "Kim", invites: 2, agents: ["Docs", "Ops"] }
              : { how, member_name: "Kim" },
        },
        locale,
      ).text;
    const [ko, en, ja] = (["ko", "en", "ja"] as const).map((locale) =>
      of("disabled", locale),
    );
    expect(ko).toContain("Slack에서 Kim 님의 계정이 비활성화되었습니다.");
    expect(ko).toContain("관리자가 없어진 에이전트: Docs, Ops.");
    expect(ko).toContain("이 사람이 보낸 초대 2개가 취소되었습니다.");
    expect(ko).toContain("멤버 화면에서 다시 활성화할 수 있습니다.");
    expect(en).toContain("Agents left without a manager: Docs, Ops.");
    expect(en).toContain("2 invites they sent were canceled.");
    expect(ja).toContain(
      "管理者がいなくなったエージェント: Docs、Ops。この人が送った招待 2 件が取り消されました。",
    );
    expect(of("blocked", "ko")).toContain("비활성화하지 않고");
    // What the one told can do: only the operator moves that role for them.
    expect(of("blocked", "ko")).toContain("서버 운영자에게 다른 오너를");
    expect(of("blocked", "en")).toContain("ask the server operator");
    expect(of("blocked", "ja")).toContain("サーバーの運用者に");
    expect(of("still_in", "ko")).toContain("아무것도 바꾸지 않았습니다");
  });

  test("the owners are told whom the company turned off, and where to undo it", () => {
    const facts = {
      ...NO_ACCOUNTS,
      disabled: ["Kim", "Lee"],
      invites: 1,
      agents: ["Docs"],
    };
    const of = (over: Partial<typeof facts>, locale: "ko" | "en" | "ja") =>
      message(
        { kind: "company_accounts_off", facts: { ...facts, ...over } },
        locale,
      ).text;
    expect(of({}, "ko")).toBe(
      "멤버를 비활성화했습니다\nHanbit SSO에서 계정이 비활성화되어 Werft에서도 비활성화했습니다: Kim, Lee. 되돌리려면 Hanbit SSO에서 다시 활성화하세요. 그래도 돌아오지 않으면 멤버 화면에서 다시 활성화하세요. 관리자가 없어진 에이전트: Docs. 비활성화된 사람이 보낸 초대 1개가 취소되었습니다.",
    );
    expect(of({}, "en")).toContain("To undo it, reactivate them in Hanbit SSO");
    expect(of({}, "ja")).toContain("Kim、Lee。");
    const none = { disabled: [], agents: [], invites: 0 };
    const primary = { ...none, blocked: ["Park"] };
    expect(of(primary, "ko")).toContain("오너의 로그인을 막았습니다");
    expect(of(primary, "ko")).toContain("서버 운영자에게 다른 오너를");
    const many = Array.from({ length: 12 }, (_, i) => `P${i}`);
    expect(of({ disabled: many }, "en")).toContain("P9 and 2 more.");
  });

  const toldOf = (
    as: readonly (keyof typeof NO_ACCOUNTS)[],
    locale: "ko" | "en" | "ja",
  ) =>
    message(
      {
        kind: "company_accounts_off",
        facts: {
          ...NO_ACCOUNTS,
          ...Object.fromEntries(
            as.map((one) => [one, ["kim@example.invalid"]]),
          ),
        },
      },
      locale,
    ).text;

  test("each way an account came apart from its member says what to do about that one", () => {
    const title = (as: keyof typeof NO_ACCOUNTS, locale: "ko" | "en" | "ja") =>
      toldOf([as], locale).split("\n")[0];
    expect(title("unlinked", "ko")).toBe(
      "회사 계정과 연결이 끊긴 멤버가 있습니다",
    );
    expect(title("unlinked_off", "en")).toBe(
      "Members are no longer linked to their company accounts",
    );
    for (const as of ["primary_owner", "sign_in_changed"] as const) {
      expect(title(as, "ja")).toBe(
        "メンバーに対応付けていない会社のアカウントがあります",
      );
    }
    const says = {
      unlinked: [
        "본인이 로그인해 내 계정의 로그인 수단에서 Hanbit SSO 계정을 연결해야",
        "logging in and connecting their Hanbit SSO account under Sign-in methods",
        "本人がログインし、アカウント画面のログイン方法で Hanbit SSO のアカウントを連携すると",
      ],
      unlinked_off: [
        "멤버 화면에서 다시 활성화하세요. 그 뒤 본인이 전에 쓰던 방법으로 로그인해",
        "re-enable them on the members screen. They then link it by logging in",
        "メンバー画面で再有効化してください。そのあと本人が以前の方法でログインし",
      ],
      primary_owner: [
        "프라이머리 오너를 넘긴 뒤 직접 비활성화하세요",
        "hand the role over to another owner, then disable them yourself",
        "引き継いでから、無効化してください",
      ],
      sign_in_changed: [
        "내 계정의 로그인 수단에서 앞의 Hanbit SSO 연결을 해제하고 다시 연결하세요",
        "disconnect Hanbit SSO under Sign-in methods in My account",
        "アカウント画面のログイン方法で以前の Hanbit SSO の連携を解除してから",
      ],
      renamed: [
        "같은 사람이면 멤버 화면에서 다시 활성화하세요",
        "For the same person, re-enable them on the members screen",
        "同じ人の場合は、メンバー画面で再有効化してください",
      ],
      unnumbered: [
        "번호(externalId)를 보내지 않아 같은 사람의 계정인지 알 수 없습니다",
        "did not send an ID (externalId) for an account",
        "番号（externalId）が送られていないため",
      ],
    } as const;
    for (const [as, words] of Object.entries(says)) {
      for (const [at, locale] of (["ko", "en", "ja"] as const).entries()) {
        const text = toldOf([as as keyof typeof says], locale);
        expect(text).toContain(words[at] ?? "");
        expect(text).toContain("kim@example.invalid");
      }
    }
  });

  test("whoever has no way to log in and connect the account is not told to, and the others in the message are", () => {
    const connects = {
      ko: /본인이 .*로그인|같은 사람이면/,
      en: /log in the way they did|logging in|For the same person|If it is the same person/,
      ja: /本人が|同じ人の場合は/,
    };
    const instead = {
      ko: "다시 활성화해도 들어올 방법이 없습니다. 그때는 비활성 상태에서 이 이메일로 초대하세요. 새 계정으로 시작하고 예전 대화는 보이지 않습니다.",
      en: "does not let them in either. In that case, invite this email while they are disabled: they start with a new account and do not see their earlier conversations.",
      ja: "再有効化しても参加する方法がありません。その場合は、無効な状態のまま、このメールアドレスを招待してください。新しいアカウントで始まり、以前の会話は表示されません。",
    };
    for (const locale of ["ko", "en", "ja"] as const) {
      for (const as of [
        "held",
        "unlinked",
        "unlinked_off",
        "renamed",
        "unnumbered",
        "sign_in_changed",
      ] as const) {
        const alone = toldOf([as, "stuck"], locale);
        expect(alone).toContain("kim@example.invalid");
        expect(alone).toContain(instead[locale]);
        expect(alone).not.toMatch(connects[locale]);
        expect(toldOf([as], locale)).not.toContain(instead[locale]);
      }
      const both = message(
        {
          kind: "company_accounts_off",
          facts: {
            ...NO_ACCOUNTS,
            held: ["kim@example.invalid", "lee@example.invalid"],
            stuck: ["lee@example.invalid"],
          },
        },
        locale,
      ).text;
      const [kim = "", lee = ""] = both.split("lee@example.invalid");
      expect(kim).toMatch(connects[locale]);
      expect(kim).not.toContain(instead[locale]);
      expect(lee).toContain(instead[locale]);
      expect(lee).not.toMatch(connects[locale]);
    }
  });

  test("an account that is no one member's is told in other words when one member has its email than when several do", () => {
    const of = (
      as: "unmatched" | "held" | "held_off",
      locale: "ko" | "en" | "ja",
    ) => toldOf([as], locale);
    expect(of("unmatched", "ko")).toBe(
      "누구의 계정인지 정하지 못했습니다\n여러 멤버의 이메일이 한 Hanbit SSO 계정에 함께 등록되어 있어 누구의 계정인지 정하지 못했습니다: kim@example.invalid. 이 계정이 비활성화되어도 Werft에서는 아무도 비활성화하지 않습니다. 회사를 떠난 사람은 멤버 화면에서 직접 비활성화하세요.",
    );
    expect(of("unmatched", "en")).toContain("the emails of several members");
    expect(of("unmatched", "ja")).toContain("複数のメンバー");
    expect(of("held_off", "ko")).toContain(
      "같은 사람인지 알 수 없어 아무도 비활성화하지 않았습니다: kim@example.invalid.",
    );
    expect(of("held_off", "en")).toContain("if it is the same person");
    expect(of("held_off", "ja")).toContain("同じ人か確認できないため");
    expect(of("held", "ko")).toBe(
      "다른 사람의 계정에 남아 있는 이메일입니다\nHanbit SSO에서 다른 계정이 쓰는 이메일이 앞서 쓰던 사람의 Werft 계정에 남아 있습니다: kim@example.invalid. 새 사람이면 이 이메일로 초대하세요. 새 계정으로 시작합니다. 앞서 쓰던 사람이 활성 상태면 먼저 멤버 화면에서 비활성화하세요. 같은 사람이면 비활성 상태일 때는 멤버 화면에서 다시 활성화하세요. 새 Hanbit SSO 계정은 본인이 전에 쓰던 방법으로 로그인해 내 계정의 로그인 수단에서 연결해야 합니다. 앞의 Hanbit SSO 연결이 있으면 먼저 해제해야 합니다.",
    );
  });

  test("whoever is new is to be invited by the email itself, for a new account", () => {
    const invite = {
      ko: /이메일로 초대하세요\. 새 계정으로 시작합니다\./,
      en: /invite (this email|the email .* has now): they start with a new account\./,
      ja: /メールアドレスを招待してください。新しいアカウントで始まります。/,
    };
    for (const locale of ["ko", "en", "ja"] as const) {
      for (const as of [
        "held",
        "unlinked_off",
        "renamed",
        "sign_in_changed",
      ] as const) {
        expect(toldOf([as], locale)).toMatch(invite[locale]);
      }
    }
  });

  test("an owner blocked only as the primary owner is told as that, by Slack's word and a provider's", () => {
    const words = {
      ko: {
        as: "프라이머리 오너라서 비활성화하지 않고 로그인과 개인 API 키만 막았습니다. 오너 역할은 그대로입니다.",
        alone: "이 사람이 없으면 워크스페이스를 관리할 수 없게 되어",
        todo: "서버 운영자에게 다른 오너를 프라이머리 오너로 지정해 달라고 하세요. 로그인할 수 있는 다른 오너가 자리를 이어받으면 비활성화됩니다.",
      },
      en: {
        as: "They are the primary owner, so they were not disabled: only their login and personal API keys are blocked. They are still an owner.",
        alone: "The workspace could not be managed without them",
        todo: "sk the server operator to name another owner as the primary owner. Once another owner who can log in takes their place, they are disabled.",
      },
      ja: {
        as: "プライマリーオーナーのため、無効化はせず、ログインと個人の API キーだけを停止しました。オーナーのロールはそのままです。",
        alone: "この人がいないとワークスペースを管理できなくなるため",
        todo: "サーバーの運用者に、ほかのオーナーをプライマリーオーナーに指定するよう依頼してください。ログインできるほかのオーナーが引き継ぐと、この人は無効化されます。",
      },
    };
    for (const locale of ["ko", "en", "ja"] as const) {
      const { as, alone, todo } = words[locale];
      const bySlack = (primary: boolean) =>
        message(
          {
            kind: "member_access_ended",
            facts: {
              how: "blocked",
              member_name: "Park",
              ...(primary && { primary_owner: true }),
            },
          },
          locale,
        ).text;
      const byCompany = (facts: Partial<typeof NO_ACCOUNTS>) =>
        message(
          {
            kind: "company_accounts_off",
            facts: { ...NO_ACCOUNTS, ...facts },
          },
          locale,
        ).text;
      for (const text of [
        bySlack(true),
        byCompany({ blocked: ["Park"], blocked_primary_owner: "Park" }),
      ]) {
        expect(text).toContain("Park");
        expect(text).toContain(as);
        expect(text).toContain(todo);
        expect(text).not.toContain(alone);
      }
      for (const text of [bySlack(false), byCompany({ blocked: ["Park"] })]) {
        expect(text).toContain(alone);
        expect(text).toContain(todo);
        expect(text).not.toContain(as);
      }
      // Two of one name: each is told once, as what they are.
      const both = byCompany({
        blocked: ["Park", "Park"],
        blocked_primary_owner: "Park",
      });
      expect(both).toContain(as);
      expect(both).toContain(alone);
      expect(both.split("Park")).toHaveLength(3);
    }
  });

  test("the owners are told a provider's accounts are not read, and since when", () => {
    const notice: MemberNotice = {
      kind: "company_accounts_unread",
      facts: {
        provider_id: "p-1",
        provider_name: "Google",
        since: "2026-12-29T09:04:00.000Z",
      },
    };
    for (const locale of ["ko", "en", "ja"] as const) {
      const { text, blocks } = message(notice, locale);
      expect(text).toContain("<!date^1798535040^");
      expect(JSON.stringify(blocks)).toContain("/settings/workspace/login/p-1");
    }
  });

  test("of memory with lines that look like a secret it says which file and lines, each with its page", () => {
    const file = { agent_id: "a1", agent_name: "Docs", document_id: "d1" };
    const notice: MemberNotice = {
      kind: "memory_secrets_found",
      facts: {
        files: [
          {
            ...file,
            name: "deploy.md",
            folder: { kind: "team", name: "Platform" },
            lines: [3],
          },
          {
            ...file,
            document_id: "d2",
            name: null,
            folder: { kind: "channel", name: "ops" },
            lines: [1, 2, 3, 4, 5, 6],
          },
          {
            ...file,
            document_id: "d3",
            name: "me.md",
            folder: { kind: "person", name: null },
            lines: [7],
          },
          {
            ...file,
            document_id: "d4",
            name: "old.md",
            folder: { kind: null, name: null },
            lines: [8],
          },
        ],
        more: 2,
      },
    };
    const about = (locale: "ko" | "en" | "ja") =>
      message(notice, locale).text.split("\n").slice(2);
    expect(about("ko")).toEqual([
      "deploy.md · Docs · Platform · 3번째 줄",
      "이름이나 설명에 있는 파일 · Docs · #ops · 1번째 줄, 2번째 줄, 3번째 줄, 4번째 줄, 5번째 줄 …",
      "me.md · Docs · 나와의 개인 대화 · 7번째 줄",
      "old.md · Docs · 미분류 기억 · 8번째 줄",
      "그 밖에 2개 파일도 각 에이전트의 기억 화면에 표시되어 있어요.",
    ]);
    expect(about("en")).toEqual([
      "deploy.md · Docs · Platform · Line 3",
      "A file with it in its name or description · Docs · #ops · Lines 1, 2, 3, 4, 5 …",
      "me.md · Docs · Our direct messages · Line 7",
      "old.md · Docs · Unsorted memory · Line 8",
      "2 more files are marked on their agents’ memory pages.",
    ]);
    expect(about("ja")[1]).toBe(
      "名前か説明に含まれるファイル · Docs · #ops · 1行目、2行目、3行目、4行目、5行目 …",
    );
    const sent = JSON.stringify(message(notice));
    expect(
      [...sent.matchAll(/"url":"([^"]*)"/g)].map(([, url]) => url),
    ).toEqual(
      [
        "/agents/a1?tab=memory&file=d1",
        "/agents/a1?tab=memory&file=d2",
        "/dm/a1?panel=1&file=d3",
        "/agents/a1?tab=memory&file=d4",
      ].map((path) => `${CONSOLE}${path}`),
    );
  });

  test("links to where the person sees it in the console", () => {
    const trial: MemberNotice = { kind: "test", facts: {} };
    const approve: MemberNotice = {
      kind: "slack_apps_to_approve",
      facts: { count: 2 },
    };
    const links = [
      KEY,
      RECEIVED,
      GIVEN,
      LINKED,
      UNLINKED,
      trial,
      SCHEDULED,
      DELETING,
      ADDED,
      approve,
      FOUND,
      TAKEN,
    ].map(
      (notice) =>
        /"url":"([^"]+)"/.exec(JSON.stringify(message(notice).blocks))?.[1],
    );
    expect(links).toEqual([
      `${CONSOLE}/account#api-keys`,
      `${CONSOLE}/settings/workspace`,
      `${CONSOLE}/`,
      `${CONSOLE}/account#login-methods`,
      `${CONSOLE}/account#login-methods`,
      `${CONSOLE}/settings/workspace/integrations/slack`,
      `${CONSOLE}/sessions/hidden/h1`,
      `${CONSOLE}/`,
      `${CONSOLE}/members`,
      `${CONSOLE}/agents/slack-approvals`,
      `${CONSOLE}/package-security`,
      `${CONSOLE}/sessions`,
    ]);
  });

  test("a time is shown in the reader's own zone", () => {
    expect(JSON.stringify(message(SCHEDULED).blocks)).toContain(
      '{"type":"date","timestamp":1798156800,"format":"{date_short_pretty} {time}","fallback":"2026-12-25T00:00:00.000Z"},{"type":"text","text":"."}',
    );
  });

  test("a name is shown as it was typed, never read as Slack markup", () => {
    const name = "<!channel> *a* <@U0ADA> :tada: & `b`";
    const { text, blocks } = message(
      { kind: "api_key_revoked", facts: { key_name: name } },
      "en",
      "<!here> Labs",
    );
    // Rich text parts are literal; nothing in the blocks is mrkdwn.
    const drawn = JSON.stringify(blocks);
    expect(drawn).toContain(JSON.stringify(name).slice(1, -1));
    expect(drawn).not.toContain("mrkdwn");
    expect(drawn).toContain("<!here> Labs");
    expect(drawn).not.toContain('"emoji":true');
    expect(text).not.toMatch(/[<>]/);
    expect(text).toContain("&lt;!channel&gt;");
  });
});

describe("what Slack's answer leaves a notice as", () => {
  test.each([
    ["a post", 1, answer({}), { status: "sent", slackTs: "1.0" }],
    [
      "a rate limit",
      1,
      answer({ httpStatus: 429, retryAfterHeader: "420", body: null }),
      { status: "pending", errorCode: "rate_limited", retryInMs: 420_000 },
    ],
    [
      "a server error that names its time",
      1,
      answer({ httpStatus: 503, retryAfterHeader: "7", body: null }),
      { status: "pending", errorCode: "http_503", retryInMs: 7_000 },
    ],
    [
      "the fifth rate limit",
      5,
      answer({ httpStatus: 429, retryAfterHeader: "1", body: null }),
      { status: "failed", errorCode: "rate_limited" },
    ],
    [
      "the fifth server error",
      5,
      answer({ httpStatus: 500, body: { ok: false, error: "fatal_error" } }),
      { status: "failed", errorCode: "fatal_error", disconnected: false },
    ],
    [
      "an answer that cannot be read",
      1,
      answer({ body: null }),
      { status: "uncertain", errorCode: "unreadable_answer" },
    ],
    [
      "a server error that says nothing",
      1,
      answer({ httpStatus: 502, body: null }),
      { status: "uncertain", errorCode: "unreadable_answer" },
    ],
    [
      "a refusal of this person alone",
      1,
      refusal("channel_not_found"),
      {
        status: "failed",
        errorCode: "channel_not_found",
        disconnected: false,
      },
    ],
  ] as [string, number, SlackSendResponse, MemberNoticeSettle][])(
    "%s",
    (_label, attempts, response, settled) => {
      expect(slackMemberNoticeSettle(attempts, response)).toEqual(settled);
    },
  );

  test("a server error with Slack's word is tried again", () => {
    expect(
      slackMemberNoticeSettle(
        1,
        answer({ httpStatus: 500, body: { ok: false, error: "fatal_error" } }),
      ),
    ).toMatchObject({ status: "pending", errorCode: "fatal_error" });
  });

  test.each(["token_revoked", "account_inactive"])(
    "%s disconnects the app",
    (error) => {
      expect(slackMemberNoticeSettle(1, refusal(error))).toEqual({
        status: "failed",
        errorCode: error,
        disconnected: true,
      });
    },
  );

  test.each(["invalid_auth", "token_expired", "not_authed"])(
    "%s ends at most this one notice",
    (error) => {
      for (const attempts of [1, 5]) {
        const settled = slackMemberNoticeSettle(attempts, refusal(error));
        expect(settled).toMatchObject({ errorCode: error });
        expect(["pending", "failed"]).toContain(settled.status);
        expect("disconnected" in settled && settled.disconnected).toBe(false);
      }
    },
  );
});

describe("the last notice of an app taken out", () => {
  const LAST: MemberNoticeClaim = {
    kind: "app_disconnected",
    facts: { by_name: "Kim" },
    id: "last",
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    slackUserId: "U0PARK",
    locale: "en",
    attempts: 1,
  };

  test.each([
    ["ko", "Kim 님이 Acme의 Werft 알림 앱을 Slack에서 해제했습니다."],
    ["en", "Kim disconnected the Werft Notifications app of Acme from Slack."],
    ["ja", "Kim さんがAcmeの Werft 通知アプリを Slack から解除しました。"],
  ] as const)("says who did it, in %s", (locale, said) => {
    expect(message(LAST, locale).text).toContain(said);
  });

  test.each([
    ["is sent", async () => answer({}), "sent"],
    [
      "that must wait is not tried again",
      async () => answer({ httpStatus: 429, retryAfterHeader: "9" }),
      "failed",
    ],
    [
      "that gets no answer is left uncertain",
      () => Promise.reject(new Error("socket closed")),
      "uncertain",
    ],
  ] as [string, () => Promise<SlackSendResponse>, string][])(
    "one %s, and nothing is thrown",
    async (_label, post, status) => {
      const settled: string[] = [];
      let posts = 0;
      const send = createSlackLastNotice({
        store: {
          settle: async (_claim, result) => {
            settled.push(result.status);
            throw new Error("the database went away");
          },
        },
        slack: {
          postMessage: () => {
            posts += 1;
            return post();
          },
        },
        consoleOrigin: CONSOLE,
        logger: { warn: () => {} },
      });
      await send(LAST, "bot");
      expect([posts, settled]).toEqual([1, [status]]);
    },
  );
});

test.each([
  [
    "ko",
    "cancelled",
    "세션 ID 0a1b2c3d의 삭제 예약이 취소됐습니다. 하실 일은 없습니다.",
  ],
  [
    "ko",
    "begun",
    "세션 ID 0a1b2c3d의 예약한 때가 지나 이제 취소할 수 없습니다.",
  ],
  ["ko", null, "하실 일은 없습니다."],
  [
    "en",
    "cancelled",
    "The scheduled deletion of session ID 0a1b2c3d was cancelled. There is nothing to do.",
  ],
  [
    "en",
    "begun",
    "The scheduled time for session ID 0a1b2c3d has passed, so it can no longer be cancelled.",
  ],
  ["en", null, "There is nothing to do."],
  [
    "ja",
    "cancelled",
    "セッション ID 0a1b2c3d の削除予約は取り消されました。必要な操作はありません。",
  ],
  [
    "ja",
    "begun",
    "セッション ID 0a1b2c3d は予約した日時を過ぎたため、もう取り消せません。",
  ],
  ["ja", null, "必要な操作はありません。"],
] as const)(
  "in %s, a booked deletion %s: says so with nothing to open",
  (locale, state, body) => {
    const { text, blocks } = slackMemberNoticeOverMessage(
      {
        workspaceName: "Acme",
        locale,
        settled: state && { state, short_id: "0a1b2c3d" },
      },
      CONSOLE,
    );
    expect(text.split("\n")[1]).toBe(body);
    expect(JSON.stringify(blocks)).toContain(body);
    expect(JSON.stringify(blocks)).not.toContain('"url"');
  },
);

describe("a pass", () => {
  const claimOf = (id: string): MemberNoticeClaim => ({
    ...KEY,
    id,
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    slackUserId: `U0${id.toUpperCase()}`,
    locale: "en",
    attempts: 1,
  });

  async function pass(
    claims: MemberNoticeClaim[],
    post: SlackBotSender["postMessage"],
    options: {
      token?: string | null;
      deadline?: number;
      overs?: MemberNoticeOver[];
      edit?: SlackBotSender["editMessage"];
    } = {},
  ) {
    const settled: [string, MemberNoticeSettle][] = [];
    const overs = [...(options.overs ?? [])];
    const redrawn: (number | null)[] = [];
    const swept = await createSlackMemberNotices({
      store: {
        collect: () => Promise.resolve(0),
        collectScopeAsks: () => Promise.reject(new Error("no such table")),
        collectMemorySecrets: () => Promise.reject(new Error("no such table")),
        claim: () => Promise.resolve(claims.shift() ?? null),
        settle: (claim, result) => {
          settled.push([claim.id, result]);
          return Promise.resolve();
        },
        claimOver: () => Promise.resolve(overs.shift() ?? null),
        settleOver: async (_over, retryInMs) => {
          redrawn.push(retryInMs);
        },
      },
      slack: {
        postMessage: post,
        editMessage: options.edit ?? (() => Promise.reject(new Error("none"))),
      },
      botToken: () =>
        Promise.resolve(options.token === undefined ? "bot" : options.token),
      consoleOrigin: CONSOLE,
      logger: { warn: () => {} },
    }).sweep({
      limit: 10,
      deadline: options.deadline ?? Number.POSITIVE_INFINITY,
    });
    return { swept, settled, redrawn };
  }

  const settledAsk = (attempts: number): MemberNoticeOver => ({
    id: "ask",
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    channelId: "D0ADA",
    slackTs: "1.0",
    locale: "en",
    attempts,
    settled: { state: "begun", short_id: "0a1b2c3d" },
  });
  const noPost = () => Promise.reject(new Error("nothing is posted"));

  test("edits the message of a deletion settled since, where it was put", async () => {
    const edits: unknown[] = [];
    const { swept, redrawn } = await pass([], noPost, {
      overs: [settledAsk(1)],
      edit: async (_token, input) => {
        edits.push(input);
        return answer({});
      },
    });
    expect(edits).toEqual([
      {
        channelId: "D0ADA",
        ts: "1.0",
        ...slackMemberNoticeOverMessage(settledAsk(1), CONSOLE),
      },
    ]);
    expect(redrawn).toEqual([null]);
    expect(swept).toEqual({ sent: 0, unsent: 0 });
  });

  test.each([
    ["no answer", 1, () => Promise.reject(new Error("closed")), 30_000],
    [
      "an answer that says nothing",
      2,
      async () => answer({ body: null }),
      120_000,
    ],
    [
      "a wait longer than its own",
      1,
      async () => answer({ httpStatus: 429, retryAfterHeader: "90" }),
      90_000,
    ],
    ["a failure at its last try", 5, async () => refusal("fatal_error"), null],
    [
      "a message no edit reaches",
      1,
      async () => refusal("channel_not_found"),
      null,
    ],
  ] as [string, number, () => Promise<SlackSendResponse>, number | null][])(
    "an edit met by %s waits or is given up",
    async (_label, attempts, edit, retryInMs) => {
      const { redrawn } = await pass([], noPost, {
        overs: [settledAsk(attempts)],
        edit,
      });
      expect(redrawn).toEqual([retryInMs]);
    },
  );

  test("an edit waits for the app's token", async () => {
    const { redrawn } = await pass([], noPost, {
      overs: [settledAsk(1)],
      token: null,
      edit: noPost,
    });
    expect(redrawn).toEqual([30_000]);
  });

  test("goes to the person's direct messages as the app, with no sender's name or icon", async () => {
    const posts: unknown[] = [];
    const { swept } = await pass([claimOf("ada")], (_token, input) => {
      posts.push(input);
      return Promise.resolve(answer({}));
    });
    expect(swept).toEqual({ sent: 1, unsent: 0 });
    expect(posts).toEqual([
      {
        channelId: "U0ADA",
        threadTs: "",
        text: expect.any(String),
        blocks: expect.any(Array),
      },
    ]);
  });

  test("a send with no answer is left uncertain, and the next still goes", async () => {
    let calls = 0;
    const { settled } = await pass([claimOf("ada"), claimOf("bo")], () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("socket closed"))
        : Promise.resolve(answer({}));
    });
    expect(settled).toEqual([
      ["ada", { status: "uncertain", errorCode: "send_threw" }],
      ["bo", { status: "sent", slackTs: "1.0" }],
    ]);
  });

  test("with no readable token nothing is posted, and it waits", async () => {
    let calls = 0;
    const { settled } = await pass(
      [claimOf("ada")],
      () => {
        calls += 1;
        return Promise.resolve(answer({}));
      },
      { token: null },
    );
    expect(calls).toBe(0);
    expect(settled).toMatchObject([
      ["ada", { status: "pending", errorCode: "no_bot_token" }],
    ]);
  });

  test("past the pass's deadline nothing more is taken", async () => {
    const claims = [claimOf("ada")];
    await pass(claims, () => Promise.resolve(answer({})), { deadline: 0 });
    expect(claims).toHaveLength(1);
  });
});
