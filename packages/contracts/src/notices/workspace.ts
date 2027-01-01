import { type NoticePerson, notice, say } from "./definition.ts";
import { LABEL } from "./words.ts";

const SLACK_SETTINGS = {
  label: say("Slack 설정 열기", "Open Slack settings", "Slack 設定を開く"),
  path: "/settings/workspace/integrations/slack",
};

export const WORKSPACE_NOTICES = {
  slack_app_disconnected: notice<{
    /** Null where Slack took the app's token and nobody is known to have. */
    by: NoticePerson | null;
  }>()({
    to: "primary_owner",
    app: "werft",
    old: ["app_disconnected"],
    about: say(
      "Slack에서 Werft 앱의 연결이 해제됨",
      "The Werft app is disconnected from Slack",
      "Slack で Werft アプリの連携が解除された",
    ),
    web: "tab",
    band: true,
    view: ({ by }) => ({
      icon: "unplug",
      title:
        by === null
          ? say(
              "Slack에서 Werft 앱 연결이 해제되었습니다",
              "The Werft app was disconnected from Slack",
              "Slack で Werft アプリの連携が解除されました",
            )
          : say(
              "{by} 님이 Slack에서 Werft 앱 연결을 해제했습니다",
              "{by} disconnected the Werft app from Slack",
              "{by}さんが Slack で Werft アプリの連携を解除しました",
            ),
      ...(by && { people: { by } }),
      lines: [],
      note:
        by === null
          ? say(
              "다시 설치할 때까지 알림은 콘솔에만 보입니다. 모르는 일이라면 다른 오너에게 확인하세요.",
              "Until it is installed again, notices show only in the console. If you didn't expect this, ask another owner.",
              "再インストールするまで、通知はコンソールにのみ表示されます。心当たりがない場合は、他のオーナーに確認してください。",
            )
          : say(
              "이 앱의 마지막 알림입니다. 다시 설치할 때까지 알림은 콘솔에만 보입니다. 모르는 일이라면 해제한 사람이나 다른 오너에게 확인하세요.",
              "This is the app's last notice. Until it is installed again, notices show only in the console. If you didn't expect this, ask them or another owner.",
              "このアプリからの最後の通知です。再インストールするまで、通知はコンソールにのみ表示されます。心当たりがない場合は、本人か他のオーナーに確認してください。",
            ),
      open: SLACK_SETTINGS,
      row: {
        short: say(
          "Slack 앱 연결 해제",
          "Slack app disconnected",
          "Slack アプリの連携解除",
        ),
        who: by,
        fact: say(
          "알림이 콘솔에만 보임",
          "Notices show only here",
          "通知はコンソールのみ",
        ),
      },
    }),
  }),

  slack_apps_to_approve: notice<{ count: number }>()({
    to: "approver",
    app: "werft",
    old: ["slack_apps_to_approve"],
    about: say(
      "새 버전에 Slack 권한이 더 필요해 승인할 앱이 생김",
      "A new version needs more Slack permissions, so apps wait for approval",
      "新しいバージョンで追加の Slack 権限が必要になり、承認待ちのアプリがある",
    ),
    web: "inbox",
    view: ({ count }) => ({
      title: say(
        `Slack에서 승인할 앱이 ${count}개 있습니다`,
        count === 1
          ? "1 app to approve in Slack"
          : `${count} apps to approve in Slack`,
        `承認が必要な Slack アプリが ${count} 個あります`,
      ),
      lines: [
        [
          LABEL.reason,
          say(
            "새 버전에 Slack 권한이 더 필요함",
            "The new version needs more Slack permissions",
            "新しいバージョンで追加の Slack 権限が必要",
          ),
        ],
        [
          LABEL.until,
          say(
            "새 기능만 꺼져 있음",
            "Only the new features are off",
            "新機能だけがオフ",
          ),
        ],
      ],
      open: {
        label: say(
          "Slack 앱 승인 열기",
          "Open Slack app approvals",
          "Slack アプリの承認を開く",
        ),
        path: "/agents/slack-approvals",
      },
    }),
  }),

  malicious_package: notice<{
    name: string;
    version: string;
    /** The reader started the session and is no owner. */
    mine: boolean;
  }>()({
    to: ({ mine }) => (mine ? "self" : "owner"),
    app: "werft",
    old: ["malicious_package_found", "malicious_package_taken"],
    about: say(
      "세션이 설치한 패키지가 악성으로 확인됨",
      "A package that sessions installed is found to be malicious",
      "セッションがインストールしたパッケージが悪意のあるものと確認された",
    ),
    web: "tab",
    view: ({ name, version, mine }) => ({
      icon: "package-x",
      title: say(
        "설치한 패키지가 악성으로 확인되었습니다",
        "An installed package was found to be malicious",
        "インストールしたパッケージが悪意のあるものと確認されました",
      ),
      lines: [
        [
          LABEL.package,
          say(`${name} ${version}`, `${name} ${version}`, `${name} ${version}`),
        ],
        [
          LABEL.where,
          mine
            ? say(
                "내가 시작한 세션",
                "A session you started",
                "あなたが開始したセッション",
              )
            : say(
                "이 워크스페이스의 세션",
                "Sessions in this workspace",
                "このワークスペースのセッション",
              ),
        ],
      ],
      note: mine
        ? say(
            "그 세션에서 쓴 비밀 값을 교체하세요. 권한이 없으면 오너에게 알리세요.",
            "Replace the secrets used in that session. If you can't, tell an owner.",
            "そのセッションで使ったシークレットを交換してください。権限がない場合は、オーナーに知らせてください。",
          )
        : say(
            "그 세션에서 쓴 비밀 값을 교체하세요.",
            "Replace the secrets used in those sessions.",
            "そのセッションで使ったシークレットを交換してください。",
          ),
      open: mine
        ? {
            label: say("세션 열기", "Open sessions", "セッションを開く"),
            path: "/sessions",
          }
        : {
            label: say(
              "패키지 보안 열기",
              "Open Package security",
              "パッケージセキュリティを開く",
            ),
            path: "/package-security",
          },
      row: {
        short: say(
          "악성 패키지 발견",
          "Malicious package found",
          "悪意のあるパッケージを検出",
        ),
        who: null,
        fact: say(
          "비밀 값을 교체해야 함",
          "Replace the secrets used",
          "シークレットの交換が必要",
        ),
      },
    }),
  }),

  test: notice<Record<string, never>>()({
    to: "owner",
    app: "werft",
    old: ["test"],
    about: say(
      "설정 화면에서 누른 시험 알림",
      "A trial sent from the settings screen",
      "設定画面から送ったテスト通知",
    ),
    web: "none",
    view: (_) => ({
      title: say("시험 알림입니다", "This is a test notice", "テスト通知です"),
      lines: [],
      note: say(
        "하실 일은 없습니다.",
        "There is nothing to do.",
        "必要な操作はありません。",
      ),
      open: SLACK_SETTINGS,
    }),
  }),
} as const;
