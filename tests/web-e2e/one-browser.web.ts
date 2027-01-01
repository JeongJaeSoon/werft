import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { type Console, openPage, startConsole } from "./harness.ts";

/**
 * Every console of a run shares one browser, so what a test signs in to or
 * stores has to end with that test's page.
 */

let site: Console;
beforeAll(async () => {
  site = await startConsole();
});
afterAll(() => site?.close());

const open = async () => {
  const page = await openPage(site, { trace: false });
  await page.goto(site.url);
  await page.getByRole("main").waitFor();
  return page;
};

/** What the page's origin holds under the name the first test uses. */
const left = (page: Page) =>
  page.evaluate(async () => ({
    cookie: document.cookie.includes("left-behind"),
    local: localStorage.getItem("left-behind"),
    session: sessionStorage.getItem("left-behind"),
    databases: (await indexedDB.databases()).filter(
      ({ name }) => name === "left-behind",
    ).length,
    caches: await caches.has("left-behind"),
  }));

let first: Browser | null;

test("a test signs in and stores things, and leaves its page open", async () => {
  const page = await open();
  first = page.context().browser();
  await page.evaluate(async () => {
    // biome-ignore lint/suspicious/noDocumentCookie: the plain way is the point
    document.cookie = "left-behind=1; path=/";
    localStorage.setItem("left-behind", "1");
    sessionStorage.setItem("left-behind", "1");
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("left-behind");
      request.onsuccess = resolve;
      request.onerror = reject;
    });
    await caches.open("left-behind");
  });
  expect(await left(page)).toEqual({
    cookie: true,
    local: "1",
    session: "1",
    databases: 1,
    caches: true,
  });
});

test("the next test, in the same browser and at the same address, sees none of it", async () => {
  const page = await open();
  expect(page.context().browser() === first).toBe(true);
  expect(await left(page)).toEqual({
    cookie: false,
    local: null,
    session: null,
    databases: 0,
    caches: false,
  });
});

test("another console uses the same browser, and closing it ends only its own pages", async () => {
  const mine = await open();
  const other = await startConsole();
  const page = await openPage(other, { trace: false });
  expect(page.context().browser() === first).toBe(true);
  await other.close();
  expect(page.isClosed()).toBe(true);
  expect(mine.isClosed()).toBe(false);
});
