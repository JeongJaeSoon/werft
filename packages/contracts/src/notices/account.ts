import { type NoticeText, notice, say, typed } from "./definition.ts";
import { AN_OWNER, ASK, OPERATOR } from "./words.ts";

type LoginChange = {
  /** The sign-in service's name, null for the password. */
  method: string | null;
  /** `operator_…`: the server's operator did it to the password by command. */
  change: "linked" | "unlinked" | "operator_set" | "operator_changed";
};

const ICON = {
  linked: "log-in",
  unlinked: "unlink",
  operator_set: "rectangle-ellipsis",
  operator_changed: "rectangle-ellipsis",
} as const;

const LINKED_NOTE = say(
  "직접 한 일이 아니라면 바로 연결을 해제하고 오너에게 알리세요.",
  "If this wasn't you, disconnect it now and tell an owner.",
  "心当たりがない場合は、すぐに連携を解除し、オーナーに知らせてください。",
);

function changed({ method, change }: LoginChange): {
  title: NoticeText;
  short: NoticeText;
  note: NoticeText;
} {
  switch (change) {
    case "operator_set":
      return {
        title: say(
          "서버 운영자가 내 계정에 비밀번호를 추가했습니다",
          "The server's operator added a password to your account",
          "サーバーの運用者がアカウントにパスワードを追加しました",
        ),
        short: say("비밀번호 추가", "Password added", "パスワードの追加"),
        note: ASK.operator,
      };
    case "operator_changed":
      return {
        title: say(
          "서버 운영자가 내 계정의 비밀번호를 바꿨습니다",
          "The server's operator changed your account's password",
          "サーバーの運用者がアカウントのパスワードを変更しました",
        ),
        short: say("비밀번호 변경", "Password changed", "パスワードの変更"),
        note: ASK.operator,
      };
    case "linked":
      return method === null
        ? {
            title: say(
              "내 계정에 비밀번호가 추가되었습니다",
              "A password was added to your account",
              "アカウントにパスワードが追加されました",
            ),
            short: say("비밀번호 추가", "Password added", "パスワードの追加"),
            note: LINKED_NOTE,
          }
        : {
            title: say(
              "내 계정에 {method} 로그인이 추가되었습니다",
              "{method} sign-in was added to your account",
              "アカウントに {method} ログインが追加されました",
            ),
            short: say(
              `${method} 로그인 추가`,
              `${method} sign-in added`,
              `${method} ログインの追加`,
            ),
            note: LINKED_NOTE,
          };
    case "unlinked":
      return method === null
        ? {
            title: say(
              "내 계정에서 비밀번호가 삭제되었습니다",
              "The password was removed from your account",
              "アカウントからパスワードが削除されました",
            ),
            short: say("비밀번호 삭제", "Password removed", "パスワードの削除"),
            note: ASK.tellOwner,
          }
        : {
            title: say(
              "내 계정에서 {method} 로그인 연결이 해제되었습니다",
              "{method} sign-in was removed from your account",
              "アカウントの {method} ログインの連携が解除されました",
            ),
            short: say(
              `${method} 로그인 해제`,
              `${method} sign-in removed`,
              `${method} ログインの解除`,
            ),
            note: ASK.tellOwner,
          };
  }
}

export const ACCOUNT_NOTICES = {
  login_method_changed: notice<LoginChange>()({
    to: "self",
    app: "werft",
    old: ["login_method_linked", "login_method_unlinked"],
    about: say(
      "내 로그인 방법이 추가되거나 해제됨, 서버 운영자가 내 비밀번호를 정함",
      "A way to sign in to your account is added or removed, or the server's operator sets your password",
      "自分のログイン方法の追加や解除、サーバーの運用者によるパスワードの設定",
    ),
    web: "tab",
    band: true,
    first: true,
    view(f) {
      const { title, short, note } = changed(f);
      const byOperator = f.change.startsWith("operator_");
      return {
        icon: f.method === null ? "rectangle-ellipsis" : ICON[f.change],
        title,
        ...(f.method !== null && { named: { method: typed(f.method) } }),
        lines: [],
        note,
        open: {
          label: say(
            "내 로그인 방법 열기",
            "Open my sign-in methods",
            "自分のログイン方法を開く",
          ),
          path: "/account#login-methods",
        },
        row: {
          short,
          who: byOperator
            ? OPERATOR
            : say("내 계정", "Your account", "自分のアカウント"),
          fact: byOperator
            ? say(
                "내가 부탁한 일이 아니면 확인",
                "Check if you didn't ask for it",
                "依頼した覚えがなければ確認",
              )
            : say(
                "내가 한 일이 아니면 확인",
                "Check if it wasn't you",
                "心当たりがなければ確認",
              ),
        },
      };
    },
  }),

  api_key_revoked: notice<{ name: string | null }>()({
    to: "self",
    app: "werft",
    old: ["api_key_revoked"],
    about: say(
      "내 API 키를 오너가 폐기함",
      "An owner revokes your API key",
      "自分の API キーをオーナーが失効させた",
    ),
    web: "tab",
    band: true,
    view: ({ name }) => ({
      icon: "key-round",
      title:
        name === null
          ? say(
              "오너가 내 API 키를 폐기했습니다",
              "An owner revoked your API key",
              "オーナーがあなたの API キーを失効させました",
            )
          : say(
              "오너가 ‘{key}’ API 키를 폐기했습니다",
              "An owner revoked your API key “{key}”",
              "オーナーが API キー「{key}」を失効させました",
            ),
      ...(name !== null && { named: { key: typed(name) } }),
      lines: [],
      note: say(
        "이 키로는 더 이상 접속할 수 없습니다.",
        "Nothing can connect with this key anymore.",
        "このキーでは接続できなくなりました。",
      ),
      open: {
        label: say("폐기한 이유 보기", "See the reason", "失効の理由を見る"),
        path: "/account#api-keys",
      },
      row: {
        short: say("내 API 키 폐기", "API key revoked", "API キーの失効"),
        who: AN_OWNER,
        fact:
          name === null
            ? say("더 이상 접속할 수 없음", "Can no longer connect", "接続不可")
            : typed(name),
      },
    }),
  }),
} as const;
