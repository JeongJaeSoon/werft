import type { Locale } from "@werft-ai/react";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { fakeApi as FakeApi } from "./fake-api.ts";

export type Routes = Parameters<typeof FakeApi>[0];

export const WAITING_SESSIONS = "GET /v1/sessions?status=needs_input";

/**
 * The skill repository page's reads during a check, shortened in step: forty
 * reads to the end of the wait, as in production. A test crosses the whole
 * wait on a fake clock, and bun's fake clock must stay short of the test's own
 * timeout: see `polling` in settings-skill-repositories.test.tsx.
 */
export const REPOSITORY_WAIT_IN_TESTS = { pollMs: 120, waitMs: 4_800 } as const;

const ME_ROUTE = "GET /v1/auth/me";

/**
 * The fixture account's saved language is `ko`, the harness's default. A
 * console started in another language reads the account as having saved that
 * one, or the saved ko would win when the console opens. A fixture that saved
 * another language, or none, is left as it is.
 */
function savedAs(locale: Locale, route: Routes[string]): Routes[string] {
  return async (request, ...rest) => {
    const response = await route(request, ...rest);
    if (!response.ok) return response;
    const body = (await response.clone().json()) as {
      user?: { locale?: unknown };
    };
    if (body.user?.locale !== "ko") return response;
    return new Response(
      JSON.stringify({ ...body, user: { ...body.user, locale } }),
      { status: response.status, headers: response.headers },
    );
  };
}

/** Back from another site: the browser restores the page as it was left. */
export function comeBack(): void {
  const shown = new Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  window.dispatchEvent(shown);
}

/**
 * The whole app at a path against a fake API. Call once per test file, at
 * the top level: the DOM has to exist before the router and Testing Library
 * load, so they are imported here, after setupDom.
 */
export async function appHarness() {
  const testing = await setupDom();
  // It decides once, as it loads, whether this is a server, where nothing is
  // read again on its own. An earlier file of the run may have loaded it with
  // no page.
  const { environmentManager } = await import("@tanstack/react-query");
  environmentManager.setIsServer(() => false);
  const { createMemoryHistory } = await import("@tanstack/react-router");
  const { App } = await import("../app.tsx");
  const { createServices } = await import("../services.tsx");
  const { fakeApi, installationConfig, json, SLACK_APPROVALS, slackApprovals } =
    await import("./fake-api.ts");
  const nothingWaiting: Routes = {
    [WAITING_SESSIONS]: () => json(200, { items: [], next_cursor: null }),
    "GET /v1/pending-requests": () =>
      json(200, { items: [], more: false, stopped_waits: [] }),
    "GET /v1/repository-docker-notices": () => json(200, { items: [] }),
    "GET /v1/repository-environments": () => json(200, { items: [] }),
    [`GET ${SLACK_APPROVALS}`]: () => json(200, slackApprovals([])),
    "GET /v1/task-proposals": () => json(200, { items: [], next_cursor: null }),
    "GET /v1/assistant": () => json(200, { assistant: null }),
    // Its rows stand on several of the workspace's screens.
    "GET /v1/installation-config": () => json(200, installationConfig()),
    "GET /v1/notices": () => json(200, { items: [] }),
    "POST /v1/invites/check": () =>
      json(200, { workspace_name: "Acme", email_hint: "k***@example.com" }),
  };

  // `null` leaves the language to the app: stored choice, then the browser.
  function renderAt(
    path: string,
    routes: Routes,
    locale: Locale | null = "ko",
    validate: "strict" | "warn" = "strict",
  ) {
    const api = fakeApi({
      ...nothingWaiting,
      ...routes,
      ...(locale && locale !== "ko" && routes[ME_ROUTE]
        ? { [ME_ROUTE]: savedAs(locale, routes[ME_ROUTE]) }
        : {}),
    });
    const left: string[] = [];
    const services = createServices({
      baseUrl: "https://console.test",
      fetch: api.fetch,
      // Every fake answer is held to the contract; production only warns.
      validate,
      eventRetry: { initialMs: 1, maxMs: 4 },
      repositoryWait: REPOSITORY_WAIT_IN_TESTS,
      // A failed read stays failed, as most tests expect; app.test.tsx
      // covers the retry on screen.
      readRetryDelaysMs: [],
      leave: (url) => left.push(url),
    });
    const history = createMemoryHistory({ initialEntries: [path] });
    const { container } = testing.render(
      <App
        services={services}
        history={history}
        {...(locale ? { locale } : {})}
      />,
    );
    return { api, history, services, container, left };
  }

  return { ...testing, renderAt };
}
