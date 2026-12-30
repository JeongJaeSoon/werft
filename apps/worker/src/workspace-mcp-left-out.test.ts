import { expect, test } from "bun:test";
import type { RuntimeConfig } from "@werft-ai/contracts";
import {
  absentServersInputLine,
  firstInputLine,
} from "./workspace-mcp-left-out.ts";

test("a session whose old contents are downloaded on demand is told not to answer without them", () => {
  const none = undefined;
  expect(
    firstInputLine("before", none, none, none, none, none, true),
  ).toContain("do not answer from it");
  expect(firstInputLine("before", none)).toBe("before");
});

const lineOf = (
  workspace_mcp_agent_account_off: RuntimeConfig["workspace_mcp_agent_account_off"],
) =>
  absentServersInputLine({ workspace_mcp_agent_account_off } as RuntimeConfig);

test("the servers only the agent's own account would do for are told by what the person can do", () => {
  const line = lineOf([
    { name: "wiki", todo: "new_session" },
    { name: "mail", todo: "new_key" },
    { name: "sheets", todo: "new_session" },
  ]);
  const [session, key, ...rest] = line?.split("\n\n") ?? [];
  expect(rest).toEqual([]);
  expect(session).toContain("wiki, sheets.");
  expect(session).toContain("start a new session themselves");
  expect(key).toContain("mail.");
  expect(key).toContain("make a new key");
  expect(lineOf(undefined)).toBeUndefined();
});
