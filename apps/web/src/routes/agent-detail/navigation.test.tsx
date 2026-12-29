import { describe, expect, test } from "bun:test";
import { appHarness } from "../../test-support/render-app.tsx";

const { act, renderHook } = await appHarness();
const { AGENT_TABS, PLACE_TAB, agentSearch, movedTab, useAgentTabs } =
  await import("./navigation.ts");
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
    expect(agentSearch({ tab: "general", notice: "created" })).toEqual({
      tab: "general",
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

  test("each page but the overview is a tab value; the names from before are not", () => {
    for (const tab of AGENT_TABS)
      expect(agentSearch({ tab })).toEqual(tab === "overview" ? {} : { tab });
    for (const tab of [
      "settings",
      "connect",
      "card",
      "release",
      "access",
      "admins",
    ])
      expect(agentSearch({ tab })).toEqual({});
  });
});

describe("movedTab", () => {
  test("a page's own name and an unknown one are not moved", () => {
    for (const tab of [...AGENT_TABS, "nope", "toString", undefined])
      expect(movedTab(tab, "")).toBeUndefined();
  });

  test("a section that did not move opens where its old tab does", () => {
    expect(movedTab("settings", "set-basic")).toEqual({ tab: "general" });
    expect(movedTab("connect", "con-mcp")).toEqual({ tab: "mcp" });
    expect(movedTab("permissions", "acc-people")).toBeUndefined();
    expect(movedTab("conversations", "recent")).toBeUndefined();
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
      ["history", "history"],
      ["admins", "permissions"],
    ]);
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
