import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import {
  browserToSpawn,
  egoServerName,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/browser-path.mjs";
import {
  measureInPage,
  VALUES,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/design-values.mjs";

const exe: string = await browserToSpawn();
const dir = mkdtempSync(join(tmpdir(), "design-compare-e2e-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A page that takes its language and theme from localStorage the way the
// prototype (werft.*) and the console (ap.*) do. `ignoreKeys` makes it ignore
// them, as a renamed key would.
const page = (
  prefix: string,
  opts: { ignoreKeys?: boolean; throws?: boolean } = {},
) => `<!doctype html>
<html lang="ko"><body><div id="root"><div data-slot="page-frame" style="width:300px;height:20px">x</div></div>
<script>
  const lang = localStorage.getItem("${prefix}.${prefix === "werft" ? "lang" : "locale"}");
  const theme = localStorage.getItem("${prefix}.theme");
  ${opts.ignoreKeys ? "" : "if (lang) document.documentElement.lang = lang; if (theme) document.documentElement.dataset.theme = theme;"}
  ${opts.throws ? 'throw new Error("boom");' : ""}
</script></body></html>`;

describe.skipIf(!existsSync(exe))("measureInPage", () => {
  test("counts visible slots only, and reads colour as the painted value", async () => {
    const browser = await chromium.launch({
      executablePath: exe,
      args: [egoServerName()],
    });
    try {
      const p = await browser.newPage({
        viewport: { width: 800, height: 600 },
      });
      await p.setContent(`<html lang="ja" data-theme="dark"><body>
        <div data-slot="badge" style="border-radius:7px">shown</div>
        <div data-slot="badge" style="display:none">none</div>
        <div data-slot="badge" style="visibility:hidden">hidden</div>
        <div data-slot="badge" style="opacity:0">clear</div>
        <div style="opacity:0"><div data-slot="badge">inside clear</div></div>
        <div data-slot="status-dot" style="background:rgb(255,0,0);color:oklch(0.5 0 0)">d</div>
        <div data-slot="stat-card" style="background:#ff0000">e</div>
        </body></html>`);
      const m = await p.evaluate(measureInPage, VALUES);
      expect(m.slots.badge).toEqual([{ borderRadius: 7 }]);
      expect(m.lang).toBe("ja");
      expect(m.theme).toBe("dark");
      const [dot] = m.slots["status-dot"];
      expect(dot.background).toBe("rgba(255,0,0,255)");
      expect(dot.color).not.toBe("rgba(0,0,0,255)");
      expect(m.slots["stat-card"][0].background).toBe(dot.background);
      expect(m.innerWidth).toBe(800);
    } finally {
      await browser.close();
    }
  }, 60_000);
});

type Run = { code: number | null; out: string; md: string };
const run = (
  extra: string[],
  protoHtml: string,
  demoHtml: string,
  name: string,
) =>
  new Promise<Run>((resolve) => {
    const out = join(dir, name);
    const proto = join(dir, `${name}.html`);
    writeFileSync(proto, protoHtml);
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(demoHtml, { headers: { "content-type": "text/html" } }),
    });
    const child = spawn(
      "node",
      [
        "scripts/verify/design-compare.mjs",
        ...["--proto", proto, "--demo", `http://127.0.0.1:${server.port}`],
        ...["--route", "/#/x", "--screen", "t", "--out", out],
        ...["--browser-path", exe, ...extra],
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let text = "";
    child.stdout.on("data", (d) => {
      text += d;
    });
    child.stderr.on("data", (d) => {
      text += d;
    });
    child.on("exit", (code) => {
      server.stop(true);
      const md = existsSync(join(out, "values.md"))
        ? readFileSync(join(out, "values.md"), "utf8")
        : "";
      resolve({ code, out: text, md });
    });
  });
const one = ["--widths", "1440", "--locales", "en", "--themes", "dark"];

describe.skipIf(!existsSync(exe))("design-compare.mjs", () => {
  test("a matching pair passes, once per requested combination", async () => {
    const r = await run(
      ["--widths", "1440,390", "--locales", "en", "--themes", "dark"],
      page("werft"),
      page("ap"),
      "ok",
    );
    expect(r.code).toBe(0);
    expect(
      r.out.match(/PASS \d+ FAIL 0 UNCONFIRMED 0 diffPixels/g),
    ).toHaveLength(2);
    expect(r.md.split("\n")[0]).toBe("# 통과");
  }, 90_000);

  test("pages with no data-slot and a thrown error fail, not pass", async () => {
    const bare =
      "<!doctype html><html lang='en'><body><div id=root><p>x</p></div></body></html>";
    const r = await run(
      one,
      bare,
      `${bare}<script>throw new Error("boom")</script>`,
      "bare",
    );
    expect(r.code).toBe(1);
    expect(r.md).toContain("compared slots");
    expect(r.md).toContain("page error 1");
    expect(r.md.split("\n")[0]).not.toBe("# 통과");
  }, 90_000);

  test("a run with only unconfirmed values and no FAIL exits 1, not 0", async () => {
    // The prototype marks a page-frame the console does not: unconfirmed, no FAIL.
    const r = await run(
      one,
      page("werft"),
      page("ap").replace('data-slot="page-frame"', 'data-x="y"'),
      "unconfirmed",
    );
    expect(r.out).toContain("FAIL 0 UNCONFIRMED 1");
    expect(r.code).toBe(1);
  }, 90_000);

  test("a console that ignores the language key fails the shot", async () => {
    const r = await run(
      one,
      page("werft"),
      page("ap", { ignoreKeys: true }),
      "lang",
    );
    expect(r.code).toBe(1);
    expect(r.md).toContain("| page.lang | en | ko |  | FAIL |");
  }, 90_000);

  test("a page error alone fails the shot", async () => {
    const r = await run(
      one,
      page("werft"),
      page("ap", { throws: true }),
      "err",
    );
    expect(r.code).toBe(1);
    expect(r.md).toContain("page errors");
  }, 90_000);

  test("a screen name that leaves --out is refused before any browser starts", async () => {
    const r = await run(
      [...one, "--screen", "../x"],
      page("werft"),
      page("ap"),
      "esc",
    );
    expect(r.code).toBe(2);
  }, 30_000);

  test("an empty widths list is refused, not an empty pass", async () => {
    const r = await run(["--widths", ""], page("werft"), page("ap"), "empty");
    expect(r.code).toBe(2);
  }, 30_000);
});
