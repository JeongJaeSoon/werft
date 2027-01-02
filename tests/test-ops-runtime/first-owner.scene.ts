import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSOLE_NAMES } from "@werft-ai/contracts/console-menu";
import { type Browser, chromium, type Page } from "playwright-core";
import { authEn } from "../../apps/web/src/i18n/auth.ts";
import { commonEn } from "../../apps/web/src/i18n/common.ts";
import type { BootstrapForm } from "../../apps/web/src/routes/bootstrap.tsx";
import {
  egoServerName,
  pickBrowserPath,
} from "../../scripts/verify/browser-path.mjs";

/**
 * The first account of a new single-server installation, in a real browser:
 * the setup link makes it, and it logs in, out and in again. For the
 * installation TEST_OPS_SCRIPT manages, whose console is at E2E_API_URL and
 * which has no owner yet. The account is random, and neither the link nor the
 * password is printed: no trace is kept, and an error is stripped of both.
 */
const script = process.env.TEST_OPS_SCRIPT ?? "";
const origin = process.env.E2E_API_URL ?? "";
const random = randomBytes(6).toString("hex");
const email = `owner-${random}@example.test`;
const name = `Owner ${random}`;
const password = randomBytes(18).toString("base64url");
const secrets = [password];
const directory = mkdtempSync(join(tmpdir(), "first-owner-"));
let browser: Browser;

beforeAll(async () => {
  const executablePath =
    process.env.WEB_E2E_BROWSER || pickBrowserPath(undefined);
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [egoServerName()],
    headless: true,
  });
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true, force: true });
});

/** The setup link, as an operator gets it. */
async function setupLink(): Promise<string> {
  const file = join(directory, "link.json");
  const run = Bun.spawn(
    [script, "setup-link", "--email", email, "--out", file],
    { stdout: "ignore", stderr: "inherit" },
  );
  expect(await run.exited).toBe(0);
  const { accept_url: link } = JSON.parse(readFileSync(file, "utf8")) as {
    accept_url: string;
  };
  secrets.push(link.replace(/^.*#setup=/, ""));
  expect(link.startsWith(`${origin}/`)).toBe(true);
  return link;
}

async function logIn(page: Page, secret: string) {
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(secret);
  await page.locator("form button[type=submit]").click();
}

/** The console's first screen, with the account that is logged in. */
async function firstScreen(page: Page) {
  await page
    .getByRole("heading", { level: 1, name: CONSOLE_NAMES.home.en })
    .waitFor();
  expect(new URL(page.url()).pathname).toBe("/");
  return page.getByRole("button", { name: new RegExp(`^${name}`) });
}

async function scene(page: Page) {
  // What the server says of the browser's own session.
  const session = () =>
    page.evaluate(async () => (await fetch("/v1/auth/me")).status);

  await page.goto(await setupLink());
  // The screen's own type, so a field it gains or drops fails the typecheck of
  // the pull request that changes it: no other check there opens this scene.
  const filled: BootstrapForm = {
    email,
    display_name: name,
    password,
    workspace_name: `Workspace ${random}`,
  };
  for (const [field, value] of Object.entries(filled)) {
    await page.locator(`input[name=${field}]`).fill(value);
  }
  await page.locator("form button[type=submit]").click();
  await page.getByText(authEn["login.notice.created"]).waitFor();
  expect(await session()).toBe(401);
  console.log("the setup link made the first account; the login page is open");

  await logIn(page, password);
  const account = await firstScreen(page);
  expect(await session()).toBe(200);
  console.log("logged in: the first screen is open");

  await account.click();
  await page.getByRole("menuitem", { name: commonEn["common.logout"] }).click();
  await page.waitForURL((url) => url.pathname === "/login");
  expect(await session()).toBe(401);
  console.log("logged out: the login page is open");

  await logIn(page, randomBytes(18).toString("base64url"));
  await page.getByText(authEn["login.wrongCredentials"]).waitFor();
  expect(new URL(page.url()).pathname).toBe("/login");
  expect(await session()).toBe(401);
  console.log("a wrong password is refused: still on the login page");

  await logIn(page, password);
  await firstScreen(page);
  expect(await session()).toBe(200);
  console.log("logged in again: the first screen is open");
}

test("the first account is made by the setup link, and logs in, out and in again", async () => {
  const page = await browser.newPage({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(30_000);
  try {
    await scene(page);
  } catch (error) {
    let said = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) said = said.replaceAll(secret, "***");
    const { pathname } = new URL(page.url());
    throw new Error(`at ${pathname}: ${said}`);
  }
}, 180_000);
