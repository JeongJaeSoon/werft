import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import type { McpRefusal } from "../api/turn.ts";
import { slackMcpRefusalSaid } from "./slack-mcp-refusal.ts";

const server = "$& linear";
const REFUSALS: McpRefusal[] = [
  ...(["reconnect", "forbidden"] as const).flatMap((reason) =>
    (["own", "agent", "workspace"] as const).map((account) => ({
      server,
      reason,
      account,
    })),
  ),
  ...(
    [
      "not_connected",
      "no_account",
      "new_session",
      "new_key",
      "blocked",
      "unavailable",
    ] as const
  ).map((reason) => ({ server, reason })),
];

test.each([...USER_LOCALE_VALUES])(
  "%s: each refusal has its own words, which name the server as it is called",
  (locale) => {
    const said = REFUSALS.map(
      (refusal) => slackMcpRefusalSaid(locale, refusal).text,
    );
    expect(new Set(said).size).toBe(REFUSALS.length);
    for (const line of said) {
      expect(line).toContain(server);
      expect(line).not.toMatch(/[{}]/);
    }
  },
);
