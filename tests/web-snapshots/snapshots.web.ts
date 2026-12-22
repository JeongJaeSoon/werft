import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright-core";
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
  "settings",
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
/**
 * Screens still checked for sideways scroll and the breadcrumb but kept out
 * of baseline/: the demo fixtures lack a path they read, so they show
 * createDemoFetch's "Not part of the demo data." error, and an error screen
 * is no baseline. Each goes in once its fixture is filled.
 */
const NO_BASELINE = new Set<string>([
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-overview",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-settings",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-permissions",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-memory",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-routines",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-slack",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-github",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "agent-conversations",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "settings-login",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "settings-api-keys",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "settings-mcp-servers",
  // Not in the demo fixtures, so an error screen is taken; in once filled.
  "settings-skills",
]);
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
  await page.evaluate(() => document.fonts.ready);
}

/** The screen once two shots half a second apart are the same. */
async function stableShot(page: Page, path: string) {
  const shot = () => page.screenshot({ animations: "disabled", caret: "hide" });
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
            if (NO_BASELINE.has(name)) continue;
            const taken = await stableShot(page, path);
            const file = join(locale, String(width), `${name}.png`);
            if (UPDATE) {
              if (OUT) await write(join(OUT, "baseline", file), taken);
              continue;
            }
            const expected = Bun.file(join(BASELINE, file));
            if (!(await expected.exists())) {
              failures.push(`${name}: no baseline ${file}`);
              if (OUT) await write(join(OUT, "actual", file), taken);
              continue;
            }
            const result = await comparePngs(
              page,
              Buffer.from(await expected.arrayBuffer()),
              taken,
            );
            const share = result.changed / (result.width * result.height);
            if (result.sizes || share > MAX_CHANGED_SHARE) {
              failures.push(
                `${name}: ${result.sizes ?? `${result.changed} pixels changed (${(share * 100).toFixed(3)}%)`}`,
              );
              if (OUT) {
                await write(join(OUT, "actual", file), taken);
                if (result.diff)
                  await write(join(OUT, "diff", file), result.diff);
              }
            }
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
  "an agent with no Slack home channel shows neither the channel table nor an emergency stop",
  async () => {
    const counts: Record<string, { tables: number; stops: number }> = {};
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
            name: home ? en["slack.connectedChannels"] : en["slack.homeStep"],
          })
          .waitFor();
        if (home) {
          await page
            .getByRole("table", { name: en["slack.connectedChannels"] })
            .waitFor();
        }
        counts[home ? "home" : "no home"] = {
          tables: await page
            .getByRole("table", { name: en["slack.connectedChannels"] })
            .count(),
          stops: await page
            .getByRole("button", {
              name: new RegExp(`^${en["slack.emergencyStop.action"]}`),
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
      home: { tables: 1, stops: 1 },
      "no home": { tables: 0, stops: 0 },
    });
  },
  TIMEOUT,
);
