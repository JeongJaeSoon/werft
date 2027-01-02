import type { ApiErrorCode } from "@werft-ai/contracts";
import type { Locale } from "@werft-ai/react";
import { ERROR_GUIDANCE_BY_LOCALE } from "@werft-ai/react/components";

type ApiErrorMessages = { [Code in ApiErrorCode as `error.${Code}`]: string };

// The guidance table is the one wording of every API code; a screen that
// needs its own sentence keeps it under that screen's key.
function apiErrorMessages(locale: Locale): ApiErrorMessages {
  return Object.fromEntries(
    Object.entries(ERROR_GUIDANCE_BY_LOCALE[locale]).map(([code, text]) => [
      `error.${code}`,
      text,
    ]),
  ) as ApiErrorMessages;
}

export const errorsKo = {
  ...apiErrorMessages("ko"),
  "error.NETWORK_ERROR":
    "서버에 연결하지 못했습니다 — 네트워크 연결을 확인하고 잠시 뒤 다시 시도하세요.",
  "error.UNKNOWN": "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
  // An answer with no code of Werft's in it: a proxy's page, or a crash.
  "error.SERVER":
    "서버 오류입니다(상태 코드 {status}) — 잠시 뒤 다시 시도하세요.",
  // src/api/retry.ts gives this code.
  "error.KEY_SERVICE_UNUSABLE":
    "저장한 비밀 값을 여는 키 서비스(AWS KMS)를 쓸 수 없어 처리하지 못했습니다. 이유는 오너가 AI 모델 화면에서 볼 수 있습니다.",
  // Only the read-only demo build answers this (src/demo/fetch.ts).
  "error.DEMO_READ_ONLY": "데모에서는 저장되지 않습니다.",
};

export const errorsEn: Record<keyof typeof errorsKo, string> = {
  ...apiErrorMessages("en"),
  "error.NETWORK_ERROR":
    "Could not reach the server — check your connection and try again shortly.",
  "error.UNKNOWN": "Something went wrong — try again shortly.",
  "error.SERVER": "Server error (status {status}) — try again shortly.",
  "error.KEY_SERVICE_UNUSABLE":
    "This could not be done because the key service (AWS KMS) that opens stored credentials cannot be used. An owner can see why on the AI models screen.",
  "error.DEMO_READ_ONLY": "Changes are not saved in this demo.",
};

export const errorsJa: Record<keyof typeof errorsKo, string> = {
  ...apiErrorMessages("ja"),
  "error.NETWORK_ERROR":
    "サーバーに接続できませんでした。ネットワーク接続を確認し、しばらくしてからもう一度お試しください。",
  "error.UNKNOWN":
    "問題が発生しました。しばらくしてからもう一度お試しください。",
  "error.SERVER":
    "サーバーエラーです（ステータスコード {status}）。しばらくしてからもう一度お試しください。",
  "error.KEY_SERVICE_UNUSABLE":
    "保存した認証情報を開くキーサービス (AWS KMS) を使えないため、処理できませんでした。理由はオーナーが AI モデルの画面で確認できます。",
  "error.DEMO_READ_ONLY": "このデモでは変更は保存されません。",
};
