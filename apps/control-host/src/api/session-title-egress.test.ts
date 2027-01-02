import { describe, expect, test } from "bun:test";
import {
  sessionTitleDefaults,
  sessionTitleEgressUrlFromEnv,
  sessionTitleUrl,
} from "./egress/egress-authorizer.ts";

test("an installation with the address left out has no model name sessions until an owner says so", () => {
  for (const env of [{}, { SESSION_TITLE_EGRESS_URL: "" }])
    expect(sessionTitleDefaults(env)).toEqual({
      session_title_by_model: false,
    });
  expect(
    sessionTitleDefaults({
      SESSION_TITLE_EGRESS_URL: "http://egress-proxy:3129",
    }),
  ).toEqual({ session_title_by_model: true });
});

test("a title call goes to the address given, else where the proxies tell theirs", () => {
  const proxies = { host: "proxy-pods", port: 3129 };
  expect(sessionTitleUrl("http://egress-proxy:3129/", proxies)).toBe(
    "http://egress-proxy:3129/",
  );
  expect(sessionTitleUrl(null, proxies)).toBe("http://proxy-pods:3129/");
  expect(sessionTitleUrl(null, null)).toBeNull();
});

describe("sessionTitleEgressUrlFromEnv", () => {
  test("unset or empty is no address", () => {
    expect(sessionTitleEgressUrlFromEnv({})).toBeNull();
    expect(
      sessionTitleEgressUrlFromEnv({ SESSION_TITLE_EGRESS_URL: "" }),
    ).toBeNull();
  });

  test("an http URL is taken as given", () => {
    expect(
      sessionTitleEgressUrlFromEnv({
        SESSION_TITLE_EGRESS_URL: "http://egress-proxy:3129",
      }),
    ).toBe("http://egress-proxy:3129/");
  });

  test("anything else stops the start", () => {
    expect(() =>
      sessionTitleEgressUrlFromEnv({ SESSION_TITLE_EGRESS_URL: "egress:3129" }),
    ).toThrow("not an http(s) URL");
  });
});
