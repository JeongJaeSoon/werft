import {
  type AuditToolCallsResponse,
  BUILTIN_MCP_SERVER_NAMES,
  builtinMcpToolOf,
} from "@werft-ai/contracts";
import type { AuditMcpAccounts } from "./ports/session-unit-of-work.ts";

type WithheldReason = NonNullable<
  AuditToolCallsResponse["calls"][number]["result_withheld"]
>["reason"];

/**
 * The engine's tools whose answer comes from a person or the web. Every other
 * one may answer with what lies in the workspace or a command printed, and so
 * may one not known here.
 */
const ANSWERED_FROM_OUTSIDE: ReadonlySet<string> = new Set([
  "AskUserQuestion",
  "WebFetch",
  "WebSearch",
]);

/** A tool's name in the engine: it writes `_` for what a name may not hold. */
const engineName = (server: string, tool: string) =>
  `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * Which results of a turn an audit read is not sent, or null for one it is.
 * What a person's own MCP connection brought back is theirs, and an MCP
 * result with no record of whose connection it came by may be. A receipt
 * does not say which of a turn's calls of one tool it is of, so they go
 * together. From the first such turn on, the agent may have kept what came
 * back in a file under any name, so nothing read there is sent either.
 */
export function withheldFromAudit(accounts: AuditMcpAccounts) {
  const byName = new Map(
    accounts.tools.map(({ server, tool, account }) => [
      engineName(server, tool),
      account,
    ]),
  );
  return (name: string): WithheldReason | null => {
    if (name.startsWith("mcp__")) {
      // Answered by the platform's own server, which reads no workspace.
      if (
        BUILTIN_MCP_SERVER_NAMES.some(
          (server) => builtinMcpToolOf(server, name) !== null,
        )
      ) {
        return null;
      }
      const account = byName.get(name);
      if (account === "personal") return "personal_connection";
      return account === "shared" ? null : "connection_not_recorded";
    }
    return accounts.beforeOrIn && !ANSWERED_FROM_OUTSIDE.has(name)
      ? "may_hold_personal"
      : null;
  };
}
