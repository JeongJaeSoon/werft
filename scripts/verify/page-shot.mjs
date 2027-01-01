#!/usr/bin/env node
// Capture pages of the web console's demo mode (T1: UI-only change, no stack),
// all in one browser. Needs a running `vite --mode demo`, and the repo's
// installed playwright-core. The browser is --browser-path, else Playwright's
// headless shell (`bunx playwright-core install chromium-headless-shell`).
//
//   page-shot.mjs [--browser-path <exe>] <base url> </path> <out.png> [full] [</path> <out.png> [full]]...
//   W=390 H=900 THEME=dark LOCALE=en page-shot.mjs http://127.0.0.1:6108 '/#/members' x.png
//   W=390,1280 THEME=light,dark page-shot.mjs http://127.0.0.1:6108 '/#/members' x.png
//
// W, THEME and LOCALE each take a list. When they make more than one picture
// of a path, each file is named for its own: x-390-dark-ko.png.
//
// Demo mode routes live in the hash. Prints the path, document
// scrollWidth/innerWidth (equal: no horizontal overflow) and any page error or
// console error the page raised.
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { egoServerName } from "./browser-path.mjs";

const {
  values: { "browser-path": browserPath },
  positionals: [base, ...rest],
} = parseArgs({
  options: { "browser-path": { type: "string" } },
  allowPositionals: true,
});
const shots = [];
while (rest.length > 0) {
  const [path, out] = rest.splice(0, 2);
  const fullPage = rest[0] === "full";
  if (fullPage) rest.shift();
  shots.push({ path, out, fullPage });
}
if (!shots.length || shots.some((s) => !s.path.startsWith("/") || !s.out)) {
  console.error(
    "usage: page-shot.mjs [--browser-path <exe>] <base url> </path> <out.png> [full] [</path> <out.png> [full]]...",
  );
  process.exit(2);
}
const height = Number(process.env.H ?? 900);
const list = (value, fallback) => (value ?? fallback).split(",");
const views = list(process.env.W, "1280").flatMap((width) =>
  list(process.env.THEME, "light").flatMap((theme) =>
    list(process.env.LOCALE, "ko").map((locale) => ({
      width: Number(width),
      theme: theme === "dark" ? "dark" : "light",
      locale,
    })),
  ),
);

async function shoot(browser, { path, out, fullPage }, view) {
  const { width, theme, locale } = view;
  // A context of its own: nothing an earlier page stored is here.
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
  const name = `-${width}-${theme}-${locale}`;
  await page.screenshot({
    path: views.length > 1 ? out.replace(/(\.\w+)?$/, `${name}$1`) : out,
    fullPage,
  });
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  console.log(`${path} ${theme} ${locale} scrollWidth/innerWidth=${sw}/${iw}`);
  for (const e of errors) console.log(e);
  await page.close();
}

const browser = await chromium.launch({
  executablePath: browserPath,
  args: [egoServerName()],
});
try {
  for (const shot of shots)
    for (const view of views) await shoot(browser, shot, view);
} finally {
  await browser.close();
}
