import { expect, test } from "bun:test";
import { notFoundScript } from "../apps/docs/src/lib/not-found-script";

/** Runs the 404 page's inline script and returns the language it leaves. */
function languageAt(
  pathname: string,
  stored: string | null,
  browser: string[],
) {
  const root = { lang: "", dataset: {}, classList: { add() {} } };
  const document = { documentElement: root, head: {}, title: "" };
  class Observer {
    observe() {}
  }
  new Function(
    "location",
    "localStorage",
    "navigator",
    "document",
    "MutationObserver",
    notFoundScript,
  )(
    { pathname },
    { getItem: (key: string) => (key === "theme" ? null : stored) },
    { languages: browser },
    document,
    Observer,
  );
  return root.lang;
}

test("an address under a language speaks it", () => {
  expect(languageAt("/ja/nope/", "en", ["ko-KR"])).toBe("ja");
  expect(languageAt("/en/no/such/page", null, ["ja"])).toBe("en");
});

test("an address without one takes the stored choice, the browser's, then Korean", () => {
  expect(languageAt("/nope/", "ja", ["en-US"])).toBe("ja");
  expect(languageAt("/nope/", null, ["fr", "en-US"])).toBe("en");
  expect(languageAt("/nope/", null, ["fr"])).toBe("ko");
});
