import { MASKING_RULE_FILE_PATH, type UserLocale } from "@werft-ai/contracts";
import type {
  MemberNotice,
  MemberNoticeClaim,
  MemberNoticeOver,
  MemberNoticeSettle,
  MemberNoticeSettled,
  MemberNoticeStore,
} from "@werft-ai/platform";
import { ACCESS_WORDS } from "./slack-access-notice.ts";
import { SLACK_CARD_SETTLE_TIMING } from "./slack-card-settle.ts";
import { COMPANY_WORDS } from "./slack-company-notice.ts";
import {
  SlackApiError,
  type SlackBotSender,
  type SlackSendResponse,
} from "./slack-config-api.ts";
import {
  DELETION_OVER,
  HIDE_ASK_OVER,
  HIDING_WORDS,
} from "./slack-hiding-notice.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import { PACKAGE_WORDS } from "./slack-package-notice.ts";
import { slackDate } from "./slack-prompt-expiry.ts";
import { escapeMrkdwn, plain } from "./slack-prompts.ts";
import {
  classifySlackSendResult,
  SLACK_SEND_MAX_ATTEMPTS,
} from "./slack-send-result.ts";
import { SLACK_TOKEN_REVOKED_CODES } from "./slack-token-gone.ts";

const SETTINGS_PATH = "/settings/workspace/integrations/slack";
const LOGIN_METHODS_PATH = "/account#login-methods";
const MEMBERS_PATH = "/members";
const APPROVALS_PATH = "/agents/slack-approvals";
const MASKING_PATH = "/settings/workspace/secrets";

export type NoticeWords = {
  title: string;
  body: string;
  /** A time right after `body`, in the reader's own zone, and what follows it. */
  until?: { at: string; after: string };
  link: string;
  path: string;
};

type Copy = {
  about: string;
  words: (notice: MemberNotice, workspace: string) => NoticeWords;
};

const quoted = (
  { facts }: Extract<MemberNotice, { kind: "api_key_revoked" }>,
  before: string,
  after: string,
) => (facts.key_name === null ? "" : `${before}${facts.key_name}${after}`);

const method = (
  {
    facts,
  }: Extract<
    MemberNotice,
    { kind: "login_method_linked" | "login_method_unlinked" }
  >,
  password: string,
) => facts.method ?? password;

/** How somebody became an owner, in the words given for that way. */
const added = (
  { facts }: Extract<MemberNotice, { kind: "admin_added" }>,
  words: Record<typeof facts.via, (name: string, by: string | null) => string>,
) => words[facts.via](facts.owner_name, facts.by_name);

/** Whether the new owner is the person the notice goes to. */
const ofReader = ({
  facts: { via },
}: Extract<MemberNotice, { kind: "admin_added" }>) =>
  via === "you_by_role_change" || via === "you_by_operator";

// Product copy. An owner who revoked a key is only "an owner", and why is
// left to the console: the reason is free text somebody typed.
const COPY: Readonly<Record<UserLocale, Copy>> = {
  ko: {
    about: "알림만 보내는 앱입니다",
    words: (notice, workspace) => {
      switch (notice.kind) {
        case "api_key_revoked":
          return {
            title: "API 키가 폐기되었습니다",
            body: `오너가 회원님의 API 키${quoted(notice, "(“", "”)")}를 폐기했습니다. 이 키를 쓰던 프로그램은 더 이상 Werft에 접속할 수 없습니다. 까닭은 콘솔에서 볼 수 있습니다.`,
            link: "내 API 키 열기",
            path: "/account#api-keys",
          };
        case "primary_owner_received":
          return {
            title: "프라이머리 오너가 되었습니다",
            body: `${
              notice.facts.from_name === null
                ? `서버 운영자가 회원님을 ${workspace}의 프라이머리 오너로 정했습니다.`
                : `${notice.facts.from_name} 님이 ${workspace}의 프라이머리 오너를 회원님에게 넘겼습니다.`
            } 할 수 있는 일은 콘솔에서 볼 수 있습니다.`,
            link: "워크스페이스 설정 열기",
            path: "/settings/workspace",
          };
        case "primary_owner_given":
          return {
            title:
              notice.facts.by === "self"
                ? "프라이머리 오너를 넘겼습니다"
                : "프라이머리 오너가 바뀌었습니다",
            body:
              notice.facts.by === "self"
                ? `회원님 계정으로 ${workspace}의 프라이머리 오너를 ${notice.facts.to_name} 님에게 넘겼습니다. 직접 한 일이 아니라면 바로 워크스페이스 오너에게 알리세요.`
                : `서버 운영자가 ${workspace}의 프라이머리 오너를 회원님에서 ${notice.facts.to_name} 님으로 바꿨습니다. 모르는 일이라면 워크스페이스 오너에게 물어보세요.`,
            link: "콘솔 열기",
            path: "/",
          };
        case "login_method_linked":
          return {
            title: "로그인 방법이 연결되었습니다",
            body: `회원님 계정에 새 로그인 방법(${method(notice, "비밀번호")})이 연결되었습니다. 직접 한 일이 아니라면 바로 연결을 해제하고 워크스페이스 오너에게 알리세요.`,
            link: "내 로그인 방법 열기",
            path: LOGIN_METHODS_PATH,
          };
        case "login_method_unlinked":
          return {
            title: "로그인 방법의 연결이 해제되었습니다",
            body: `회원님 계정에서 로그인 방법(${method(notice, "비밀번호")})의 연결이 해제되었습니다. 이제 이 방법으로는 로그인할 수 없습니다. 직접 한 일이 아니라면 바로 워크스페이스 오너에게 알리세요.`,
            link: "내 로그인 방법 열기",
            path: LOGIN_METHODS_PATH,
          };
        case "admin_added":
          return {
            title: ofReader(notice)
              ? "오너가 되었습니다"
              : "새 오너가 생겼습니다",
            body: added(notice, {
              role_change: (name, by) =>
                `${by} 님이 ${name} 님을 오너로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 오너에게 물어보세요.`,
              invite: (name, by) =>
                `${by} 님이 오너로 초대한 ${name} 님이 가입했습니다. 모르는 일이라면 초대한 사람이나 다른 오너에게 물어보세요.`,
              own_invite: (name) =>
                `회원님이 오너로 초대한 ${name} 님이 가입했습니다. 직접 초대하지 않았다면 바로 다른 오너에게 알리세요.`,
              operator: (name) =>
                `서버 운영자가 ${name} 님을 오너로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요.`,
              you_by_role_change: (_you, by) =>
                `${by} 님이 회원님을 오너로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 오너에게 물어보세요.`,
              you_by_operator: () =>
                "서버 운영자가 회원님을 오너로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요.",
            }),
            link: "멤버 열기",
            path: MEMBERS_PATH,
          };
        case "app_disconnected":
          return {
            title: "Slack 알림이 꺼졌습니다",
            body: `${notice.facts.by_name} 님이 ${workspace}의 Werft 알림 앱을 Slack에서 해제했습니다. 이 앱의 마지막 알림입니다. 앱을 다시 설치할 때까지 보안 알림은 콘솔에만 보입니다. 모르는 일이라면 이 사람이나 다른 오너에게 물어보세요.`,
            link: "Slack 설정 열기",
            path: SETTINGS_PATH,
          };
        case "slack_apps_to_approve":
          return {
            title: "승인할 Slack 앱이 있습니다",
            body: `새 버전의 Werft에 Slack 권한이 더 필요합니다. 회원님이 승인할 앱은 ${notice.facts.count}개입니다. 승인하기 전에는 새 기능만 꺼져 있고 나머지는 그대로 움직입니다.`,
            link: "Slack 앱 승인 열기",
            path: APPROVALS_PATH,
          };
        case "masking_file_refused":
          return {
            title: "가림 규칙 파일을 쓸 수 없습니다",
            body: `${notice.facts.repository}의 ${MASKING_RULE_FILE_PATH}에 오류가 있어 새 내용을 적용하지 않았습니다. 고칠 때까지 이전 규칙으로 가립니다. 이전 규칙이 없으면 화면에서 추가한 규칙과 기본 규칙으로 가립니다. 까닭은 콘솔에서 볼 수 있습니다.`,
            link: "가림 규칙 열기",
            path: MASKING_PATH,
          };
        case "masking_file_deleted":
          return {
            title: "가림 규칙 파일이 삭제되었습니다",
            body: `${notice.facts.repository}에 ${MASKING_RULE_FILE_PATH}이 없습니다. 이 파일의 규칙은 더 이상 쓰지 않고, 화면에서 추가한 규칙과 기본 규칙은 그대로 가립니다. 모르는 일이라면 저장소의 변경 이력을 확인하세요.`,
            link: "가림 규칙 열기",
            path: MASKING_PATH,
          };
        case "member_access_ended":
          return ACCESS_WORDS.ko(notice.facts);
        case "company_accounts_off":
        case "company_accounts_unread":
          return COMPANY_WORDS.ko(notice);
        case "test":
          return {
            title: "시험 알림입니다",
            body: "보안 알림이 이렇게 도착합니다. 하실 일은 없습니다.",
            link: "Slack 설정 열기",
            path: SETTINGS_PATH,
          };
        case "malicious_package_found":
        case "malicious_package_taken":
          return PACKAGE_WORDS.ko(notice);
        default:
          return HIDING_WORDS.ko(notice);
      }
    },
  },
  en: {
    about: "This app only sends notices",
    words: (notice, workspace) => {
      switch (notice.kind) {
        case "api_key_revoked":
          return {
            title: "Your API key was revoked",
            body: `An owner revoked your API key${quoted(notice, " “", "”")}. Programs that used it can no longer reach Werft. The reason is in the console.`,
            link: "Open my API keys",
            path: "/account#api-keys",
          };
        case "primary_owner_received":
          return {
            title: "You are now the primary owner",
            body: `${
              notice.facts.from_name === null
                ? `The server's operator made you the primary owner of ${workspace}.`
                : `${notice.facts.from_name} transferred the primary owner role of ${workspace} to you.`
            } The console shows what you can do.`,
            link: "Open workspace settings",
            path: "/settings/workspace",
          };
        case "primary_owner_given":
          return {
            title:
              notice.facts.by === "self"
                ? "You transferred the primary owner role"
                : "The primary owner changed",
            body:
              notice.facts.by === "self"
                ? `Your account transferred the primary owner role of ${workspace} to ${notice.facts.to_name}. If this wasn't you, tell a workspace owner right away.`
                : `The server's operator moved the primary owner role of ${workspace} from you to ${notice.facts.to_name}. If you didn't expect this, ask a workspace owner.`,
            link: "Open the console",
            path: "/",
          };
        case "login_method_linked":
          return {
            title: "A sign-in method was connected",
            body: `A new sign-in method (${method(notice, "password")}) was connected to your account. If this wasn't you, disconnect it now and tell a workspace owner.`,
            link: "Open my sign-in methods",
            path: LOGIN_METHODS_PATH,
          };
        case "login_method_unlinked":
          return {
            title: "A sign-in method was disconnected",
            body: `A sign-in method (${method(notice, "password")}) was disconnected from your account. It can no longer be used to sign in. If this wasn't you, tell a workspace owner right away.`,
            link: "Open my sign-in methods",
            path: LOGIN_METHODS_PATH,
          };
        case "admin_added":
          return {
            title: ofReader(notice)
              ? "You are now an owner"
              : "There is a new owner",
            body: added(notice, {
              role_change: (name, by) =>
                `${by} made ${name} an owner. If you didn't expect this, ask ${by} or another owner.`,
              invite: (name, by) =>
                `${name} joined as an owner, invited by ${by}. If you didn't expect this, ask who invited them or another owner.`,
              own_invite: (name) =>
                `${name} joined as an owner, invited by you. If you didn't send this invite, tell another owner right away.`,
              operator: (name) =>
                `The server's operator made ${name} an owner. If you didn't expect this, ask the operator.`,
              you_by_role_change: (_you, by) =>
                `${by} made you an owner. If you didn't expect this, ask ${by} or another owner.`,
              you_by_operator: () =>
                "The server's operator made you an owner. If you didn't expect this, ask the operator.",
            }),
            link: "Open members",
            path: MEMBERS_PATH,
          };
        case "app_disconnected":
          return {
            title: "Slack notices are off",
            body: `${notice.facts.by_name} disconnected the Werft Notifications app of ${workspace} from Slack. This is the app's last notice. Until it is installed again, security notices show only in the console. If you didn't expect this, ask them or another owner.`,
            link: "Open Slack settings",
            path: SETTINGS_PATH,
          };
        case "slack_apps_to_approve": {
          const { count } = notice.facts;
          return {
            title:
              count === 1
                ? "A Slack app is waiting for your approval"
                : "Slack apps are waiting for your approval",
            body: `The new version of Werft needs more Slack permissions. You have ${count === 1 ? "1 app" : `${count} apps`} to approve. Until then, only the new features are off and everything else keeps working.`,
            link: "Open Slack app approvals",
            path: APPROVALS_PATH,
          };
        }
        case "masking_file_refused":
          return {
            title: "The masking rule file can't be used",
            body: `${MASKING_RULE_FILE_PATH} in ${notice.facts.repository} has an error, so its new content was not applied. Until it is fixed, the rules from before stay in use. If there were none, the rules added on the screen and the base rules do. The console shows what is wrong.`,
            link: "Open masking rules",
            path: MASKING_PATH,
          };
        case "masking_file_deleted":
          return {
            title: "The masking rule file was deleted",
            body: `${notice.facts.repository} has no ${MASKING_RULE_FILE_PATH}. The rules from that file are no longer in use. The rules added on the screen and the base rules still are. If you didn't expect this, check the repository's history.`,
            link: "Open masking rules",
            path: MASKING_PATH,
          };
        case "member_access_ended":
          return ACCESS_WORDS.en(notice.facts);
        case "company_accounts_off":
        case "company_accounts_unread":
          return COMPANY_WORDS.en(notice);
        case "test":
          return {
            title: "This is a test notice",
            body: "Security notices arrive like this. There is nothing to do.",
            link: "Open Slack settings",
            path: SETTINGS_PATH,
          };
        case "malicious_package_found":
        case "malicious_package_taken":
          return PACKAGE_WORDS.en(notice);
        default:
          return HIDING_WORDS.en(notice);
      }
    },
  },
  ja: {
    about: "通知専用のアプリです",
    words: (notice, workspace) => {
      switch (notice.kind) {
        case "api_key_revoked":
          return {
            title: "API キーが失効しました",
            body: `オーナーがあなたの API キー${quoted(notice, "「", "」")}を失効しました。このキーを使っていたプログラムは Werft に接続できません。理由はコンソールで確認できます。`,
            link: "自分の API キーを開く",
            path: "/account#api-keys",
          };
        case "primary_owner_received":
          return {
            title: "プライマリーオーナーになりました",
            body: `${
              notice.facts.from_name === null
                ? `サーバーの運用者があなたを${workspace}のプライマリーオーナーに設定しました。`
                : `${notice.facts.from_name} さんが${workspace}のプライマリーオーナーをあなたに譲渡しました。`
            }できることはコンソールで確認できます。`,
            link: "ワークスペース設定を開く",
            path: "/settings/workspace",
          };
        case "primary_owner_given":
          return {
            title:
              notice.facts.by === "self"
                ? "プライマリーオーナーを譲渡しました"
                : "プライマリーオーナーが変わりました",
            body:
              notice.facts.by === "self"
                ? `あなたのアカウントから、${workspace}のプライマリーオーナーを${notice.facts.to_name} さんに譲渡しました。心当たりがない場合は、すぐにワークスペースオーナーに知らせてください。`
                : `サーバーの運用者が、${workspace}のプライマリーオーナーをあなたから${notice.facts.to_name} さんに変更しました。心当たりがない場合は、ワークスペースオーナーに確認してください。`,
            link: "コンソールを開く",
            path: "/",
          };
        case "login_method_linked":
          return {
            title: "ログイン方法が連携されました",
            body: `あなたのアカウントに新しいログイン方法（${method(notice, "パスワード")}）が連携されました。心当たりがない場合は、すぐに連携を解除し、ワークスペースオーナーに知らせてください。`,
            link: "自分のログイン方法を開く",
            path: LOGIN_METHODS_PATH,
          };
        case "login_method_unlinked":
          return {
            title: "ログイン方法の連携が解除されました",
            body: `あなたのアカウントからログイン方法（${method(notice, "パスワード")}）の連携が解除されました。この方法ではログインできなくなりました。心当たりがない場合は、すぐにワークスペースオーナーに知らせてください。`,
            link: "自分のログイン方法を開く",
            path: LOGIN_METHODS_PATH,
          };
        case "admin_added":
          return {
            title: ofReader(notice)
              ? "オーナーになりました"
              : "新しいオーナーが追加されました",
            body: added(notice, {
              role_change: (name, by) =>
                `${by} さんが${name} さんをオーナーに変更しました。心当たりがない場合は、変更した人か別のオーナーに確認してください。`,
              invite: (name, by) =>
                `${by} さんがオーナーとして招待した${name} さんが参加しました。心当たりがない場合は、招待した人か別のオーナーに確認してください。`,
              own_invite: (name) =>
                `あなたがオーナーとして招待した${name} さんが参加しました。招待した覚えがない場合は、すぐに別のオーナーに知らせてください。`,
              operator: (name) =>
                `サーバーの運用者が${name} さんをオーナーに設定しました。心当たりがない場合は、サーバーの運用者に確認してください。`,
              you_by_role_change: (_you, by) =>
                `${by} さんがあなたをオーナーに変更しました。心当たりがない場合は、変更した人か別のオーナーに確認してください。`,
              you_by_operator: () =>
                "サーバーの運用者があなたをオーナーに設定しました。心当たりがない場合は、サーバーの運用者に確認してください。",
            }),
            link: "メンバーを開く",
            path: MEMBERS_PATH,
          };
        case "app_disconnected":
          return {
            title: "Slack 通知がオフになりました",
            body: `${notice.facts.by_name} さんが${workspace}の Werft 通知アプリを Slack から解除しました。このアプリからの最後の通知です。アプリを再インストールするまで、セキュリティ通知はコンソールにのみ表示されます。心当たりがない場合は、本人か別のオーナーに確認してください。`,
            link: "Slack 設定を開く",
            path: SETTINGS_PATH,
          };
        case "slack_apps_to_approve":
          return {
            title: "承認待ちの Slack アプリがあります",
            body: `新しいバージョンの Werft には Slack の権限の追加が必要です。あなたが承認するアプリは ${notice.facts.count} 個です。承認するまでは新機能だけがオフになり、ほかはそのまま動作します。`,
            link: "Slack アプリの承認を開く",
            path: APPROVALS_PATH,
          };
        case "masking_file_refused":
          return {
            title: "マスキングルールのファイルを使えません",
            body: `${notice.facts.repository} の ${MASKING_RULE_FILE_PATH} にエラーがあるため、新しい内容を適用しませんでした。直すまでは以前のルールで隠します。以前のルールがない場合は、画面で追加したルールと基本ルールで隠します。理由はコンソールで確認できます。`,
            link: "マスキングルールを開く",
            path: MASKING_PATH,
          };
        case "masking_file_deleted":
          return {
            title: "マスキングルールのファイルが削除されました",
            body: `${notice.facts.repository} に ${MASKING_RULE_FILE_PATH} がありません。このファイルのルールは使われなくなりました。画面で追加したルールと基本ルールは引き続き使われます。心当たりがない場合は、リポジトリの変更履歴を確認してください。`,
            link: "マスキングルールを開く",
            path: MASKING_PATH,
          };
        case "member_access_ended":
          return ACCESS_WORDS.ja(notice.facts);
        case "company_accounts_off":
        case "company_accounts_unread":
          return COMPANY_WORDS.ja(notice);
        case "test":
          return {
            title: "テスト通知です",
            body: "セキュリティ通知はこのように届きます。必要な操作はありません。",
            link: "Slack 設定を開く",
            path: SETTINGS_PATH,
          };
        case "malicious_package_found":
        case "malicious_package_taken":
          return PACKAGE_WORDS.ja(notice);
        default:
          return HIDING_WORDS.ja(notice);
      }
    },
  },
};

/**
 * The message. Its blocks are rich text, whose parts Slack never reads as
 * markup, so a name shows as it was typed; `text`, for notifications and
 * screen readers, is read as mrkdwn and is escaped.
 */
export function slackMemberNoticeMessage(
  notice: MemberNotice & Pick<MemberNoticeClaim, "workspaceName" | "locale">,
  consoleOrigin: string | null,
): { text: string; blocks: unknown[] } {
  const words = COPY[notice.locale].words(notice, notice.workspaceName);
  return messageOf(notice, words, consoleOrigin);
}

/** The same message once what it asks for is settled: with nothing to open. */
export const slackMemberNoticeOverMessage = (
  over: Pick<MemberNoticeOver, "workspaceName" | "locale"> &
    MemberNoticeSettled,
  consoleOrigin: string | null,
) =>
  messageOf(
    over,
    over.kind === "conversation_hide_asked"
      ? HIDE_ASK_OVER[over.locale](over.settled)
      : DELETION_OVER[over.locale](over.settled),
    consoleOrigin,
  );

function messageOf(
  {
    workspaceName,
    locale,
  }: Pick<MemberNoticeClaim, "workspaceName" | "locale">,
  words: Pick<NoticeWords, "title" | "body"> & Partial<NoticeWords>,
  consoleOrigin: string | null,
): { text: string; blocks: unknown[] } {
  const { title, body, until, link, path } = words;
  const part = (...elements: unknown[]) => ({
    type: "rich_text_section",
    elements,
  });
  return {
    text: `${escapeMrkdwn(`${title}\n${body}`)}${until ? `${slackDate(until.at)}${until.after}` : ""}`,
    blocks: [
      {
        type: "rich_text",
        elements: [
          part({ type: "text", text: `${title}\n`, style: { bold: true } }),
          part(
            { type: "text", text: body },
            ...(until
              ? [
                  {
                    type: "date",
                    timestamp: Math.floor(Date.parse(until.at) / 1000),
                    format: "{date_short_pretty} {time}",
                    fallback: until.at,
                  },
                  { type: "text", text: until.after },
                ]
              : []),
          ),
          ...(consoleOrigin === null || path === undefined
            ? []
            : [
                part(
                  { type: "text", text: "\n" },
                  {
                    type: "link",
                    url: new URL(path, consoleOrigin).toString(),
                    text: link,
                  },
                ),
              ]),
        ],
      },
      {
        type: "context",
        elements: [
          plain(
            [
              workspaceName,
              ...(consoleOrigin === null ? [] : [new URL(consoleOrigin).host]),
              COPY[locale].about,
            ].join(" · "),
          ),
        ],
      },
    ],
  };
}

const channelOf = (body: unknown) =>
  typeof body === "object" &&
  body !== null &&
  "channel" in body &&
  typeof body.channel === "string"
    ? { channelId: body.channel }
    : {};

/** What Slack's answer to try number `attempts` leaves the notice as. */
export function slackMemberNoticeSettle(
  attempts: number,
  response: SlackSendResponse,
): MemberNoticeSettle {
  const { httpStatus, retryAfterHeader, body } = response;
  const serverError = httpStatus >= 500;
  // Slack may hold the message: an answer it gave no reason in, and no time
  // to come back at, is not sent again.
  if (
    body === null &&
    retryAfterHeader === null &&
    (httpStatus < 300 || serverError)
  ) {
    return { status: "uncertain", errorCode: "unreadable_answer" };
  }
  const outcome = classifySlackSendResult({
    // A server error that names its time waits as a rate limit does.
    httpStatus: serverError && retryAfterHeader !== null ? 429 : httpStatus,
    retryAfterHeader,
    body,
    attempts,
  });
  switch (outcome.kind) {
    case "sent":
      return {
        status: "sent",
        slackTs: outcome.ts,
        ...channelOf(response.body),
      };
    case "failed":
      return {
        status: "failed",
        errorCode: outcome.code,
        disconnected: SLACK_TOKEN_REVOKED_CODES.has(outcome.code),
      };
    case "retry_after":
      return retryOrFail(
        attempts,
        serverError ? `http_${httpStatus}` : "rate_limited",
        outcome.waitMs,
      );
    case "retry":
      return retryOrFail(
        attempts,
        outcome.code,
        slackInboundBackoffMs(attempts),
      );
  }
}

const retryOrFail = (
  attempts: number,
  errorCode: string,
  retryInMs: number,
): MemberNoticeSettle =>
  attempts >= SLACK_SEND_MAX_ATTEMPTS
    ? { status: "failed", errorCode }
    : { status: "pending", errorCode, retryInMs };

type SendDeps = {
  slack: Pick<SlackBotSender, "postMessage">;
  consoleOrigin: string | null;
};
type NoticeLogger = Pick<SlackInboxLogger, "warn">;

// Under no name of its own: the app's, which its DM is listed by.
async function post(
  deps: SendDeps,
  claim: MemberNoticeClaim,
  token: string,
): Promise<MemberNoticeSettle> {
  try {
    const response = await deps.slack.postMessage(token, {
      channelId: claim.slackUserId,
      threadTs: "",
      ...slackMemberNoticeMessage(claim, deps.consoleOrigin),
    });
    return slackMemberNoticeSettle(claim.attempts, response);
  } catch (error) {
    // No answer came: the message may have reached Slack.
    return {
      status: "uncertain",
      errorCode: error instanceof SlackApiError ? error.code : "send_threw",
    };
  }
}

const logUnsent = (
  logger: NoticeLogger,
  claim: MemberNoticeClaim,
  result: Exclude<MemberNoticeSettle, { status: "sent" }>,
) =>
  logger.warn("Slack member notice not sent", {
    id: claim.id,
    kind: claim.kind,
    status: result.status,
    error: result.errorCode,
  });

/**
 * Sends the last notice of an app that was just taken out, with the token it
 * had. It is tried once and never throws: the app is out either way.
 */
export function createSlackLastNotice(
  deps: SendDeps & {
    store: Pick<MemberNoticeStore, "settle">;
    logger: NoticeLogger;
  },
) {
  return async (claim: MemberNoticeClaim, token: string): Promise<void> => {
    const answer = await post(deps, claim, token);
    // Nothing sends it again: the app it would go through is out.
    const result: MemberNoticeSettle =
      answer.status === "pending"
        ? { status: "failed", errorCode: answer.errorCode }
        : answer;
    if (result.status !== "sent") logUnsent(deps.logger, claim, result);
    await deps.store.settle(claim, result).catch((error: unknown) =>
      deps.logger.warn("Slack member notice not settled", {
        id: claim.id,
        error,
      }),
    );
  };
}
export type SlackLastNotice = ReturnType<typeof createSlackLastNotice>;

/**
 * Sends the notices the workspaces' own Slack apps owe their members, each in
 * a direct message, one at a time.
 */
export function createSlackMemberNotices(
  deps: SendDeps & {
    slack: Required<Pick<SlackBotSender, "editMessage">>;
    store: MemberNoticeStore;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    logger: NoticeLogger;
  },
) {
  const send = async (
    claim: MemberNoticeClaim,
  ): Promise<MemberNoticeSettle> => {
    const token = await deps
      .botToken(claim.workspaceId, claim.slackAppId)
      .catch(() => null);
    if (token === null) {
      return retryOrFail(
        claim.attempts,
        "no_bot_token",
        slackInboundBackoffMs(claim.attempts),
      );
    }
    return post(deps, claim, token);
  };
  /** How long until the edit is tried again; null when it is not. */
  const redraw = async (over: MemberNoticeOver): Promise<number | null> => {
    const { backoffMs, maxAttempts } = SLACK_CARD_SETTLE_TIMING;
    const next =
      over.attempts >= maxAttempts
        ? null
        : (backoffMs[over.attempts - 1] ?? null);
    try {
      const token = await deps.botToken(over.workspaceId, over.slackAppId);
      if (token === null) return next;
      const result = slackMemberNoticeSettle(
        over.attempts,
        await deps.slack.editMessage(token, {
          channelId: over.channelId,
          ts: over.slackTs,
          ...slackMemberNoticeOverMessage(over, deps.consoleOrigin),
        }),
      );
      if (result.status === "sent") return null;
      deps.logger.warn("Slack member notice not changed", {
        id: over.id,
        error: result.errorCode,
      });
      if (result.status === "failed" || next === null) return null;
      return result.status === "pending"
        ? Math.max(next, result.retryInMs)
        : next;
    } catch (error) {
      deps.logger.warn("Slack member notice not changed", {
        id: over.id,
        error: error instanceof SlackApiError ? error.code : "edit_threw",
      });
      return next;
    }
  };
  return {
    async sweep(options: {
      limit: number;
      deadline: number;
    }): Promise<{ sent: number; unsent: number }> {
      await deps.store.collect(options.limit);
      // Tried again on the next pass; the other notices go out meanwhile.
      await deps.store.collectScopeAsks().catch((error: unknown) =>
        deps.logger.warn("Slack approval notices not queued", {
          error: error instanceof Error ? error.message : "error",
        }),
      );
      const swept = { sent: 0, unsent: 0 };
      for (let taken = 0; taken < options.limit; taken += 1) {
        if (Date.now() >= options.deadline) break;
        const claim = await deps.store.claim();
        if (claim === null) break;
        const result = await send(claim);
        await deps.store.settle(claim, result);
        if (result.status === "sent") {
          swept.sent += 1;
          continue;
        }
        swept.unsent += 1;
        logUnsent(deps.logger, claim, result);
      }
      for (let taken = 0; taken < options.limit; taken += 1) {
        if (Date.now() >= options.deadline) break;
        const over = await deps.store.claimOver();
        if (over === null) break;
        await deps.store.settleOver(over, await redraw(over));
      }
      return swept;
    },
  };
}
