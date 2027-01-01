import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { DEMO_FIXTURES, openPage, startConsole } from "./harness.ts";

/*
 * A console left open while the server is upgraded says so in one line, and
 * does nothing else until it is pressed.
 */

const NOW = Date.parse(DEMO_FIXTURES.recorded_at);
const OLD = "1798600000000-aaaaaaaa";
const NEW = "1798700000000-bbbbbbbb";
const AGENT = "00000000-0000-4000-8000-000200000001";

const line = (page: Page) => page.locator('[data-slot="new-version"]');
const ownBuild = (page: Page) =>
  page.locator('meta[name="werft-build"]').getAttribute("content");

/** The tab is come back to, and what it shows is read again. */
async function comeBack(page: Page) {
  const read = page.waitForResponse("**/v1/**");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  await read;
  await page.waitForTimeout(100);
}

/** A console whose page and reads come from the servers named. */
async function upgrade(
  run: (
    page: Page,
    url: string,
    servers: { page: string; api: () => string },
  ) => Promise<void>,
  { width = 1440, fixtures = DEMO_FIXTURES, locale = "ko-KR" } = {},
) {
  const servers = { page: OLD, api: () => OLD };
  const site = await startConsole({
    fixtures,
    now: () => NOW,
    builds: { page: () => servers.page, api: () => servers.api() },
  });
  try {
    const page = await openPage(site, { width, locale, trace: false });
    page.setDefaultTimeout(10_000);
    await run(page, site.url, servers);
  } finally {
    await site.close();
  }
}

/** Old and new answer in turn. */
const mixed = () => {
  let at = 0;
  return () => (at++ % 2 === 0 ? NEW : OLD);
};

describe("a console open while the server is upgraded", () => {
  for (const width of [1440, 390])
    test(`says so in one line, keeps what is being written, and goes once refreshed: ${width}`, async () => {
      await upgrade(
        async (page, url, servers) => {
          await page.goto(`${url}/dm/${AGENT}`);
          const draft = page.getByRole("textbox").first();
          await draft.fill("환불 문의를 정리해 주세요");
          await comeBack(page);
          expect(await line(page).count()).toBe(0);
          // Nothing stands before the page until there is something to say.
          const said = page.locator('#main > div > [aria-live="polite"]');
          expect(await said.count()).toBe(0);
          await page.evaluate(() => {
            new MutationObserver((_, watch) => {
              const region = document.querySelector(
                '#main > div > [aria-live="polite"]',
              );
              if (!region) return;
              document.body.dataset.cameWith = region.textContent ?? "";
              watch.disconnect();
            }).observe(document.body, { childList: true, subtree: true });
          });

          let loads = 0;
          page.on("load", () => {
            loads += 1;
          });
          Object.assign(servers, { page: NEW, api: mixed() });
          await comeBack(page);
          await line(page).waitFor();
          // Said once, in a region that was there before the words.
          expect(await said.count()).toBe(1);
          expect(
            await page.evaluate(() => document.body.dataset.cameWith),
          ).toBe("");
          expect(await said.innerText()).toContain("새 버전이 나왔습니다.");
          expect(await page.getByText("새 버전이 나왔습니다.").count()).toBe(1);
          expect(
            await line(page)
              .getByText("새 버전이 나왔습니다.")
              .evaluate((words) => {
                const all = document.createRange();
                all.selectNodeContents(words);
                return all.getClientRects().length;
              }),
          ).toBe(1);
          // Whichever server answers next, it stays.
          for (let turn = 0; turn < 4; turn += 1) {
            await comeBack(page);
            expect(await line(page).count()).toBe(1);
          }
          expect(await draft.inputValue()).toBe("환불 문의를 정리해 주세요");
          expect(loads).toBe(0);

          await line(page).getByRole("button", { name: "새로 고침" }).click();
          await page.waitForFunction(
            (build) =>
              document
                .querySelector('meta[name="werft-build"]')
                ?.getAttribute("content") === build,
            NEW,
          );
          await page.getByRole("textbox").first().waitFor();
          for (let turn = 0; turn < 4; turn += 1) await comeBack(page);
          expect(await line(page).count()).toBe(0);
          expect(loads).toBe(1);
        },
        { width },
      );
    }, 60_000);

  test("an open window stays, with what was typed in it", async () => {
    await upgrade(async (page, url, servers) => {
      await page.goto(`${url}/teams`);
      await page.getByRole("button", { name: "팀 만들기" }).click();
      const name = page.getByRole("dialog").getByRole("textbox").first();
      await name.fill("결제 팀");
      servers.api = () => NEW;
      await comeBack(page);
      await line(page).waitFor();
      expect(await name.inputValue()).toBe("결제 팀");
    });
  }, 30_000);

  test("a new page is not told of the old server that still answers", async () => {
    await upgrade(async (page, url, servers) => {
      Object.assign(servers, { page: NEW, api: mixed() });
      await page.goto(`${url}/teams`);
      await page.getByRole("button", { name: "팀 만들기" }).waitFor();
      for (let turn = 0; turn < 4; turn += 1) await comeBack(page);
      expect(await line(page).count()).toBe(0);
    });
  }, 30_000);

  test("refreshed onto the old server once more, it is quiet until the upgrade is over", async () => {
    await upgrade(async (page, url, servers) => {
      await page.goto(`${url}/teams`);
      servers.api = mixed();
      await comeBack(page);
      await comeBack(page);
      await line(page).getByRole("button").click();
      await page.getByRole("button", { name: "팀 만들기" }).waitFor();
      for (let turn = 0; turn < 4; turn += 1) await comeBack(page);
      expect(await ownBuild(page)).toBe(OLD);
      expect(await line(page).count()).toBe(0);
      await page.evaluate(() =>
        sessionStorage.setItem(
          "werft.refreshedAt",
          String(Date.now() - 6 * 60_000),
        ),
      );
      await comeBack(page);
      await comeBack(page);
      expect(await line(page).count()).toBe(1);
    });
  }, 30_000);

  test("the same console built again says nothing", async () => {
    await upgrade(async (page, url, servers) => {
      await page.goto(`${url}/teams`);
      servers.api = () => OLD.replace("1798600000000", "1798900000000");
      await page.getByRole("button", { name: "팀 만들기" }).waitFor();
      await comeBack(page);
      await comeBack(page);
      expect(await line(page).count()).toBe(0);
    });
  }, 30_000);

  for (const locale of ["ko-KR", "en-US", "ja-JP"])
    test(`stands over the other notices, none on another, on a phone: ${locale}`, async () => {
      const fixtures = structuredClone(DEMO_FIXTURES);
      // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
      const { user } = (fixtures.responses as any)["/v1/auth/me"].json;
      user.team_managers_made_at = "2026-12-15T00:00:00.000Z";
      // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
      (fixtures.responses as any)["/v1/notices"].json.items = [
        {
          id: "00000000-0000-4000-8000-0000000000a1",
          kind: "primary_owner_received",
          // The line leaves out what is two weeks old by the browser's clock.
          created_at: new Date().toISOString(),
          read: false,
          band: "first",
          icon: "crown",
          short: "Primary owner",
          who: [],
          fact: [],
          todo: null,
          title: [{ text: "You are now the primary owner" }],
          lines: [],
          note: null,
          more: [],
          links: [],
          open: null,
          ref: null,
        },
      ];
      await upgrade(
        async (page, url, servers) => {
          servers.api = () => NEW;
          await page.goto(`${url}/inbox`);
          await line(page).waitFor();
          const boxes = await page
            .locator(
              '[data-slot="new-version"], [data-slot="installation-notice"] > :not([aria-live]), [data-slot="notice-band"]',
            )
            .evaluateAll((all) =>
              all.map((one) => {
                const { top, bottom } = one.getBoundingClientRect();
                return { top, bottom };
              }),
            );
          expect(boxes.length).toBeGreaterThanOrEqual(3);
          for (const [at, box] of boxes.entries())
            expect(box.top).toBeGreaterThanOrEqual(boxes[at - 1]?.bottom ?? 0);
          // One line: no taller than its button and the padding around it.
          expect((boxes[0]?.bottom ?? 0) - (boxes[0]?.top ?? 0)).toBeLessThan(
            70,
          );
        },
        { width: 390, fixtures, locale },
      );
    }, 30_000);
});
