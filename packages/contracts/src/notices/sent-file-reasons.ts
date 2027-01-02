import type { UserLocale } from "../access-control/auth.ts";
import type { SentFileKept } from "../domain/sent-file.ts";

/** Why a file stayed out of Slack, next to its name; no sentence of its own. */
export const SENT_FILE_REASONS: Readonly<
  Record<UserLocale, Partial<Record<SentFileKept, string>>>
> = {
  ko: {
    secret: "이름이나 내용에 비밀 값으로 보이는 것이 있습니다",
    unchecked: "비밀 값이 있는지 끝까지 확인하지 못했습니다",
    too_large: "세션에 보관할 수 있는 크기보다 큽니다",
    missing: "작업이 끝났을 때 파일이 없었습니다",
    no_permission: "에이전트의 Slack 앱에 파일을 올릴 권한이 없습니다",
    refused: "이번에는 올리지 못했습니다",
  },
  ja: {
    secret: "名前か内容に、シークレットと思われる値が含まれています",
    unchecked: "シークレットの値がないか、最後まで確認できませんでした",
    too_large: "セッションに保管できるサイズを超えています",
    missing: "作業が終わったときにファイルがありませんでした",
    no_permission:
      "エージェントのSlackアプリにファイルを投稿する権限がありません",
    refused: "今回は投稿できませんでした",
  },
  en: {
    secret: "its name or contents have what looks like a secret value",
    unchecked: "it could not be fully checked for secret values",
    too_large: "it is too large to keep in the session",
    missing: "it was not there when the work ended",
    no_permission: "the agent's Slack app has no permission to post files",
    refused: "it could not be posted this time",
  },
};
