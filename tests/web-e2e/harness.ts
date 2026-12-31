import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import {
  WEB_BUILD_HEADER_NAME,
  WEB_BUILD_META_NAME,
} from "@werft-ai/contracts";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import {
  createDemoFetch,
  type DemoFixtures,
} from "../../apps/web/src/demo/fetch.ts";
import fixtures from "../../apps/web/src/demo/fixtures.json" with {
  type: "json",
};
import {
  egoServerName,
  pickBrowserPath,
} from "../../scripts/verify/browser-path.mjs";

/**
 * The built console (apps/web/dist, `vite build`) in a real browser against
 * the demo fixtures: the page's own fetch reaches this server, which answers
 * reads from apps/web/src/demo/fixtures.json the way the demo build does. A
 * scene answers what the fixtures cannot (a write, an error, a dropped
 * connection) with Playwright's `route`, so the fixtures stay as they are.
 */

const DIST = join(import.meta.dir, "../../apps/web/dist");

export type Console = {
  readonly url: string;
  readonly browser: Browser;
  close(): Promise<void>;
};

export const DEMO_FIXTURES = fixtures as DemoFixtures;

export async function startConsole(
  options: {
    readonly fixtures?: DemoFixtures;
    /** Answers as at this time instead of now: a fixed day, fixed dates. */
    readonly now?: () => number;
    /** Scrollbars that take room, as with "always show" set. */
    readonly scrollbars?: boolean;
    /** The build of the server that answers next: with the page, with a read. */
    readonly builds?: {
      readonly page: () => string;
      readonly api: () => string;
    };
  } = {},
): Promise<Console> {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(`no build at ${DIST}: run bun run --cwd apps/web build`);
  }
  const answer = createDemoFetch(
    options.fixtures ?? DEMO_FIXTURES,
    options.now ? { now: options.now } : {},
  );
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // The console's event streams stay open.
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/v1/")) {
        const response = await answer(request);
        if (options.builds)
          response.headers.set(WEB_BUILD_HEADER_NAME, options.builds.api());
        return response;
      }
      const path = normalize(join(DIST, url.pathname));
      if (path.startsWith(DIST) && url.pathname !== "/") {
        const file = Bun.file(path);
        if (await file.exists()) return new Response(file);
      }
      const page = Bun.file(join(DIST, "index.html"));
      if (!options.builds) return new Response(page);
      const named = new RegExp(
        `(name="${WEB_BUILD_META_NAME}" content=")[^"]+`,
      );
      return new Response(
        (await page.text()).replace(named, `$1${options.builds.page()}`),
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  // CI hands the pinned headless shell; elsewhere ego lite, never Chrome.
  const executablePath =
    process.env.WEB_E2E_BROWSER || pickBrowserPath(undefined);
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    ...(options.scrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}),
    args: [egoServerName()],
    headless: true,
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    browser,
    async close() {
      await browser.close();
      server.stop(true);
    },
  };
}

/** A page of its own context, in English and 1440×900 unless told, traced. */
export async function openPage(
  console: Console,
  view: {
    readonly locale?: string;
    readonly width?: number;
    readonly height?: number;
    readonly trace?: boolean;
  } = {},
): Promise<Page> {
  const context = await console.browser.newContext({
    locale: view.locale ?? "en-US",
    viewport: { width: view.width ?? 1440, height: view.height ?? 900 },
  });
  if (view.trace !== false) {
    await context.tracing.start({ screenshots: true, snapshots: true });
  }
  return context.newPage();
}

/** Ends a page's context, its trace kept in WEB_E2E_OUT when that is set. */
export async function closePage(page: Page, name: string) {
  const out = process.env.WEB_E2E_OUT;
  await page
    .context()
    .tracing.stop(
      out ? { path: join(out, `${name.replace(/\W+/g, "-")}.zip`) } : {},
    );
  await page.context().close();
}

/** The API's error body. */
export function apiError(
  route: Route,
  status: number,
  code: string,
  message = code,
) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({
      error: {
        code,
        message,
        retryable: status >= 500,
        request_id: "req-web-e2e",
        details: null,
      },
    }),
  });
}
