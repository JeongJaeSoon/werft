import { describe, expect, test } from "bun:test";
import { TOOL_PERMISSIONS, type ToolPermission } from "@werft-ai/contracts";
import { deniedMcpTools } from "./bindings.ts";
import {
  judgedWorkspaceMcpTools,
  mcpToolDenied,
  mcpToolKind,
  visibleMcpTools,
  type WorkspaceMcpToolRules,
  workspaceMcpToolPermission,
} from "./mcp-tool-decision.ts";

const workspaceMcpToolBlocker = (
  rules: Omit<WorkspaceMcpToolRules, "off"> & { off?: string[] },
  tool: string,
  blocked: readonly string[],
) =>
  workspaceMcpToolPermission({ off: [], ...rules }, tool, { blocked, asks: [] })
    .blocker;

const allow = ["mcp__docs__search", "mcp__docs__read", "mcp__wiki__read"];

describe("visibleMcpTools", () => {
  test("allow alone shows the server's tools, sorted and unique", () => {
    expect(visibleMcpTools("docs", [...allow, "mcp__docs__read"])).toEqual([
      "mcp__docs__read",
      "mcp__docs__search",
    ]);
  });

  test("a deny removes one tool and leaves its sibling", () => {
    expect(visibleMcpTools("docs", allow, ["mcp__docs__search"])).toEqual([
      "mcp__docs__read",
    ]);
  });

  test("a name both allowed and denied is denied", () => {
    const pins = { mcp__docs__read: "deny", mcp__docs__search: "allow" };
    expect(
      visibleMcpTools(
        "docs",
        [...allow, "mcp__docs__read"],
        deniedMcpTools(pins),
      ),
    ).toEqual(["mcp__docs__search"]);
  });

  test("every deny source counts: release pins and engine rules", () => {
    expect(
      visibleMcpTools(
        "docs",
        allow,
        ["mcp__docs__read"],
        ["mcp__docs__search"],
      ),
    ).toEqual([]);
  });

  test("a deny is exact: a prefix does not close the server's other tools", () => {
    expect(visibleMcpTools("docs", allow, ["mcp__docs__"])).toEqual([
      "mcp__docs__read",
      "mcp__docs__search",
    ]);
  });

  test("mcp__<server>__* closes every tool of that server and no other", () => {
    expect(visibleMcpTools("docs", allow, ["mcp__docs__*"])).toEqual([]);
    expect(visibleMcpTools("wiki", allow, ["mcp__docs__*"])).toEqual([
      "mcp__wiki__read",
    ]);
  });
});

describe("mcpToolDenied", () => {
  test("a whole name is matched exactly", () => {
    expect(mcpToolDenied(["mcp__a__b"], "a", "mcp__a__b")).toBe(true);
    expect(mcpToolDenied(["mcp__a__b"], "a", "mcp__a__bc")).toBe(false);
    expect(mcpToolDenied(["mcp__a__b"], "a", "mcp__a")).toBe(false);
  });

  test("the wildcard is judged on the server the call goes to", () => {
    // `mcp__docs___read` is the tool `_read` of `docs` or `read` of `docs_`.
    expect(mcpToolDenied(["mcp__docs_a__*"], "docs", "mcp__docs_a__x")).toBe(
      false,
    );
    expect(mcpToolDenied(["mcp__docs___*"], "docs", "mcp__docs___read")).toBe(
      false,
    );
    expect(mcpToolDenied(["mcp__docs___*"], "docs_", "mcp__docs___read")).toBe(
      true,
    );
    expect(mcpToolDenied(["mcp__docs__*"], "docs", "mcp__docs___read")).toBe(
      true,
    );
  });
});

describe("deniedMcpTools", () => {
  test("keeps every mcp__ deny pin, whichever server it names", () => {
    expect(
      deniedMcpTools({
        mcp__docs__a: "deny",
        mcp__docs__b: "allow",
        mcp__docs__c: "ask",
        mcp__wiki__d: "deny",
        Bash: "deny",
      }),
    ).toEqual(["mcp__docs__a", "mcp__wiki__d"]);
  });
});

describe("workspaceMcpToolBlocker", () => {
  // "read" was listed with readOnlyHint true; "write_false" with false;
  // "write_unsaid" with no hint at all.
  const readOnly = ["read"];

  test("read_only lets only a tool the server marked read-only; no mark and false both write", () => {
    const rules = { toolDefault: "read_only", readOnly, choices: {} };
    expect(workspaceMcpToolBlocker(rules, "read", [])).toBe(null);
    expect(workspaceMcpToolBlocker(rules, "write_false", [])).toBe(
      "server_default",
    );
    expect(workspaceMcpToolBlocker(rules, "write_unsaid", [])).toBe(
      "server_default",
    );
  });

  test("allow_all lets every tool, a tool the server lists later too", () => {
    const rules = { toolDefault: "allow_all", readOnly, choices: {} };
    expect(workspaceMcpToolBlocker(rules, "write_false", [])).toBe(null);
    expect(workspaceMcpToolBlocker(rules, "added_later", [])).toBe(null);
  });

  test("a tool the server lists later takes the read_only default", () => {
    const rules = { toolDefault: "read_only", readOnly, choices: {} };
    expect(workspaceMcpToolBlocker(rules, "added_later", [])).toBe(
      "server_default",
    );
  });

  test("an owner's word wins over the default either way", () => {
    const rules = {
      toolDefault: "read_only",
      readOnly,
      choices: { write_false: "allow", read: "block" },
    };
    expect(workspaceMcpToolBlocker(rules, "write_false", [])).toBe(null);
    expect(workspaceMcpToolBlocker(rules, "read", [])).toBe("admin");
    const open = {
      toolDefault: "allow_all",
      readOnly,
      choices: { write_false: "block" },
    };
    expect(workspaceMcpToolBlocker(open, "write_false", [])).toBe("admin");
  });

  test("a tool that is off goes through by no default, no mark and no word", () => {
    for (const toolDefault of ["allow_all", "read_only"]) {
      const choices = { write_false: "allow" };
      const off = ["read", "write_false"];
      const rules = { toolDefault, readOnly, choices, off };
      for (const tool of off) {
        expect(workspaceMcpToolBlocker(rules, tool, [])).toBe("not_turned_on");
        expect(workspaceMcpToolBlocker(rules, tool, [tool])).toBe("agent");
      }
    }
  });

  test("an agent's block wins over an owner's allow", () => {
    const rules = {
      toolDefault: "allow_all",
      readOnly,
      choices: { write_false: "allow" },
    };
    expect(workspaceMcpToolBlocker(rules, "write_false", ["write_false"])).toBe(
      "agent",
    );
    expect(workspaceMcpToolBlocker(rules, "read", ["write_false"])).toBe(null);
  });

  test("a default or a word this release does not know blocks", () => {
    expect(
      workspaceMcpToolBlocker(
        { toolDefault: "ask_first", readOnly, choices: {} },
        "write_false",
        [],
      ),
    ).toBe("server_default");
    expect(
      workspaceMcpToolBlocker(
        { toolDefault: "allow_all", readOnly, choices: { read: "later" } },
        "read",
        [],
      ),
    ).toBe("admin");
  });

  test("a word named like an Object property is not one", () => {
    const rules = { toolDefault: "read_only", readOnly, choices: {} };
    expect(workspaceMcpToolBlocker(rules, "constructor", [])).toBe(
      "server_default",
    );
    expect(workspaceMcpToolBlocker(rules, "toString", [])).toBe(
      "server_default",
    );
  });
});

describe("mcpToolKind", () => {
  const rules = {
    toolDefault: "allow_all",
    readOnly: ["read", "list_all"],
    choices: { read: "block", write_it: "allow" },
    off: [],
  };

  test("a tool the server marked read-only is read", () => {
    expect(mcpToolKind(rules, "read")).toBe("read");
    expect(mcpToolKind(rules, "list_all")).toBe("read");
  });

  test("an unmarked tool is write", () => {
    expect(mcpToolKind(rules, "write_it")).toBe("write");
  });

  test("a tool the list does not name is write", () => {
    expect(mcpToolKind(rules, "never_listed")).toBe("write");
    expect(mcpToolKind(rules, "")).toBe("write");
  });

  test("an empty list, as stored before marks were kept, makes every tool write", () => {
    expect(mcpToolKind({ ...rules, readOnly: [] }, "read")).toBe("write");
  });

  test("tools with similar names do not mix", () => {
    expect(mcpToolKind(rules, "read_all")).toBe("write");
    expect(mcpToolKind(rules, "list")).toBe("write");
    expect(mcpToolKind({ ...rules, readOnly: ["read_all"] }, "read")).toBe(
      "write",
    );
  });

  test("an inherited object name is write", () => {
    expect(mcpToolKind(rules, "toString")).toBe("write");
  });
});

describe("workspaceMcpToolPermission", () => {
  const readOnly = ["reads"];
  const ruled = (tool: string, choice: string): WorkspaceMcpToolRules => ({
    toolDefault: "read_only",
    readOnly,
    choices: { [tool]: choice },
    off: [],
  });
  // As stored: one to ask about is in both lists.
  const agentOf = (tool: string, value: string) => ({
    blocked: value === "allow" ? [] : [tool],
    asks: value === "ask" ? [tool] : [],
  });
  const valueFor = (tool: string, assistant: boolean) =>
    TOOL_PERMISSIONS.map((workspace) =>
      TOOL_PERMISSIONS.map(
        (agent) =>
          workspaceMcpToolPermission(ruled(tool, workspace), tool, {
            ...agentOf(tool, agent),
            assistant,
          }).value,
      ),
    );

  // Rows are the workspace's value, columns the agent's: allow, ask, block.
  const STRICTER: ToolPermission[][] = [
    ["allow", "ask", "block"],
    ["ask", "ask", "block"],
    ["block", "block", "block"],
  ];

  test("the stricter of the workspace's and the agent's wins", () => {
    expect(valueFor("reads", false)).toEqual(STRICTER);
    expect(valueFor("writes", false)).toEqual(STRICTER);
  });

  test("the assistant is asked about a tool that writes, at least", () => {
    expect(valueFor("reads", true)).toEqual(STRICTER);
    expect(valueFor("writes", true)).toEqual([
      ["ask", "ask", "block"],
      ["ask", "ask", "block"],
      ["block", "block", "block"],
    ]);
  });

  test("one that is off is blocked, whatever either says", () => {
    for (const word of TOOL_PERMISSIONS) {
      const rules = { ...ruled("reads", word), off: ["reads"] };
      for (const assistant of [false, true]) {
        expect(
          workspaceMcpToolPermission(rules, "reads", {
            ...agentOf("reads", "ask"),
            assistant,
          }),
        ).toEqual({ value: "block", blocker: "not_turned_on" });
      }
    }
  });
});

test("judgedWorkspaceMcpTools names the server's tools in full", () => {
  const { blocked, asks } = judgedWorkspaceMcpTools(
    "docs",
    [
      "mcp__docs__read",
      "mcp__docs__write",
      "mcp__docs__drop",
      "mcp__docs__send",
      "mcp__docs__sign",
      "mcp__wiki__write",
    ],
    {
      toolDefault: "read_only",
      readOnly: ["read"],
      choices: { drop: "allow", send: "ask", sign: "allow" },
      off: [],
    },
    { blocked: ["drop", "sign"], asks: ["sign"] },
  );
  expect(Object.fromEntries(blocked)).toEqual({
    mcp__docs__write: "server_default",
    mcp__docs__drop: "agent",
  });
  expect(asks).toEqual(["mcp__docs__send", "mcp__docs__sign"]);
});
