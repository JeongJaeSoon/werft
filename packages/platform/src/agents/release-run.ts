import { RUNTIME_SUBAGENT_TOOL, type RuntimeKind } from "@werft-ai/contracts";
import {
  type CatalogConnectionView,
  connectionOf,
  runtimeKindOfProvider,
  type ToolCatalogs,
} from "../catalog/index.ts";
import type { ReleaseRun } from "./release-ids.ts";

/**
 * The runtime a new release of each kind runs: the version the image's
 * codec pins. A kind absent here is not installed.
 */
export type InstalledRuntimes = Readonly<Partial<Record<RuntimeKind, string>>>;

export type ReleaseRunRefusal = {
  reason_code: "connection_unknown" | "runtime_unsupported" | "tools_unknown";
  message: string;
};

/**
 * What a release on `connectionId` runs apart from its card. The runtime is
 * the one the connection's kind runs on, at the version the image ships; its
 * tools are that runtime's whole built-in catalog and its subagent tool, which
 * the workspace's and the agent's rules then narrow. The permission mode comes
 * from the runtime, connection and model (release-ids.ts `permissionModeOf`).
 */
export function releaseRunOf(
  catalog: {
    connections: Readonly<Record<string, CatalogConnectionView>>;
    tool_catalogs?: ToolCatalogs | undefined;
  },
  runtimes: InstalledRuntimes,
  connectionId: string,
): { ok: true; run: ReleaseRun } | ({ ok: false } & ReleaseRunRefusal) {
  const connection = connectionOf(catalog, connectionId);
  if (connection === undefined) {
    return {
      ok: false,
      reason_code: "connection_unknown",
      message: `Connection ${connectionId} is not enabled in this installation`,
    };
  }
  const kind = runtimeKindOfProvider(connection.provider.kind);
  const version = runtimes[kind];
  if (version === undefined) {
    return {
      ok: false,
      reason_code: "runtime_unsupported",
      message: `Connection ${connectionId} is a ${connection.provider.kind} connection, whose runtime ${kind} this image does not ship`,
    };
  }
  const tools = catalog.tool_catalogs
    ?.for(kind, version)
    ?.tools.map((tool) => tool.name);
  if (tools === undefined) {
    return {
      ok: false,
      reason_code: "tools_unknown",
      message: `No built-in tool catalog is installed for ${kind} ${version}`,
    };
  }
  return {
    ok: true,
    run: {
      connection_id: connectionId,
      connection,
      runtime: { kind, version },
      tools: withSubagentTool(kind, [...tools]),
      project_settings: { claude_md: true },
    },
  };
}

/**
 * Whether a stored release's runtime snapshot names one of `kinds`, read as
 * the raw stored value: a release a removed runtime ran (Codex) does not,
 * whatever connection holds its id now. A snapshot without a runtime runs as
 * before.
 */
export function storedRuntimeRuns(
  snapshot: Readonly<Record<string, unknown>>,
  kinds: readonly string[],
): boolean {
  if (snapshot.runtime === undefined) return true;
  const kind = (snapshot.runtime as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" && kinds.includes(kind);
}

/** The catalog's tools and, where the runtime has one, its subagent tool. */
function withSubagentTool(kind: RuntimeKind, tools: string[]): string[] {
  const subagent = RUNTIME_SUBAGENT_TOOL[kind];
  return subagent === undefined || tools.includes(subagent)
    ? tools
    : [...tools, subagent];
}
