import {
  type AuditToolCallsResponse,
  BUILTIN_MCP_SERVER_NAMES,
} from "@werft-ai/contracts";
import type { AuditMcpAccounts } from "./ports/session-unit-of-work.ts";

type WithheldReason = NonNullable<
  AuditToolCallsResponse["calls"][number]["result_withheld"]
>["reason"];

/**
 * Where the engine keeps what it was sent: a long result it wrote to a file
 * instead of the conversation, and the conversation itself.
 */
const ENGINE_FILES = /tool-results|\.claude\/projects/;

/** A tool's name in the engine: it writes `_` for what a name may not hold. */
const engineName = (server: string, tool: string) =>
  `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * Which results of a turn an audit read is not sent, or null for one it is.
 * What a person's own MCP connection brought back is theirs, and an MCP
 * result with no record of whose connection it came by may be. A receipt
 * does not say which of a turn's calls of one tool it is of, so they go
 * together.
 */
export function withheldFromAudit(accounts: AuditMcpAccounts) {
  const byName = new Map(
    accounts.tools.map(({ server, tool, account }) => [
      engineName(server, tool),
      account,
    ]),
  );
  return (
    call: { name: string; input?: unknown },
    text: string,
  ): WithheldReason | null => {
    if (call.name.startsWith("mcp__")) {
      if (
        BUILTIN_MCP_SERVER_NAMES.some((server) =>
          call.name.startsWith(`mcp__${server}__`),
        )
      ) {
        return null;
      }
      const account = byName.get(call.name);
      if (account === "personal") return "personal_connection";
      return account === "shared" ? null : "connection_not_recorded";
    }
    return accounts.beforeOrIn &&
      (ENGINE_FILES.test(JSON.stringify(call.input) ?? "") ||
        ENGINE_FILES.test(text))
      ? "personal_connection"
      : null;
  };
}
