import { afterEach, describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { completeSlackInstallRequestSchema } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
} from "../../test-support/fake-api.ts";
import {
  appHarness,
  WAITING_SESSIONS,
} from "../../test-support/render-app.tsx";
import { slackCallbackValid } from "./slack-install-callback.tsx";

const { render, renderAt, screen, waitFor } = await appHarness();
const { createBrowserHistory } = await import("@tanstack/react-router");
const { App } = await import("../../app.tsx");
const { createServices } = await import("../../services.tsx");
const { fakeApi } = await import("../../test-support/fake-api.ts");
const CALLBACK = `/agents/${AGENT_ID}/slack/callback?state=state1&error=access_denied`;

const EXPIRED =
  "설치 링크가 만료됐거나 이미 사용됐습니다. Slack 화면에서 다시 설치하세요.";

let closeBrowser = () => {};
afterEach(() => {
  closeBrowser();
  closeBrowser = () => {};
});

/**
 * The app over the window's own history, as a browser runs it: the router
 * hears every replaceState on the window, the page's own included. A reload
 * is a new app at the address the window was left at.
 */
function openInBrowser(path: string, routes: Parameters<typeof fakeApi>[0]) {
  window.history.replaceState(null, "", path);
  const api = fakeApi({
    [WAITING_SESSIONS]: () => json(200, { items: [], next_cursor: null }),
    "GET /v1/pending-requests": () => json(200, { items: [], more: false }),
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    ...routes,
  });
  const services = createServices({
    baseUrl: "https://console.test",
    fetch: api.fetch,
    validate: "strict",
    leave: () => {},
  });
  const open = () => {
    const history = createBrowserHistory();
    const view = render(
      <App services={services} history={history} locale="ko" />,
    );
    closeBrowser = () => {
      view.unmount();
      history.destroy();
    };
  };
  open();
  return {
    posts: () => api.calls.filter((call) => call.method === "POST"),
    reload: () => {
      closeBrowser();
      open();
    },
  };
}

const shown = () => document.querySelector("output")?.textContent;
const EVENTS_URL_UNSET =
  "앱은 설치했지만 이벤트를 받을 https 주소가 없어 Slack 이벤트를 등록하지 못했습니다. 워크스페이스 Slack 설정에 이벤트 주소를 저장한 뒤 Slack 화면에서 다시 확인을 누르세요.";
const NOT_FINALIZED =
  "앱은 설치했지만 이벤트 등록과 채널 참여를 마치지 못했습니다. Slack 화면에서 이벤트 주소를 다시 확인하고 채널 상태를 확인하세요.";
const CONFIG_ERROR =
  "앱은 설치했지만 Slack이 앱의 토큰이나 권한을 거절해 채널을 확인하지 못했습니다. Slack 화면의 채널 목록에서 까닭을 확인하세요.";
const JOIN_FAILED =
  "앱은 설치했지만 봇이 채널에 참여하지 못했습니다. Slack 화면의 채널 목록에서 까닭을 확인하세요.";

function completed(): components["schemas"]["CompleteSlackInstallResponse"] {
  const id = "00000000-0000-4000-8000-000000000001";
  const at = "2026-10-24T00:00:00.000Z";
  const summary = {
    configured: false,
    last4: null,
    updated_at: null,
    updated_by: null,
  };
  return {
    slack_app: {
      id,
      kind: "agent",
      agent_id: AGENT_ID,
      state: "created",
      app_id: "A123",
      client_id: "123",
      redirect_url: `https://console.test/agents/${AGENT_ID}/slack/callback`,
      created_by_token_user: "U123",
      created_at: at,
      updated_at: at,
      secrets: {
        slack_signing_secret: summary,
        slack_client_secret: summary,
        slack_bot_token: summary,
      },
    },
    installation: {
      id,
      app_id: "A123",
      team_id: "T123",
      bot_user_id: "U123",
      status: "verified",
    },
    agent_identity: {
      id,
      agent_id: AGENT_ID,
      provider: "slack_bot",
      app_id: "A123",
      team_id: "T123",
      bot_user_id: "U123",
      credential_ref: "slack/bot",
      status: "active",
      revision: 0,
      created_by: null,
      created_at: at,
      revoked_at: null,
    },
    receipt_id: null,
    finalized: true,
    warnings: [],
    return_to: null,
  };
}

describe("Slack install callback", () => {
  test("keeps reinstall warnings visible even when event finalization succeeded", async () => {
    const result = completed();
    result.warnings = [{ code: "reinstall_required" }];
    const { history } = renderAt(CALLBACK, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "POST /v1/slack/install/complete": () => json(200, result),
    });
    await screen.findByText("재설치 필요");
    expect(history.location.pathname.endsWith("/slack/callback")).toBe(true);
    await waitFor(() =>
      expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
        "재설치 필요",
      ),
    );
  });

  test("returns a successful installation to the Slack tab", async () => {
    const { history } = renderAt(CALLBACK, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "POST /v1/slack/install/complete": () => json(200, completed()),
      [`GET /v1/agents/${AGENT_ID}/slack/app`]: () =>
        json(200, {
          slack_app: null,
          event_url: null,
          events: { state: "pending", checked_at: null, url: null },
          warnings: [],
          config_token: "active",
        }),
      [`GET /v1/agents/${AGENT_ID}/identities`]: () => json(200, { items: [] }),
    });
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/agents/${AGENT_ID}`),
    );
    expect(new URLSearchParams(history.location.search).get("tab")).toBe(
      "slack",
    );
    await waitFor(() =>
      expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
        "Slack에 앱을 설치했습니다.",
      ),
    );
    // Said once: the history entry no longer carries it.
    await waitFor(() =>
      expect(history.location.state.slackInstalled).toBeUndefined(),
    );
  });

  test("shows verification guidance when finalization is incomplete", async () => {
    const result = completed();
    result.finalized = false;
    result.warnings = [{ code: "events_url_unset" }];
    renderAt(CALLBACK, {
      "GET /v1/auth/me": () => json(200, me()),
      "POST /v1/slack/install/complete": () => json(200, result),
    });
    expect(await screen.findByText(EVENTS_URL_UNSET)).toBeDefined();
    // Not a plain success, and said once: the page's own output reads it.
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=toast]")?.textContent,
      ).toContain(EVENTS_URL_UNSET),
    );
    const toast = document.querySelector("[data-slot=toast]");
    expect(toast?.getAttribute("aria-hidden")).toBe("true");
    expect(toast?.hasAttribute("aria-live")).toBe(false);
  });
  for (const [code, message] of [
    ["SLACK_INSTALL_DENIED", "Slack에서 설치를 허용하지 않았습니다."],
    [
      "SLACK_INSTALL_STATE_INVALID",
      "설치 링크가 만료됐거나 이미 사용됐습니다.",
    ],
    [
      "SLACK_INSTALL_REJECTED",
      "Slack 앱이나 워크스페이스가 일치하지 않아 설치하지 못했습니다.",
    ],
  ] as const) {
    test(`shows ${code} once without retrying a spent state`, async () => {
      const { api } = renderAt(CALLBACK, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        "POST /v1/slack/install/complete": () =>
          apiError(409, code, "internal message"),
      });
      await screen.findByText((text) => text.startsWith(message));
      await waitFor(() =>
        expect(
          document
            .querySelector("[data-slot=toast]")
            ?.textContent?.startsWith(message),
        ).toBe(true),
      );
      expect(
        screen.getByRole("link", { name: "Slack 앱" }).getAttribute("href"),
      ).toBe(`/agents/${AGENT_ID}?tab=slack`);
      await waitFor(() =>
        expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
          1,
        ),
      );
      expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
        agent_id: AGENT_ID,
        state: "state1",
        error: "access_denied",
      });
      expect(document.body.textContent).not.toContain("internal message");
    });
  }
  test("shows a processing state until the single completion request answers", async () => {
    let finish = () => {};
    const response = new Promise<Response>((resolve) => {
      finish = () => resolve(apiError(409, "SLACK_INSTALL_DENIED", "denied"));
    });
    const { api } = renderAt(CALLBACK, {
      "GET /v1/auth/me": () => json(200, me()),
      "POST /v1/slack/install/complete": () => response,
    });
    await screen.findByText("준비 중…");
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        1,
      ),
    );
    finish();
    await screen.findByText(/Slack에서 설치를 허용하지 않았습니다/);
  });

  for (const search of [
    "state=state1&code=abc&error=access_denied",
    "state=state1",
    "code=abc",
    "state=state%201&code=abc",
  ])
    test(`a redirect the server would refuse (${search}) says to start again and sends nothing`, async () => {
      const { api } = renderAt(`/agents/${AGENT_ID}/slack/callback?${search}`, {
        "GET /v1/auth/me": () => json(200, me()),
        "POST /v1/slack/install/complete": () => json(200, completed()),
      });
      await screen.findByText(
        "설치 링크가 만료됐거나 이미 사용됐습니다. Slack 화면에서 다시 설치하세요.",
      );
      expect(
        screen.getByRole("link", { name: "Slack 앱" }).getAttribute("href"),
      ).toBe(`/agents/${AGENT_ID}?tab=slack`);
      expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    });

  test("the redirect check takes what the contract takes", () => {
    for (const search of [
      { state: "s-1_A", code: "a.b-c_1", error: undefined },
      { state: "s", code: undefined, error: "access_denied" },
      { state: "", code: "a", error: undefined },
      { state: "s", code: undefined, error: undefined },
      { state: "s", code: "a", error: "access_denied" },
      { state: "s", code: "a b", error: undefined },
      { state: "s", code: undefined, error: "Denied" },
      { state: "s".repeat(513), code: "a", error: undefined },
      { state: "s", code: "c".repeat(2049), error: undefined },
      { state: "s", code: undefined, error: "e".repeat(65) },
    ])
      expect(slackCallbackValid(search)).toBe(
        completeSlackInstallRequestSchema.safeParse({
          agent_id: AGENT_ID,
          state: search.state,
          ...(search.code === undefined ? {} : { code: search.code }),
          ...(search.error === undefined ? {} : { error: search.error }),
        }).success,
      );
  });
});

describe("Slack install callback over the browser's history", () => {
  const APPROVED = `/agents/${AGENT_ID}/slack/callback?state=state1&code=abc`;
  const COMPLETE = "POST /v1/slack/install/complete";

  test("an install that left something to do says what, after the page cleared its own address", async () => {
    const result = completed();
    result.finalized = false;
    result.warnings = [{ code: "events_url_unset" }];
    const { posts } = openInBrowser(APPROVED, {
      [COMPLETE]: () => json(200, result),
    });
    await waitFor(() => expect(shown()).toBe(EVENTS_URL_UNSET));
    expect(window.location.search).toBe("");
    expect(posts().map((call) => call.body)).toEqual([
      { agent_id: AGENT_ID, state: "state1", code: "abc" },
    ]);
  });

  type Warning = ReturnType<typeof completed>["warnings"][number]["code"];

  function approve(finalized: boolean, warnings: readonly Warning[]) {
    const result = completed();
    result.finalized = finalized;
    result.warnings = warnings.map((code) => ({ code }));
    return openInBrowser(APPROVED, {
      [COMPLETE]: () => json(200, result),
      [`GET /v1/agents/${AGENT_ID}/slack/app`]: () =>
        json(200, {
          slack_app: null,
          event_url: null,
          events: { state: "pending", checked_at: null, url: null },
          warnings: [],
          config_token: "active",
        }),
      [`GET /v1/agents/${AGENT_ID}/identities`]: () => json(200, { items: [] }),
    });
  }

  async function landsOnSlackTab(posts: () => unknown[]) {
    await waitFor(() =>
      expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
        "Slack에 앱을 설치했습니다.",
      ),
    );
    expect(window.location.pathname).toBe(`/agents/${AGENT_ID}`);
    expect(window.location.search).toBe("?tab=slack");
    expect(posts()).toHaveLength(1);
  }

  async function staysSaying(text: string, posts: () => unknown[]) {
    await waitFor(() => expect(shown()).toBe(text));
    expect(window.location.pathname).toBe(`/agents/${AGENT_ID}/slack/callback`);
    expect(document.body.textContent).not.toContain(
      "Slack에 앱을 설치했습니다.",
    );
    expect(posts()).toHaveLength(1);
  }

  test("an install with nothing left goes to the Slack tab and says so once", async () => {
    await landsOnSlackTab(approve(true, []).posts);
  });

  test("an install whose channels only wait for an invite goes to the Slack tab as installed", async () => {
    await landsOnSlackTab(
      approve(true, ["awaiting_invite", "awaiting_invite"]).posts,
    );
  });

  test("a channel the bot failed to join keeps the install on the callback page and points at the channel list", async () => {
    await staysSaying(
      JOIN_FAILED,
      approve(true, ["awaiting_invite", "join_failed"]).posts,
    );
  });

  test("a channel Slack's settings refused keeps the install on the callback page and says Slack refused the app", async () => {
    await staysSaying(
      CONFIG_ERROR,
      approve(true, ["awaiting_invite", "join_failed", "config_error"]).posts,
    );
  });

  test("events left unregistered keep the install on the callback page and ask for an events address", async () => {
    await staysSaying(
      EVENTS_URL_UNSET,
      approve(false, ["join_failed", "events_url_unset", "awaiting_invite"])
        .posts,
    );
  });

  test("a finalize that threw keeps the install on the callback page and says the steps did not finish", async () => {
    await staysSaying(NOT_FINALIZED, approve(false, ["finalize_failed"]).posts);
  });

  test("steps that did not finish keep the install on the callback page though only an invite is named", async () => {
    await staysSaying(NOT_FINALIZED, approve(false, ["awaiting_invite"]).posts);
  });

  test("a reinstall Slack asks for is said on the callback page, a waiting channel or not", async () => {
    await staysSaying(
      "재설치 필요",
      approve(true, ["reinstall_required", "awaiting_invite"]).posts,
    );
  });

  test("a state the server refuses says the link is spent and is not sent again", async () => {
    const { posts } = openInBrowser(APPROVED, {
      [COMPLETE]: () =>
        apiError(409, "SLACK_INSTALL_STATE_INVALID", "internal message"),
    });
    await waitFor(() => expect(shown()).toBe(EXPIRED));
    expect(window.location.search).toBe("");
    await waitFor(() =>
      expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
        EXPIRED,
      ),
    );
    expect(posts()).toHaveLength(1);
  });

  test.each([true, false])(
    "an install the key service kept from being stored says so, not that its end is unknown (retryable: %p)",
    async (retryable) => {
      openInBrowser(APPROVED, {
        [COMPLETE]: () => keyServiceError(retryable),
      });
      await waitFor(() => expect(shown()).toBe(KEY_SERVICE_SAID));
    },
  );

  test("an install Slack's consent screen refused says so", async () => {
    const { posts } = openInBrowser(CALLBACK, {
      [COMPLETE]: () => apiError(409, "SLACK_INSTALL_DENIED", "denied"),
    });
    await waitFor(() =>
      expect(shown()).toContain("Slack에서 설치를 허용하지 않았습니다."),
    );
    expect(posts().map((call) => call.body)).toEqual([
      { agent_id: AGENT_ID, state: "state1", error: "access_denied" },
    ]);
  });

  async function refusedUnsent(search: string) {
    const { posts } = openInBrowser(
      `/agents/${AGENT_ID}/slack/callback?${search}`,
      { [COMPLETE]: () => json(200, completed()) },
    );
    await waitFor(() => expect(shown()).toBe(EXPIRED));
    expect(window.location.search).toBe("");
    expect(posts()).toEqual([]);
  }

  test("a redirect with neither a code nor an error says to start again and sends nothing", async () => {
    await refusedUnsent("state=state1");
  });

  test("a redirect with both a code and an error says to start again and sends nothing", async () => {
    await refusedUnsent("state=state1&code=abc&error=denied");
  });

  test("a reload of the cleared address says to start again and does not send the spent state", async () => {
    const result = completed();
    result.warnings = [{ code: "reinstall_required" }];
    const { posts, reload } = openInBrowser(APPROVED, {
      [COMPLETE]: () => json(200, result),
    });
    await waitFor(() => expect(shown()).toBe("재설치 필요"));
    reload();
    await waitFor(() => expect(shown()).toBe(EXPIRED));
    expect(posts()).toHaveLength(1);
  });
});
