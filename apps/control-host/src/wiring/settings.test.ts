import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  INSTALLATION_CONFIG_KEYS,
  RECEIPT_OPERATION_VALUES,
  settingStaysOf,
  workspaceSettingsSchema,
} from "@werft-ai/contracts";
import {
  githubPackagesSettings,
  githubWebhookSettings,
  githubWorkspaceSettings,
  loginSettings,
  memoryWorkspaceSettings,
  slackSettings,
} from "@werft-ai/db";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { SETTINGS } from "./settings.ts";

const DOC = `${import.meta.dir}/../../../../docs/architecture/settings.md`;
const START = "<!-- settings:start -->";
const END = "<!-- settings:end -->";

const values = SETTINGS.filter((it) => it.kind === "value");
const lists = SETTINGS.filter((it) => it.kind === "list");
const idsIn = (store: "workspace_settings" | "installation_config") =>
  values
    .filter((it) => it.store === store)
    .map(({ id }) => id)
    .sort();

describe("every stored setting has one definition", () => {
  test("ids are used once", () => {
    const ids = SETTINGS.map(({ id }) => id);
    expect(ids).toEqual([...new Set(ids)]);
  });

  test("workspaces.settings", () => {
    expect(idsIn("workspace_settings")).toEqual(
      Object.keys(workspaceSettingsSchema.shape).sort(),
    );
  });

  test("installation_config", () => {
    expect(idsIn("installation_config")).toEqual(
      [...INSTALLATION_CONFIG_KEYS].sort(),
    );
  });

  // Who changed a row and when is no setting; nor who signs in while passwords
  // are closed, which goes with the primary owner.
  const BOOKKEEPING = new Set([
    "id",
    "workspace_id",
    "revision",
    "updated_at",
    "updated_by",
    "emergency_admin_user_id",
  ]);
  const TABLES: PgTable[] = [
    githubPackagesSettings,
    githubWebhookSettings,
    githubWorkspaceSettings,
    loginSettings,
    memoryWorkspaceSettings,
    slackSettings,
  ];
  test.each(
    TABLES.map((table) => [getTableConfig(table).name, table] as const),
  )("%s", (name, table) => {
    const defined = values.flatMap(({ store }) =>
      typeof store === "object" && store.table === name
        ? [...store.columns]
        : [],
    );
    // What `retireColumns` sets on a column nothing reads any more; drizzle's
    // types leave it out.
    const retired = (column: object) =>
      (column as { shouldDisableInsert(): boolean }).shouldDisableInsert();
    const columns = getTableConfig(table)
      .columns.filter((column) => !retired(column))
      .map((column) => column.name)
      .filter((column) => !BOOKKEEPING.has(column));
    expect(defined.sort()).toEqual(columns.sort());
  });
});

describe("every definition says who, how it is audited and whether it moves", () => {
  test.each(SETTINGS.map((it) => [it.id, it] as const))("%s", (_id, it) => {
    expect(AUTHORIZATION_ACTION_VALUES as readonly string[]).toContain(
      it.change,
    );
    const stays = settingStaysOf(it.move);
    if (!it.move.file) expect(stays.length).toBeGreaterThan(0);
    if (stays.includes("retired")) {
      expect(it.move).toHaveProperty(
        "ticket",
        expect.stringMatching(/^94S-\d+$/),
      );
    }
    // Only what nothing may change leaves no receipt.
    if (it.receipt === null) expect(stays).toEqual(["retired"]);
    else {
      expect(RECEIPT_OPERATION_VALUES as readonly string[]).toContain(
        it.receipt,
      );
    }
  });

  test("a moved value's default passes its own schema", () => {
    for (const it of values) {
      if (it.move.file) expect(it.schema.parse(it.default)).toEqual(it.default);
    }
  });

  test("a value names entries only of a list that moves", () => {
    for (const { refs } of values) {
      if (refs === undefined) continue;
      expect(lists.find(({ id }) => id === refs.list)?.move.file).toBe(true);
    }
  });
});

const storeNameOf = (it: (typeof SETTINGS)[number]) => {
  if (it.kind === "list") return it.table;
  if (typeof it.store === "object") return it.store.table;
  return it.store === "workspace_settings" ? "workspaces.settings" : it.store;
};

const moveNameOf = ({ move }: (typeof SETTINGS)[number]) =>
  move.file
    ? `○${move.needs === undefined ? "" : ` (\`${move.needs}\`)`}`
    : `× ${settingStaysOf(move)
        .map((why) => `\`${why}\``)
        .join(", ")}`;

const settingsTable = () =>
  [
    "| id | 저장 | 바꾸는 권한 | 효력 | 감사 기록 | 파일로 옮김 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...SETTINGS.map(
      (it) =>
        `| \`${it.id}\` | \`${storeNameOf(it)}\` | \`${it.change}\` | \`${it.applies}\` | ${it.receipt === null ? "없음" : `\`${it.receipt}\``} | ${moveNameOf(it)} |`,
    ),
  ].join("\n");

// After a change: UPDATE_SETTINGS_DOC=1 bun test apps/control-host/src/wiring/settings.test.ts
test("docs/architecture/settings.md lists the definitions", async () => {
  const text = await Bun.file(DOC).text();
  const before = text.slice(0, text.indexOf(START) + START.length);
  const after = text.slice(text.indexOf(END));
  const wanted = `${before}\n\n${settingsTable()}\n\n${after}`;
  if (process.env.UPDATE_SETTINGS_DOC === "1") await Bun.write(DOC, wanted);
  else expect(text).toBe(wanted);
});
