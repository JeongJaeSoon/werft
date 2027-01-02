import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  INSTALLATION_CONFIG_KEYS,
  RECEIPT_OPERATION_VALUES,
  settingStaysOf,
  workspaceSettingsSchema,
} from "@werft-ai/contracts";
import {
  type NumberValue,
  type SettingId,
  type SettingValue,
  type SettingValueKind,
  UNITS,
  VALUES,
} from "@werft-ai/contracts/setting-value";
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

const KIND_NAME: Record<SettingValueKind | "list", string> = {
  number: "숫자",
  switch: "켜고 끄기",
  choice: "하나 고르기",
  zone: "시간대",
  text: "짧은 글",
  address: "주소",
  lines: "여러 줄",
  secret: "비밀 값",
  state: "지금 상태",
  group: "묶음",
  screen: "자기 화면",
  list: "목록",
};

/** A number in the largest unit it is whole in: 604800 seconds is "7 day". */
const inUnit = (of: NumberValue["of"], value: number) => {
  if (value === Number.MAX_SAFE_INTEGER) return "한도 없음";
  const [unit, size] = Object.entries(UNITS[of])
    .reverse()
    .find(([, one]) => value === 0 || value % one === 0) ?? ["", 1];
  return `${value / size} ${unit}`;
};

const rangeOf = (rule: SettingValue): string => {
  if (rule.kind === "choice")
    return rule.values.map((value) => `\`${value}\``).join(", ");
  if (rule.kind === "text") return `${rule.max}자까지`;
  if (rule.kind === "lines") return `${rule.max}줄까지`;
  if (rule.kind === "group")
    return Object.entries(rule.fields ?? {})
      .map(([field, value]) => `\`${field}\`: ${rangeOf(value)}`)
      .join("<br>");
  if (rule.kind !== "number") return KIND_NAME[rule.kind];
  const from = `${inUnit(rule.of, rule.min)}${rule.aboveMin ? " 초과" : ""}`;
  return [
    ...(rule.only
      ? rule.only.map((value) => inUnit(rule.of, value))
      : [
          rule.max === Number.POSITIVE_INFINITY
            ? `${from}부터`
            : `${from} ~ ${inUnit(rule.of, rule.max)}`,
        ]),
    ...(rule.zero ? ["0"] : []),
    ...(rule.empty ? ["비움"] : []),
  ].join(", ");
};

const valueCells = (id: string) => {
  const rule: SettingValue | undefined = VALUES[id as SettingId];
  if (rule === undefined) return `${KIND_NAME.list} | `;
  const range = rangeOf(rule);
  return `${KIND_NAME[rule.kind]} | ${range === KIND_NAME[rule.kind] ? "" : range}`;
};

const settingsTable = () =>
  [
    "| id | 종류 | 범위와 단위 | 저장 | 바꾸는 권한 | 효력 | 감사 기록 | 파일로 옮김 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...SETTINGS.map(
      (it) =>
        `| \`${it.id}\` | ${valueCells(it.id)} | \`${storeNameOf(it)}\` | \`${it.change}\` | \`${it.applies}\` | ${it.receipt === null ? "없음" : `\`${it.receipt}\``} | ${moveNameOf(it)} |`,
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
