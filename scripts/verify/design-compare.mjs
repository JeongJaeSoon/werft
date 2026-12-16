#!/usr/bin/env node
// Design check for one screen: shoot the prototype page and the web demo
// route under the same width, language and theme, measure design-values.mjs
// VALUES on both by data-slot name, and judge them. Needs a running
// `vite --mode demo` (see page-shot.mjs); the browser is --browser-path, else
// ego lite (browser-path.mjs).
//
//   design-compare.mjs --proto <site>/usage.html --demo http://127.0.0.1:6108 \
//     --route '/#/operations/usage' --screen usage --out <dir> \
//     [--widths 1440,1280,390] [--locales ko,en,ja] [--themes light,dark] \
//     [--example-data] [--browser-path <exe>]
//
// Writes into --out, per width, locale and theme: <screen>-proto-*.png,
// <screen>-impl-*.png, <screen>-side-*.png (prototype left, console right),
// <screen>-diff-*.png (differing pixels red over a faded console shot); and
// values.json, values.md. Exits 1 unless every value passes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { pickBrowserPath } from "./browser-path.mjs";
import {
  combos,
  count,
  DEFAULTS,
  judge,
  measureInPage,
  toMarkdown,
  VALUES,
} from "./design-values.mjs";

const { values: opt } = parseArgs({
  options: {
    proto: { type: "string" },
    demo: { type: "string" },
    route: { type: "string" },
    screen: { type: "string" },
    out: { type: "string" },
    widths: { type: "string", default: DEFAULTS.widths },
    locales: { type: "string", default: DEFAULTS.locales },
    themes: { type: "string", default: DEFAULTS.themes },
    "example-data": { type: "boolean", default: false },
    "browser-path": { type: "string" },
  },
});
if (
  !opt.proto ||
  !opt.demo ||
  !opt.route?.startsWith("/") ||
  !opt.screen ||
  !opt.out ||
  // The name becomes part of every file name under --out.
  !/^[\w-]+$/.test(opt.screen)
) {
  console.error(
    "usage: design-compare.mjs --proto <file.html> --demo <base url> --route </#/path> --screen <name> --out <dir> [--widths] [--locales] [--themes] [--example-data] [--browser-path <exe>]",
  );
  process.exit(2);
}
const plan = combos(opt);
if (plan.length === 0 || plan.some((c) => !Number.isFinite(c.width))) {
  console.error(
    "--widths, --locales and --themes need at least one value each",
  );
  process.exit(2);
}
const HEIGHT = 900;
mkdirSync(opt.out, { recursive: true });

// One page per side. The prototype keeps language and theme in werft.*, the
// console in ap.*; ?theme= shows the prototype's theme without storage.
async function capture(browser, side, { width, locale, theme }, file) {
  const context = await browser.newContext({
    viewport: { width, height: HEIGHT },
    deviceScaleFactor: 1,
    colorScheme: theme,
    locale,
    isMobile: width < 600,
  });
  await context.addInitScript(
    ([l, t]) => {
      localStorage.setItem("werft.lang", l);
      localStorage.setItem("werft.theme", t);
      localStorage.setItem("ap.locale", l);
      localStorage.setItem("ap.theme", t);
    },
    [locale, theme],
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  try {
    if (side === "proto") {
      const url = pathToFileURL(resolve(opt.proto));
      url.searchParams.set("theme", theme);
      await page.goto(url.href, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
    } else {
      await page.goto(new URL(opt.route, opt.demo).href, { waitUntil: "load" });
      await page.locator("#root > *").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      // Demo data arrives after first paint; SETTLE overrides the pause.
      await page.waitForTimeout(Number(process.env.SETTLE ?? 1500));
    }
    const measured = await page.evaluate(measureInPage, VALUES);
    await page.screenshot({ path: file, fullPage: true });
    return { ...measured, errors };
  } finally {
    await context.close();
  }
}

// Side-by-side and diff pictures, drawn on a canvas in the same browser.
function composeInPage([a, b, gap]) {
  const load = (src) =>
    new Promise((ok, fail) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = fail;
      img.src = src;
    });
  const canvas = (w, h) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return [c, c.getContext("2d", { willReadFrequently: true })];
  };
  return Promise.all([load(a), load(b)]).then(([pa, pb]) => {
    const w = Math.max(pa.width, pb.width);
    const h = Math.max(pa.height, pb.height);
    const [side, s] = canvas(pa.width + gap + pb.width, h);
    s.fillStyle = "#808080";
    s.fillRect(0, 0, side.width, h);
    s.drawImage(pa, 0, 0);
    s.drawImage(pb, pa.width + gap, 0);
    const pixels = (img) => {
      const [, x] = canvas(w, h);
      x.drawImage(img, 0, 0);
      return x.getImageData(0, 0, w, h).data;
    };
    const da = pixels(pa);
    const db = pixels(pb);
    const [diff, d] = canvas(w, h);
    const out = d.createImageData(w, h);
    let changed = 0;
    for (let i = 0; i < da.length; i += 4) {
      const same =
        da[i] === db[i] &&
        da[i + 1] === db[i + 1] &&
        da[i + 2] === db[i + 2] &&
        da[i + 3] === db[i + 3];
      if (same) {
        const grey = 200 + Math.round((db[i] + db[i + 1] + db[i + 2]) / 3 / 5);
        out.data.set([grey, grey, grey, 255], i);
      } else {
        out.data.set([230, 0, 0, 255], i);
        changed++;
      }
    }
    d.putImageData(out, 0, 0);
    return {
      side: side.toDataURL("image/png"),
      diff: diff.toDataURL("image/png"),
      changed,
      total: w * h,
    };
  });
}

const png = (file) =>
  `data:image/png;base64,${readFileSync(file).toString("base64")}`;
const unpng = (url) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");

const browser = await chromium.launch({
  executablePath: pickBrowserPath(opt["browser-path"]),
});
const shots = [];
try {
  const composer = await browser.newPage();
  for (const when of plan) {
    const { width, locale, theme } = when;
    const tag = `${width}-${locale}-${theme}`;
    const file = (kind) => join(opt.out, `${opt.screen}-${kind}-${tag}.png`);
    const proto = await capture(browser, "proto", when, file("proto"));
    const impl = await capture(browser, "impl", when, file("impl"));
    const pic = await composer.evaluate(composeInPage, [
      png(file("proto")),
      png(file("impl")),
      16,
    ]);
    writeFileSync(file("side"), unpng(pic.side));
    writeFileSync(file("diff"), unpng(pic.diff));
    const rows = judge(proto, impl, {
      exampleData: opt["example-data"],
      when,
    });
    const n = count(rows);
    shots.push({
      screen: opt.screen,
      ...when,
      proto,
      impl,
      diffPixels: pic.changed,
      pixels: pic.total,
      rows,
    });
    console.log(
      `${tag} PASS ${n.PASS} FAIL ${n.FAIL} UNCONFIRMED ${n.UNCONFIRMED} diffPixels ${pic.changed}/${pic.total} errors proto ${proto.errors.length} impl ${impl.errors.length}`,
    );
  }
} finally {
  await browser.close();
}
const meta = {
  screen: opt.screen,
  proto: resolve(opt.proto),
  route: opt.route,
  exampleData: opt["example-data"],
};
writeFileSync(
  join(opt.out, "values.json"),
  `${JSON.stringify({ ...meta, shots }, null, 1)}\n`,
);
writeFileSync(join(opt.out, "values.md"), toMarkdown(shots));
const total = count(shots.flatMap((s) => s.rows));
console.log(
  `${join(opt.out, "values.md")} PASS ${total.PASS} FAIL ${total.FAIL} UNCONFIRMED ${total.UNCONFIRMED}`,
);
// A run that stopped short must not read as a pass.
const complete = shots.length === plan.length;
if (!complete)
  console.error(`only ${shots.length} of ${plan.length} combinations ran`);
process.exit(complete && total.FAIL === 0 && total.UNCONFIRMED === 0 ? 0 : 1);
