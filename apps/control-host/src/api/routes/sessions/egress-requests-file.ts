import type { EgressRequestLine, UserLocale } from "@werft-ai/contracts";
import { csvHeading, csvLine } from "../csv-file.ts";

type Words = {
  levels: Record<EgressRequestLine["key_level"], string>;
  ends: Record<NonNullable<EgressRequestLine["end_reason"]>, string>;
  headings: readonly string[];
  recheck: string;
};

const WORDS: Record<UserLocale, Words> = {
  ko: {
    levels: { workspace: "워크스페이스", agent: "에이전트", none: "없음" },
    ends: {
      done: "끝남",
      echo_cut: "응답에 값이 있어 끊음",
      upstream_failed: "상대 서버에서 끊김",
      client_closed: "세션이 끊음",
    },
    headings: [
      "보낸 시각 (UTC)",
      "에이전트",
      "비밀 값",
      "붙은 값의 자리",
      "메서드",
      "주소",
      "경로",
      "상태 코드",
      "끝난 모양",
      "보낸 바이트",
      "받은 바이트",
      "요청한 사람",
      "세션 ID",
      "다시 확인",
    ],
    recheck: "다시 확인한 같은 요청",
  },
  en: {
    levels: { workspace: "Workspace", agent: "Agent", none: "None" },
    ends: {
      done: "Done",
      echo_cut: "Cut: the answer held the value",
      upstream_failed: "Cut off by the server",
      client_closed: "Closed by the session",
    },
    headings: [
      "Sent (UTC)",
      "Agent",
      "Secret",
      "Whose value",
      "Method",
      "Address",
      "Path",
      "Status",
      "How it ended",
      "Bytes sent",
      "Bytes received",
      "Asked by",
      "Session ID",
      "Checked again",
    ],
    recheck: "Same request, checked again",
  },
  ja: {
    levels: {
      workspace: "ワークスペース",
      agent: "エージェント",
      none: "なし",
    },
    ends: {
      done: "完了",
      echo_cut: "応答に値があり切断",
      upstream_failed: "相手サーバーで切断",
      client_closed: "セッションが切断",
    },
    headings: [
      "送信時刻 (UTC)",
      "エージェント",
      "シークレット",
      "付いた値の種類",
      "メソッド",
      "接続先",
      "パス",
      "ステータス",
      "終わり方",
      "送信バイト",
      "受信バイト",
      "依頼した人",
      "セッションID",
      "再確認",
    ],
    recheck: "再確認した同じリクエスト",
  },
};

export const egressRequestsHeading = (locale: UserLocale): string =>
  csvHeading(WORDS[locale].headings);

/** A line for each request; nothing after a path's `?`, not even a name. */
export const egressRequestsLines = (
  locale: UserLocale,
  requests: readonly EgressRequestLine[],
): string =>
  requests
    .map((request) =>
      csvLine([
        request.allowed_at.slice(0, 19).replace("T", " "),
        request.agent_name ?? request.agent_id,
        request.connection_name,
        WORDS[locale].levels[request.key_level],
        request.method,
        `${request.host}:${request.port}`,
        request.path.split("?", 1)[0] ?? "",
        request.status,
        request.end_reason && WORDS[locale].ends[request.end_reason],
        request.bytes_sent,
        request.bytes_received,
        request.requester_name,
        request.session_id,
        request.recheck_of === undefined ? null : WORDS[locale].recheck,
      ]),
    )
    .join("");
