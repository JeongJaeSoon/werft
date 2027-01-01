import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { DemoFixtures } from "../../apps/web/src/demo/fetch.ts";
import { en } from "../../apps/web/src/i18n/en.ts";
import {
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "../web-e2e/harness.ts";
import { comparePngs, MAX_CHANGED_SHARE } from "./compare.ts";
import slackNoHome from "./slack-no-home.json" with { type: "json" };

/**
 * The demo console's main screens at three widths in three languages against
 * the images in baseline/, plus what a picture would not say: no screen
 * scrolls sideways, every settings screen starts its breadcrumb at the same
 * x, and an agent with no Slack home channel shows no channel table and no
 * emergency stop. WEB_SNAPSHOTS_UPDATE=1 writes the taken images under
 * WEB_SNAPSHOTS_OUT/baseline instead of comparing; a reviewer other than the
 * worker who made them checks them before they are committed.
 */

const BASELINE = join(import.meta.dir, "baseline");
const OUT = process.env.WEB_SNAPSHOTS_OUT;
const UPDATE = process.env.WEB_SNAPSHOTS_UPDATE === "1";
const AT = Date.parse(DEMO_FIXTURES.recorded_at);
const AGENT = "00000000-0000-4000-8000-000200000001";
const TIMEOUT = 300_000;

const LOCALES = ["ko-KR", "en-US", "ja-JP"] as const;
const WIDTHS = [1440, 2560, 390] as const;
const AGENT_TABS = [
  "overview",
  "general",
  "permissions",
  "memory",
  "routines",
  "slack",
  "github",
  "conversations",
] as const;
/** The settings screens the sidebar's settings item opens onto. */
const SETTINGS = {
  "settings-workspace": "/settings/workspace",
  "settings-login": "/settings/workspace/login",
  "settings-api-keys": "/settings/workspace/api-keys",
  "settings-model-connections": "/settings/workspace/model-connections",
  "settings-mcp-servers": "/settings/workspace/mcp-servers",
  "settings-skills": "/settings/workspace/skills",
} as const;
const SCREENS: Record<string, string> = {
  home: "/",
  agents: "/agents",
  ...Object.fromEntries(
    AGENT_TABS.map((tab) => [
      `agent-${tab}`,
      tab === "overview" ? `/agents/${AGENT}` : `/agents/${AGENT}?tab=${tab}`,
    ]),
  ),
  ...SETTINGS,
};

let site: Console;

beforeAll(async () => {
  site = await startConsole({ now: () => AT });
});
afterAll(async () => {
  await site?.close();
});

/** A page whose clock reads the fixtures' recording time. */
async function frozenPage(
  console: Console,
  view: { readonly locale: string; readonly width: number },
) {
  const page = await openPage(console, { ...view, trace: false });
  await page.clock.setFixedTime(new Date(AT));
  return page;
}

async function settle(page: Page, path: string) {
  await page.goto(`${site.url}${path}`);
  await page.getByRole("main").waitFor();
  // A part the demo has no recording for stays a skeleton or ends in its
  // error after the client's retries: shot once it stops changing.
  await page
    .waitForFunction(
      () => !document.querySelector('[aria-busy="true"]'),
      undefined,
      { timeout: 3_000 },
    )
    .catch(() => console.log(`still loading after 3 s: ${path}`));
  await page.evaluate(async () => {
    await document.fonts.ready;
    // A tab strip scrolls to its active tab once, on mount: before or after
    // the fonts arrived, a few pixels apart. Land it again from the start.
    const tab = document.querySelector('[role="tab"][data-state="active"]');
    for (let box = tab?.parentElement; box; box = box.parentElement)
      box.scrollLeft = 0;
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

/** The screen once two shots half a second apart are the same. */
async function stableShot(page: Page, path: string, part?: Locator) {
  const shot = () =>
    (part ?? page).screenshot({ animations: "disabled", caret: "hide" });
  let last = await shot();
  for (let tries = 0; tries < 20; tries += 1) {
    await page.waitForTimeout(500);
    const next = await shot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error(`${path} kept changing for 10 s`);
}

function write(path: string, bytes: Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  return Bun.write(path, bytes);
}

/** What the taken image fails of its baseline; kept under OUT when it does. */
async function compared(
  page: Page,
  name: string,
  file: string,
  taken: Buffer,
): Promise<string[]> {
  if (UPDATE) {
    if (OUT) await write(join(OUT, "baseline", file), taken);
    return [];
  }
  const expected = Bun.file(join(BASELINE, file));
  if (!(await expected.exists())) {
    if (OUT) await write(join(OUT, "actual", file), taken);
    return [`${name}: no baseline ${file}`];
  }
  const result = await comparePngs(
    page,
    Buffer.from(await expected.arrayBuffer()),
    taken,
  );
  const share = result.changed / (result.width * result.height);
  if (!result.sizes && share <= MAX_CHANGED_SHARE) return [];
  if (OUT) {
    await write(join(OUT, "actual", file), taken);
    if (result.diff) await write(join(OUT, "diff", file), result.diff);
  }
  return [
    `${name}: ${result.sizes ?? `${result.changed} pixels changed (${(share * 100).toFixed(3)}%)`}`,
  ];
}

for (const locale of LOCALES) {
  for (const width of WIDTHS) {
    test(
      `${locale} at ${width}: each main screen matches its baseline and none scrolls sideways`,
      async () => {
        const page = await frozenPage(site, { locale, width });
        const failures: string[] = [];
        const crumbs: Record<string, number> = {};
        try {
          for (const [name, path] of Object.entries(SCREENS)) {
            await settle(page, path);
            const overflow = await page.evaluate(() => ({
              scroll: document.documentElement.scrollWidth,
              client: document.documentElement.clientWidth,
            }));
            if (overflow.scroll > overflow.client) {
              failures.push(
                `${name}: scrollWidth ${overflow.scroll} > clientWidth ${overflow.client}`,
              );
            }
            const first = page
              .locator('[data-slot="page-breadcrumb"] li')
              .first();
            // A phone hides the trail; only a shown one has an x to compare.
            if (name in SETTINGS && (await first.isVisible())) {
              crumbs[name] = await first.evaluate(
                (node) => node.getBoundingClientRect().x,
              );
            }
            failures.push(
              ...(await compared(
                page,
                name,
                join(locale, String(width), `${name}.png`),
                await stableShot(page, path),
              )),
            );
          }
        } finally {
          await page.context().close();
        }
        console.log(
          `breadcrumb x ${locale} ${width}: ${JSON.stringify(crumbs)}`,
        );
        const xs = new Set(Object.values(crumbs));
        const shown = Object.keys(crumbs).length;
        if (xs.size > 1 || (width >= 1440 && shown !== 6)) {
          failures.push(
            `settings breadcrumbs start at different x, or ${6 - shown} of six are not shown: ${JSON.stringify(crumbs)}`,
          );
        }
        expect(failures).toEqual([]);
      },
      TIMEOUT,
    );
  }
}

/** Every kind of a setting's field, as packages/ui's own gallery draws it. */
test(
  "each kind of a setting's field is as wide as its kind says, on a PC, a tablet and a phone",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "setting-inputs-"));
    const built = Bun.spawnSync(
      [
        ...["bun", "--bun", "vite", "build"],
        ...["--config", "src/__fixtures__/vite.config.ts"],
        ...["--outDir", folder, "--emptyOutDir", "--logLevel", "error"],
      ],
      { cwd: join(import.meta.dir, "../../packages/ui"), env: Bun.env },
    );
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const file = Bun.file(join(folder, new URL(request.url).pathname));
        return (await file.exists())
          ? new Response(file)
          : new Response(null, { status: 404 });
      },
    });
    const failures: string[] = [];
    try {
      expect([built.exitCode, built.stderr.toString()]).toEqual([0, ""]);
      for (const [width, full] of [
        [1440, 448],
        [820, 448],
        [390, 358],
      ] as const) {
        const page = await frozenPage(site, { locale: "ko-KR", width });
        try {
          const path = `http://127.0.0.1:${server.port}/demo.html?only=setting-inputs`;
          await page.goto(path);
          const fields = page.locator("[data-slot=setting-inputs]");
          await fields.waitFor();
          await page.evaluate(() => document.fonts.ready);
          const wide = await fields.evaluate((all) =>
            Object.fromEntries(
              [...all.querySelectorAll<HTMLElement>("[data-kind]")].map(
                (field) => [
                  field.dataset.kind,
                  field
                    .querySelector("input, select, textarea")
                    ?.getBoundingClientRect().width,
                ],
              ),
            ),
          );
          const meant = {
            number: 160,
            choice: full,
            text: full,
            address: full,
            lines: full,
            secret: full,
          };
          if (!Bun.deepEquals(wide, meant))
            failures.push(`${width}: ${JSON.stringify(wide)}`);
          failures.push(
            ...(await compared(
              page,
              `setting-inputs at ${width}`,
              join("ui", String(width), "setting-inputs.png"),
              // Of the whole window, one field's width is too small a share.
              await stableShot(page, path, fields),
            )),
          );
        } finally {
          await page.context().close();
        }
      }
    } finally {
      server.stop(true);
      rmSync(folder, { recursive: true, force: true });
    }
    expect(failures).toEqual([]);
  },
  TIMEOUT,
);

/** The first change made in each part of the roles screen. */
const FIRST_CHANGES: Record<string, (page: Page) => Promise<unknown>> = {
  "new-role": async (page) => {
    await page
      .getByRole("tab", { name: en["permissions.edit"], exact: true })
      .click();
    await page
      .getByRole("button", { name: en["permissions.createRole"], exact: true })
      .click();
  },
  "role-name": async (page) => {
    await page
      .getByRole("tab", { name: en["permissions.edit"], exact: true })
      .click();
    // Beside the list on a wide screen, over it on a phone.
    const name = page.getByRole("textbox", {
      name: en["permissions.name"],
      exact: true,
    });
    if (!(await name.isVisible()))
      await page
        .getByRole("table", { name: en["permissions.ownRoles"] })
        .getByRole("button")
        .first()
        .click();
    await name.fill("Audit");
  },
  "assigned-rule": (page) => allowFirst(page, "permissions.targets.user"),
  "assigned-team": (page) => allowFirst(page, "permissions.targets.team"),
};

/** Allows the first listed member or team the first permission. */
async function allowFirst(
  page: Page,
  tab: "permissions.targets.user" | "permissions.targets.team",
) {
  await page.getByRole("tab", { name: en[tab], exact: true }).click();
  const allow = page.getByRole("button", {
    name: en["permissions.allow"],
    exact: true,
  });
  if (!(await allow.first().isVisible()))
    await page.locator("main table").getByRole("button").first().click();
  await allow.first().click();
}

for (const width of [1440, 390] as const) {
  test(
    `the roles screen keeps its content once something is changed, at ${width}`,
    async () => {
      const failures: string[] = [];
      for (const [name, change] of Object.entries(FIRST_CHANGES)) {
        const page = await frozenPage(site, { locale: "en-US", width });
        try {
          await settle(page, "/settings/workspace/permissions");
          await change(page);
          const screen = `permissions-${name}`;
          const taken = await stableShot(page, screen);
          const height = await page
            .locator('main [role="tabpanel"][data-state="active"]')
            .evaluate((panel) => panel.getBoundingClientRect().height);
          if (height < 100)
            failures.push(`${screen}: the panel is ${height}px`);
          failures.push(
            ...(await compared(
              page,
              screen,
              join("en-US", String(width), `${screen}.png`),
              taken,
            )),
          );
        } finally {
          await page.context().close();
        }
      }
      expect(failures).toEqual([]);
    },
    TIMEOUT,
  );
}

/** The demo fixtures with the Slack piece over them. */
function withSlack(home: boolean): DemoFixtures {
  const path = `/v1/agents/${AGENT}`;
  return {
    ...DEMO_FIXTURES,
    responses: {
      ...DEMO_FIXTURES.responses,
      ...slackNoHome,
      ...(home
        ? {
            [`${path}/slack-bindings`]: {
              status: 200,
              json: {
                items: [
                  {
                    id: "00000000-0000-4000-8000-000900000003",
                    workspace_id: "00000000-0000-4000-8000-000000000002",
                    owner_id: "00000000-0000-4000-8000-000000000002",
                    surface: "slack",
                    installation_id: "00000000-0000-4000-8000-000900000002",
                    external_surface_id: "C0HOME",
                    surface_kind: "public_channel",
                    agent_id: AGENT,
                    mode: "on",
                    listen: "free",
                    m1_judgments_per_hour: 12,
                    report_mode: null,
                    ceiling: { actions: ["session.read"], disclosure: "none" },
                    home: true,
                    memory_write_policy: "deny",
                    status: "ready",
                    muted: false,
                    revision: 0,
                    created_at: "2026-12-01T00:00:00.000Z",
                    revoked_at: null,
                  },
                ],
              },
            },
            [`${path}/slack-channels`]: {
              status: 200,
              json: {
                items: [{ id: "C0HOME", name: "general", state: "known" }],
              },
            },
          }
        : {}),
    },
  };
}

test(
  "an agent with no Slack home channel shows neither the channel list nor an emergency stop",
  async () => {
    const counts: Record<string, { lists: number; menus: number }> = {};
    for (const home of [true, false]) {
      const own = await startConsole({
        fixtures: withSlack(home),
        now: () => AT,
      });
      try {
        const page = await frozenPage(own, { locale: "en-US", width: 1440 });
        await page.goto(`${own.url}/agents/${AGENT}?tab=slack`);
        // The section the tab opens on either way, past its loading.
        await page
          .getByRole("heading", {
            name: home ? en["connection.channels"] : en["slack.homeStep"],
            exact: true,
          })
          .waitFor();
        if (home) {
          await page
            .getByRole("list", {
              name: en["slack.connectedChannels"],
              exact: true,
            })
            .waitFor();
        }
        counts[home ? "home" : "no home"] = {
          lists: await page
            .getByRole("list", {
              name: en["slack.connectedChannels"],
              exact: true,
            })
            .count(),
          // Each row's menu holds its emergency stop.
          menus: await page
            .getByRole("button", {
              name: new RegExp(
                // Named by the channel, or by its ID until the name is read.
                `^(#|${en["slack.channelId"].replace("{id}", "")}).*${en["slack.channelMenu"].replace("{channel}", "")}$`,
              ),
            })
            .count(),
        };
      } finally {
        await own.close();
      }
    }
    console.log(`slack home channel: ${JSON.stringify(counts)}`);
    // With a home the same screen has both, so their absence below is the
    // missing home's doing and not a selector that finds nothing.
    expect(counts).toEqual({
      home: { lists: 1, menus: 1 },
      "no home": { lists: 0, menus: 0 },
    });
  },
  TIMEOUT,
);
