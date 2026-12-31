import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { Locale } from "../../i18n/i18n.tsx";
import type { SettingsChange } from "./settings-changes.ts";

// The DOM has to exist before the ui kit and Testing Library load.
const { cleanup, render } = await setupDom();
const { I18nProvider } = await import("../../i18n/i18n.tsx");
const { SettingsChangeList } = await import("./settings-changes-view.tsx");

afterEach(cleanup);

const shown = (changes: readonly SettingsChange[], locale: Locale = "ko") => {
  const { container } = render(
    <I18nProvider locale={locale}>
      <SettingsChangeList
        changes={changes}
        beforeLabel="before"
        afterLabel="after"
      />
    </I18nProvider>,
  );
  return container.textContent ?? "";
};

const value = (
  path: string,
  before: string | null,
  after: string | null,
): SettingsChange => ({
  area: path.startsWith("tool_policy") ? "tools" : "settings",
  field: { path },
  kind: "value",
  before,
  after,
});

const CHANGES: readonly SettingsChange[] = [
  value("permission_mode", "default", "auto"),
  value("provider.kind", "anthropic", "gateway"),
  value("project_settings.claude_md", "false", "true"),
  value("tool_policy.default.builtin", "allow", "ask"),
  value("tool_policy.default.mcp", "ask", "deny"),
  value("github.features.workflows", "false", "true"),
  value("github.features.merge", "true", "false"),
  {
    area: "tools",
    field: { key: "toolPolicy" },
    kind: "list",
    added: ["mcp__docs__search: ask", "mcp__werft___send: ask"],
    removed: ["Bash: allow"],
  },
  {
    area: "settings",
    field: { key: "language" },
    kind: "value",
    before: "ko",
    after: "ja",
  },
];

describe("the compared settings", () => {
  test("a setting and its value read as on the settings' own screens", () => {
    const text = shown(CHANGES);
    for (const words of [
      "도구 호출을 스스로 판단해 허용",
      "기본 도구를 부를 때",
      "MCP 도구를 부를 때",
      "docs · search: 묻기",
      "werft_ · send: 묻기",
      "Bash: 허용",
      "한국어",
      "日本語",
    ])
      expect(text).toContain(words);
  });

  test("no name of the stored config is shown, in any language", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const text = shown(CHANGES, locale);
      expect(text).not.toMatch(
        /permission_mode|project_settings|tool_policy|github\.features|provider\.|mcp__|\btrue\b|\bfalse\b/,
      );
      cleanup();
    }
  });

  test("settings no screen names are one line, told without their names", () => {
    const text = shown([
      { area: "settings", field: { path: "limits.a" }, kind: "changed" },
      { area: "settings", field: { path: "limits.b" }, kind: "changed" },
    ]);
    expect(text).not.toContain("limits");
    expect(text.split("그 밖의 설정")).toHaveLength(2);
    expect(text.split("변경됨")).toHaveLength(2);
  });

  test("an area is not said again by an item of its own name", () => {
    const model: SettingsChange = {
      area: "model",
      field: { key: "model" },
      kind: "value",
      before: "one",
      after: "two",
    };
    const repositories: SettingsChange = {
      area: "repositories",
      field: { key: "repositories" },
      kind: "list",
      added: ["acme/web"],
      removed: [],
    };
    for (const [locale, name, several] of [
      ["ko", "모델", "허용 저장소"],
      ["en", "Model", "Allowed repositories"],
      ["ja", "モデル", "許可リポジトリ"],
    ] as const) {
      expect(shown([model], locale).split(name)).toHaveLength(2);
      cleanup();
      const text = shown([model, repositories, ...CHANGES], locale);
      expect(text.split(several)).toHaveLength(2);
      cleanup();
    }
  });
});
