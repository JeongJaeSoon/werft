/**
 * Every setting has one definition, and the console has one place for it: a
 * row on one screen, or the reason it has none. What is defined is the
 * server's list, what is placed is the web's, so both are read here.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type NumberValue, VALUES } from "@werft-ai/contracts/setting-value";
import { SETTINGS } from "../apps/control-host/src/wiring/settings.ts";
import type { SCREENS } from "../apps/web/src/menu/screens.ts";
import {
  changeOf,
  NO_ROW,
  OFF_SCREEN,
  PLACED_SETTINGS,
} from "../apps/web/src/menu/setting-places.ts";
import { takesNumber } from "../packages/react/src/index.ts";

const root = join(import.meta.dir, "..");

/** The screen that holds each list of entries; a list has no row of its own. */
const LIST_SCREENS: Record<string, keyof typeof SCREENS> = {
  connections: "models",
  mcp_servers: "mcp",
  api_connections: "secrets",
  egress: "network",
  egress_certificates: "network",
  skills: "skills",
  skill_repositories: "skills",
  achievement_categories: "achievementRules",
  achievement_types: "achievementRules",
  achievement_rules: "achievementRules",
  repositories: "github",
  repository_github_apps: "github",
  github_apps: "github",
  login_providers: "login",
  slack_apps: "slack",
  slack_config_tokens: "slack",
};

/** The settings that do not stand in exactly one place, in words. */
const misplaced = (
  defined: readonly string[],
  placed: readonly string[],
  off: readonly string[],
) =>
  defined.flatMap((id) => {
    const places = [...placed, ...off].filter((one) => one === id).length;
    return places === 1 ? [] : [`${id}: ${places} places`];
  });

const values = SETTINGS.flatMap((it) => (it.kind === "value" ? [it] : []));
const lists = SETTINGS.flatMap((it) => (it.kind === "list" ? [it] : []));
const defined = values.map(({ id }) => id);
const placed = PLACED_SETTINGS.map(({ id }) => id);

describe("where a setting stands", () => {
  test("each has one screen, or a reason for none", () => {
    expect(misplaced(defined, placed, Object.keys(OFF_SCREEN))).toEqual([]);
    expect(Object.keys(VALUES).sort()).toEqual([...defined].sort());
    expect(placed.filter((id) => !defined.includes(id))).toEqual([]);
  });

  test("one with no place, or with two, is told", () => {
    expect(misplaced(["made_up", "twice"], ["twice"], ["twice"])).toEqual([
      "made_up: 0 places",
      "twice: 2 places",
    ]);
  });

  test("each list of entries has its screen", () => {
    expect(lists.map(({ id }) => id).sort()).toEqual(
      Object.keys(LIST_SCREENS).sort(),
    );
  });

  // The search offers a row to whoever may change it, and the server decides.
  test("a row asks for the permission the server checks", () => {
    const asked = values
      .filter(({ id }) => placed.includes(id as (typeof placed)[number]))
      .filter(
        ({ id, change }) =>
          changeOf(id as (typeof placed)[number]) !== (change as string),
      );
    expect(asked.map(({ id }) => id)).toEqual([]);
  });

  test("one drawn inside another's row names a row that is there", () => {
    for (const [id, where] of Object.entries(NO_ROW)) {
      expect(placed).toContain(id as (typeof placed)[number]);
      if (where !== "screen") expect(placed).toContain(where);
    }
  });
});

describe("a value's range is written once", () => {
  const numbers = values.flatMap((it) => {
    const rule = VALUES[it.id as keyof typeof VALUES];
    return rule.kind === "number"
      ? [[it.id, rule as NumberValue, it.schema] as const]
      : [];
  });
  test.each(numbers)(
    "%s: the server and the field take the same numbers",
    (_id, rule, schema) => {
      const { min, max } = rule;
      const tried = [
        0,
        min - 1,
        min,
        min + 0.5,
        min + 1,
        ...(Number.isSafeInteger(max + 1) ? [max - 1, max, max + 1] : [max]),
        Number.NaN,
      ];
      for (const value of tried)
        expect([value, schema.safeParse(value).success]).toEqual([
          value,
          takesNumber(rule, value),
        ]);
      expect(schema.safeParse(null).success).toBe(rule.empty === true);
    },
  );

  const run = (...args: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
      [process.execPath, ...args],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    return { exitCode, text: `${stdout}${stderr}` };
  };
  const PRELOAD = "./tests/support/wider-range.ts";
  const THREE_HOURS = 3 * 3600;

  test("written otherwise, it moves the server's check, the files', and the field", () => {
    const read = `
      const { SETTINGS, TRANSFER_DEFINITIONS } = await import("./apps/control-host/src/wiring/settings.ts");
      const { takesNumber, VALUES } = await import("./packages/react/src/index.ts");
      const id = "worker_idle_sec";
      const takes = [
        (value) => SETTINGS.find((it) => it.id === id).schema.safeParse(value).success,
        (value) => TRANSFER_DEFINITIONS.values.get(id).schema.safeParse(value).success,
        (value) => takesNumber(VALUES[id], value),
      ];
      console.log(JSON.stringify(takes.map((one) => [one(${THREE_HOURS}), one(${THREE_HOURS + 1})])));
    `;
    expect(JSON.parse(run("-e", read).text)).toEqual(
      Array(3).fill([false, false]),
    );
    expect(JSON.parse(run("--preload", PRELOAD, "-e", read).text)).toEqual(
      Array(3).fill([true, false]),
    );
  });

  test("written otherwise, the table in the docs no longer fits", () => {
    const { exitCode, text } = run(
      "test",
      "--preload",
      PRELOAD,
      "./apps/control-host/src/wiring/settings.test.ts",
      "-t",
      "lists the definitions",
    );
    expect(exitCode).not.toBe(0);
    expect(text).toContain("3 hour");
  }, 60_000);
});
