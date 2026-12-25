import { describe, expect, test } from "bun:test";
import { appHarness } from "../../test-support/render-app.tsx";

const { act, renderHook } = await appHarness();
const { PLACE_TAB, agentSearch, movedTab, useAgentTabs } = await import(
  "./navigation.ts"
);
type Tab = Parameters<ReturnType<typeof useAgentTabs>["open"]>[0];

function setup(initial: Tab = "overview") {
  const urls: Tab[] = [];
  const hook = renderHook(
    ({ url }: { url: Tab }) => useAgentTabs(url, (next) => urls.push(next)),
    { initialProps: { url: initial } },
  );
  return { urls, ...hook };
}

describe("agentSearch", () => {
  test("keeps a known tab and the created notice, drops the overview and unknown values", () => {
    expect(agentSearch({ tab: "settings", notice: "created" })).toEqual({
      tab: "settings",
      notice: "created",
    });
    expect(agentSearch({ tab: "overview" })).toEqual({});
    expect(agentSearch({ tab: "nope", notice: "other" })).toEqual({});
  });

  test("keeps a judgment reason the list has and drops any other", () => {
    expect(agentSearch({ tab: "slack", judgment_reason: "timed_out" })).toEqual(
      {
        tab: "slack",
        judgment_reason: "timed_out",
      },
    );
    expect(
      agentSearch({ judgment_answer: "no_reply", judgment_reason: "unclear" }),
    ).toEqual({ judgment_answer: "no_reply", judgment_reason: "unclear" });
    expect(agentSearch({ judgment_answer: "nope" })).toEqual({});
    expect(agentSearch({ judgment_answer: "toString" })).toEqual({});
    expect(agentSearch({ judgment_answer: ["replied"] })).toEqual({});
    expect(agentSearch({ judgment_reason: "nope" })).toEqual({});
    expect(agentSearch({ judgment_reason: "toString" })).toEqual({});
    expect(agentSearch({ judgment_reason: ["timed_out"] })).toEqual({});
  });

  test("each tab but the overview is a tab value; the four old ones are not", () => {
    for (const tab of [
      "settings",
      "permissions",
      "memory",
      "routines",
      "connect",
      "slack",
      "github",
      "conversations",
    ] as const) {
      expect(agentSearch({ tab })).toEqual({ tab });
    }
    for (const tab of ["card", "release", "access", "admins"]) {
      expect(agentSearch({ tab })).toEqual({});
    }
  });
});

describe("movedTab", () => {
  test("each old tab names the tab and section that took it in, and nothing else is moved", () => {
    expect(
      ["card", "instructions", "release", "access", "admins"].map((tab) =>
        movedTab(tab, ""),
      ),
    ).toEqual([
      { tab: "settings", section: "set-basic" },
      { tab: "settings", section: "set-instr" },
      { tab: "settings", section: "set-release" },
      { tab: "connect", section: "con-mcp" },
      { tab: "permissions", section: "acc-admins" },
    ]);
    for (const tab of ["settings", "slack", "toString", undefined])
      expect(movedTab(tab, "")).toBeUndefined();
  });

  test("the settings section that moved out names its new tab, and the others stay", () => {
    expect(movedTab("settings", "set-mcp")).toEqual({
      tab: "connect",
      section: "con-mcp",
    });
    expect(movedTab("settings", "set-skills")).toBeUndefined();
  });

  test("the permissions sections that moved out name the connections tab, and the people's sections stay", () => {
    expect(
      ["acc-addr", "acc-secret", "acc-web"].map((section) =>
        movedTab("permissions", section),
      ),
    ).toEqual([
      { tab: "connect", section: "con-addr" },
      { tab: "connect", section: "con-secret" },
      { tab: "connect", section: "con-web" },
    ]);
    for (const section of ["", "acc-people", "acc-admins"])
      expect(movedTab("permissions", section)).toBeUndefined();
  });
});

describe("useAgentTabs", () => {
  test("open shows the tab at once and writes the URL once", () => {
    const { result, urls } = setup();
    act(() => result.current.open("permissions"));
    expect(result.current.tab).toBe("permissions");
    expect(urls).toEqual(["permissions"]);
  });

  test("a result placed in a section opens the tab that holds it, and a page-level one opens none", () => {
    const { result, urls } = setup();
    act(() => result.current.openPlace("page"));
    expect(result.current.tab).toBe("overview");
    expect(urls).toEqual([]);
    const opened = Object.keys(PLACE_TAB).map((at) => {
      act(() => result.current.openPlace(at as keyof typeof PLACE_TAB));
      return [at, result.current.tab];
    });
    expect(opened.slice(1)).toEqual([
      ["releases", "settings"],
      ["admins", "permissions"],
    ]);
  });

  test("focus goes to the target only once its tab is showing", () => {
    const { result } = setup();
    const target = document.createElement("button");
    document.body.append(target);
    act(() => result.current.open("permissions", { current: target }));
    expect(document.activeElement).toBe(target);
    target.remove();
  });

  test("a landing is spent by the open that asked for it", () => {
    const { result } = setup();
    const target = document.createElement("button");
    document.body.append(target);
    act(() => result.current.open("settings", { current: target }));
    target.blur();
    act(() => result.current.open("overview"));
    act(() => result.current.open("settings"));
    expect(document.activeElement).not.toBe(target);
    target.remove();
  });

  test("a tab shown once stays mounted after leaving it", () => {
    const { result } = setup();
    expect(result.current.hasShown("slack")).toBe(false);
    act(() => result.current.open("slack"));
    act(() => result.current.open("overview"));
    expect(result.current.hasShown("slack")).toBe(true);
    expect(result.current.hasShown("github")).toBe(false);
  });

  test("a tab in the first URL counts as shown, and a later URL change moves the tab", () => {
    const { result, rerender } = setup("github");
    expect(result.current.hasShown("github")).toBe(true);
    rerender({ url: "permissions" });
    expect(result.current.tab).toBe("permissions");
  });
});
