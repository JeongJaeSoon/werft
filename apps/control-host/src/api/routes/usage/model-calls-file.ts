import type {
  ModelCall,
  ModelCallKind,
  ModelCallResult,
  UserLocale,
} from "@werft-ai/contracts";

type Words = {
  results: Record<ModelCallResult, string>;
  kinds: Record<ModelCallKind, string>;
  headings: readonly string[];
};

const WORDS: Record<UserLocale, Words> = {
  ko: {
    results: {
      succeeded: "성공",
      busy: "모델이 붐빔",
      refused: "연결이 거절됨",
      model_error: "모델 오류",
      interrupted: "답이 끊김",
      stopped: "사람이 멈춤",
      unknown: "끝을 모름",
    },
    kinds: {
      session: "세션",
      session_title: "세션 · 제목 짓기",
      achievement_judgment: "세션 · 성취 판정",
      m1: "끼어들지 판단",
      m2: "대화",
      summary: "채널 요약",
    },
    headings: [
      "끝난 시각 (UTC)",
      "결과",
      "모델",
      "연결",
      "에이전트",
      "하던 일",
      "세션이나 채널",
      "턴",
      "턴의 몇 번째 호출",
      "첫 응답(초)",
      "걸린 시간(초)",
      "입력 토큰",
      "캐시 읽기 토큰",
      "캐시 쓰기 토큰",
      "출력 토큰",
      "비용(달러)",
      "모델 호출 번호",
      "세션 ID",
    ],
  },
  en: {
    results: {
      succeeded: "Succeeded",
      busy: "Model busy",
      refused: "Connection refused",
      model_error: "Model error",
      interrupted: "Answer cut off",
      stopped: "Stopped by a person",
      unknown: "End unknown",
    },
    kinds: {
      session: "Session",
      session_title: "Session · title",
      achievement_judgment: "Session · achievement",
      m1: "Whether to join in",
      m2: "Conversation",
      summary: "Channel summary",
    },
    headings: [
      "Ended (UTC)",
      "Result",
      "Model",
      "Connection",
      "Agent",
      "What it was for",
      "Session or channel",
      "Turn",
      "Call in the turn",
      "First response (s)",
      "Time taken (s)",
      "Input tokens",
      "Cache read tokens",
      "Cache write tokens",
      "Output tokens",
      "Cost (USD)",
      "Model call number",
      "Session ID",
    ],
  },
  ja: {
    results: {
      succeeded: "成功",
      busy: "モデルが混雑",
      refused: "接続が拒否",
      model_error: "モデルのエラー",
      interrupted: "応答が途切れた",
      stopped: "人が停止",
      unknown: "終わりが不明",
    },
    kinds: {
      session: "セッション",
      session_title: "セッション · タイトル作成",
      achievement_judgment: "セッション · 実績の判定",
      m1: "参加するかの判断",
      m2: "会話",
      summary: "チャンネル要約",
    },
    headings: [
      "終了時刻 (UTC)",
      "結果",
      "モデル",
      "接続",
      "エージェント",
      "用途",
      "セッションまたはチャンネル",
      "ターン",
      "ターン内の順番",
      "初回応答(秒)",
      "所要時間(秒)",
      "入力トークン",
      "キャッシュ読み取りトークン",
      "キャッシュ書き込みトークン",
      "出力トークン",
      "費用(ドル)",
      "モデル呼び出し番号",
      "セッションID",
    ],
  },
};

type Cell = string | number | null;

/** Spreadsheets skip the spaces before a sign, and some take a wide one. */
const FORMULA = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/;

/**
 * A text a spreadsheet would run as a formula gets a quote before it: a
 * session's title and an agent's name are whatever a person wrote.
 */
function cell(value: Cell): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const text = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const line = (cells: readonly Cell[]) => `${cells.map(cell).join(",")}\r\n`;
const seconds = (ms: number | null) => ms && ms / 1_000;

/** The file's first bytes: a spreadsheet takes it for UTF-8 by the mark. */
export const modelCallsHeading = (locale: UserLocale): string =>
  `\u{feff}${line(WORDS[locale].headings)}`;

/** A line for each call, as modelCallsHeading names its columns. */
export const modelCallsLines = (
  locale: UserLocale,
  calls: readonly { call: ModelCall; costUsd: string | null }[],
): string =>
  calls
    .map(({ call, costUsd }) =>
      line([
        call.ended_at.slice(0, 19).replace("T", " "),
        WORDS[locale].results[call.result],
        call.model,
        call.connection_id,
        call.agent_label,
        WORDS[locale].kinds[call.kind],
        call.place_label,
        call.turn_sequence,
        call.turn_call,
        seconds(call.first_response_ms),
        seconds(call.duration_ms),
        call.tokens?.input ?? null,
        call.tokens?.cache_read ?? null,
        call.tokens?.cache_creation ?? null,
        call.tokens?.output ?? null,
        costUsd,
        call.id,
        call.session_id,
      ]),
    )
    .join("");
