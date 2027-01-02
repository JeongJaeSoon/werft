import { describe, expect, test } from "bun:test";
import { ApiError } from "@werft-ai/client";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider, type Locale } from "../i18n/i18n.tsx";
import { LoadFailure } from "./load-failure.tsx";

const draw = (error: unknown, locale: Locale = "ko", kept = false) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <LoadFailure error={error} kept={kept} onRetry={() => {}} />
    </I18nProvider>,
  );

describe("LoadFailure", () => {
  test("a first read leads with the code's guidance in the reader's language", () => {
    const error = new ApiError(503, "BACKEND_UNAVAILABLE", "down");
    const en = draw(error, "en");
    expect(en).toContain("Could not load this");
    expect(en).toContain("The server is unavailable — try again shortly.");
    expect(en).not.toContain("BACKEND_UNAVAILABLE");
    expect(en).not.toMatch(/[가-힣]/);
    expect(draw(error, "ja")).not.toMatch(/[가-힣]/);
  });

  test("a code only the web client makes keeps its own words", () => {
    const html = draw(new ApiError(0, "NETWORK_ERROR", "offline"));
    expect(html).toContain("서버에 연결하지 못했습니다");
    expect(html).not.toContain("처리하지 못했습니다");
  });

  test("a code there are no words for is shown, and an answer without one is not", () => {
    // From a server newer than this console.
    const unheard = "BRAND_NEW" as ApiError["code"];
    for (const kept of [false, true]) {
      const html = draw(new ApiError(500, unheard, "new"), "ko", kept);
      expect(html).toContain("처리하지 못했습니다");
      expect(html).toContain("BRAND_NEW</code>");
      expect(draw(new ApiError(404, "UNKNOWN", ""), "ko", kept)).not.toContain(
        "UNKNOWN",
      );
    }
  });

  test("a 5xx that names no code says its status, with the request's number when it has one", () => {
    for (const kept of [false, true]) {
      const said = (locale: Locale, requestId: string | null) =>
        draw(new ApiError(500, "UNKNOWN", "", { requestId }), locale, kept);
      expect(said("ko", "req-7")).toContain("서버 오류입니다(상태 코드 500)");
      expect(said("en", "req-7")).toContain("Server error (status 500)");
      expect(said("ja", "req-7")).toContain("ステータスコード 500");
      expect(said("ko", "req-7")).toContain("req-7</code>");
      expect(said("ko", null)).not.toContain("<code");
    }
  });

  test("with an earlier answer still shown it is an alert, not a whole state", () => {
    const html = draw(
      new ApiError(503, "BACKEND_UNAVAILABLE", "down"),
      "ko",
      true,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-variant="red"');
    expect(html).not.toContain("werft-state");
    expect(html).toContain("다시 시도");
  });
});
