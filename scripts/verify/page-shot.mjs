#!/usr/bin/env node
// Capture one page of the web console's demo mode (T1: UI-only change, no
// stack). Needs a running `vite --mode demo`, and the repo's installed
// playwright-core. The browser is --browser-path, else ego lite when
// installed, else Playwright's own chromium (see browser-path.mjs).
//
//   page-shot.mjs [--browser-path <exe>] <base url> </path> <out.png> [full]
//   W=390 H=900 THEME=dark LOCALE=en page-shot.mjs http://127.0.0.1:6108 '/#/members' x.png
//
// Demo mode routes live in the hash. Prints the path, document
// scrollWidth/innerWidth (equal: no horizontal overflow) and any page error or
// console error the page raised.
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { egoServerName, pickBrowserPath } from "./browser-path.mjs";

const {
  values: { "browser-path": browserPath },
  positionals: [base, path, out, full],
} = parseArgs({
  options: { "browser-path": { type: "string" } },
  allowPositionals: true,
});
if (!base || !path?.startsWith("/") || !out) {
  console.error(
    "usage: page-shot.mjs [--browser-path <exe>] <base url> </path> <out.png> [full]",
  );
  process.exit(2);
}
const width = Number(process.env.W ?? 1280);
const height = Number(process.env.H ?? 900);
const theme = process.env.THEME === "dark" ? "dark" : "light";
const locale = process.env.LOCALE ?? "ko";

const browser = await chromium.launch({
  executablePath: pickBrowserPath(browserPath),
  args: [egoServerName()],
});
try {
  const page = await browser.newPage({
    viewport: { width, height },
    colorScheme: theme,
    locale,
    isMobile: width < 600,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  await page.goto(new URL(path, base).href, { waitUntil: "load" });
  await page.locator("#root > *").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  // First paint is not the wanted state: demo data arrives later. SETTLE
  // overrides the pause.
  await page.waitForTimeout(Number(process.env.SETTLE ?? 1500));
  await page.screenshot({ path: out, fullPage: full === "full" });
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  console.log(`${path} ${theme} ${locale} scrollWidth/innerWidth=${sw}/${iw}`);
  for (const e of errors) console.log(e);
} finally {
  await browser.close();
}
