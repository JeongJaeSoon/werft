import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page, Route } from "playwright-core";
import {
  apiError,
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";
import { AGENT, PROPOSAL, ROUTINE, withProposals } from "./proposals.ts";

/*
 * A button stands where it stood, as wide as it was, from before it is
 * pressed until its answer is read: what else would be under the finger is
 * another button.
 */

const NOW = Date.parse(DEMO_FIXTURES.recorded_at);

let linked: Console;
let unlinked: Console;
beforeAll(async () => {
  const start = (is: boolean) =>
    startConsole({ fixtures: withProposals(is), now: () => NOW });
  [linked, unlinked] = await Promise.all([start(true), start(false)]);
});
afterAll(async () => {
  await Promise.all([linked?.close(), unlinked?.close()]);
});

async function open(site: Console, path: string, width: number) {
  const page = await openPage(site, { width, locale: "ko-KR", trace: false });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`${site.url}${path}`);
  return page;
}

/** Holds the page's next write; the returned call lets it go. */
async function holdWrite(page: Page) {
  let arrived: (route: Route) => void = () => {};
  const write = new Promise<Route>((resolve) => {
    arrived = resolve;
  });
  await page.route("**/v1/**", (route) =>
    route.request().method() === "GET" ? route.fallback() : arrived(route),
  );
  return write;
}

describe("a proposal's [시작] and [넘기기]", () => {
  const PLACES = {
    "in the inbox": `/inbox?request=proposal:${PROPOSAL}`,
    "on its routine": `/agents/${AGENT}/routines/${ROUTINE}`,
  };
  const buttons = (page: Page) =>
    page.locator("[data-window-answers]:visible").first();
  const boxes = async (page: Page) => {
    const place = buttons(page);
    return Promise.all(
      ["시작", "넘기기"].map((name) =>
        place.getByRole("button", { name, exact: true }).boundingBox(),
      ),
    );
  };
  const said = (result: string, reason?: string) => (route: Route) =>
    route.fulfill({ json: { result, ...(reason ? { reason } : {}) } });
  const failed = (route: Route) => apiError(route, 500, "INTERNAL");
  const forbidden = (route: Route) => apiError(route, 403, "FORBIDDEN");

  for (const [where, path] of Object.entries(PLACES))
    for (const width of [390, 1440])
      for (const [press, what, answer] of [
        ["시작", "started", said("started")],
        ["시작", "expired", said("expired")],
        ["시작", "refused", said("refused", "not_allowed")],
        ["시작", "found unlinked", said("unavailable", "unlinked")],
        ["시작", "failed", failed],
        ["시작", "forbidden", forbidden],
        ["넘기기", "failed", failed],
        ["넘기기", "forbidden", forbidden],
      ] as const)
        test(`${where} at ${width}: ${press} ${what}`, async () => {
          const page = await open(linked, path, width);
          try {
            const place = buttons(page);
            const button = place.getByRole("button", {
              name: press,
              exact: true,
            });
            await button.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const write = holdWrite(page);
            const before = await boxes(page);
            await button.click();
            const route = await await write;
            expect(await boxes(page)).toEqual(before);
            await answer(route);
            await place.locator("[role=status], [role=alert]").waitFor();
            expect(await boxes(page)).toEqual(before);
          } finally {
            await page.context().close();
          }
        }, 30_000);

  test("on a phone they share the window's width, and an account not linked is told before a press without moving them", async () => {
    const shown = [];
    for (const site of [linked, unlinked]) {
      const page = await open(site, PLACES["in the inbox"], 390);
      const start = buttons(page).getByRole("button", { name: "시작" });
      await start.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      shown.push({
        boxes: await boxes(page),
        off: await start.getAttribute("aria-disabled"),
        link: await buttons(page)
          .getByRole("link", { name: "Slack 계정 연결" })
          .count(),
      });
      await page.context().close();
    }
    const [open_, off] = shown;
    const [first, second] = open_?.boxes ?? [];
    expect(first?.width).toBe((390 - 16 * 2 - 8) / 2);
    expect(second).toEqual({
      ...first,
      x: 16 + (first?.width ?? 0) + 8,
    } as typeof second);
    expect(off).toEqual({ boxes: open_?.boxes ?? [], off: "true", link: 1 });
    expect([open_?.off, open_?.link]).toEqual([null, 0]);
  }, 30_000);
});
