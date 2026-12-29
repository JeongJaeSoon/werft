import type { UserLocale } from "@werft-ai/contracts";
import type { MemberNotice } from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of the notices about a package that sessions installed before
// it was known to be malicious. Neither says whose session it was.

export type PackageNotice = Extract<
  MemberNotice,
  { kind: `malicious_package_${string}` }
>;

const SCREEN = "/package-security";
const OWN_SESSIONS = "/sessions";

export const PACKAGE_WORDS: Readonly<
  Record<UserLocale, (notice: PackageNotice) => NoticeWords>
> = {
  ko: ({ kind, facts: { name, version } }) =>
    kind === "malicious_package_found"
      ? {
          title: "설치한 패키지가 악성으로 확인됐습니다",
          body: `이 워크스페이스의 세션이 설치한 패키지(${name} ${version})가 악성으로 확인됐습니다. 이 패키지를 설치한 세션에서 쓴 비밀 값을 교체하세요.`,
          link: "패키지 보안 열기",
          path: SCREEN,
        }
      : {
          title: "설치한 패키지가 악성으로 확인됐습니다",
          body: `회원님이 시작한 세션이 설치한 패키지(${name} ${version})가 악성으로 확인됐습니다. 그 세션에서 쓴 비밀 값을 교체하세요. 교체할 권한이 없으면 워크스페이스 오너에게 알리세요.`,
          link: "세션 열기",
          path: OWN_SESSIONS,
        },
  en: ({ kind, facts: { name, version } }) =>
    kind === "malicious_package_found"
      ? {
          title: "An installed package was found to be malicious",
          body: `${name} ${version}, which sessions in this workspace installed, was found to be malicious. Replace the secrets used in the sessions that installed it.`,
          link: "Open Package security",
          path: SCREEN,
        }
      : {
          title: "An installed package was found to be malicious",
          body: `${name} ${version}, which a session you started installed, was found to be malicious. Replace the secrets used in that session. If you can't, tell a workspace owner.`,
          link: "Open sessions",
          path: OWN_SESSIONS,
        },
  ja: ({ kind, facts: { name, version } }) =>
    kind === "malicious_package_found"
      ? {
          title: "インストール済みのパッケージが悪意のあるものと確認されました",
          body: `このワークスペースのセッションがインストールした ${name} ${version} が、悪意のあるパッケージと確認されました。このパッケージをインストールしたセッションで使ったシークレットを交換してください。`,
          link: "パッケージセキュリティを開く",
          path: SCREEN,
        }
      : {
          title: "インストール済みのパッケージが悪意のあるものと確認されました",
          body: `あなたが開始したセッションがインストールした ${name} ${version} が、悪意のあるパッケージと確認されました。そのセッションで使ったシークレットを交換してください。交換する権限がない場合は、ワークスペースオーナーに知らせてください。`,
          link: "セッションを開く",
          path: OWN_SESSIONS,
        },
};
