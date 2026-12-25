import {
  MCP_TOOL_PREFIX,
  type PlatformPrompt,
  permissionModeOf,
  type RuntimeConfig,
  type SpecSource,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import { withoutDeniedTools } from "../catalog/index.ts";
import { THREAD_POST_TOOL } from "../extensions/index.ts";

const THREAD_POST_ENGINE_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${THREAD_POST_TOOL}`;

/**
 * The runtime config a spec source means. The engine's permission mode is
 * decided again from the source's runtime, connection and model
 * (`permissionModeOf`), not read from the mode it pinned. The tools are the
 * release's list.
 */
export function runtimeConfigOfSpec(
  source: SpecSource,
  providerToken: string,
  hasRepository: boolean,
): RuntimeConfig {
  return {
    model: source.model,
    tools: [...source.tools],
    permission_mode: permissionModeOf(source),
    provider: {
      kind: source.connection.kind,
      endpoint: source.connection.endpoint,
      auth: { kind: "egress_token", token: providerToken },
    },
    ...(hasRepository && source.project_settings?.claude_md === true
      ? { project_settings: source.project_settings }
      : {}),
  };
}

/**
 * The config a session runs: what its spec means, less the built-in tools its
 * caller limit denies, with the platform prompt its row holds. A claim hands
 * the worker this, and a session pinned to another release keeps this, so a
 * checkpoint's fingerprint matches whichever of the two built the config.
 */
export function sessionRuntimeConfig(
  session: {
    spec: SpecSource;
    platformPrompt?: PlatformPrompt | null;
    /** Null for a session that has no repository. */
    repository: object | null;
    callerToolsDeny?: readonly string[];
    /** `WorkerBinding.threadAttached`. */
    threadAttached?: boolean;
  },
  providerToken: string,
): RuntimeConfig {
  const config = runtimeConfigOfSpec(
    session.spec,
    providerToken,
    session.repository !== null,
  );
  const allowed = withoutDeniedTools(config.tools, session.callerToolsDeny);
  // In the run's own list, not in what the built-in server's entry trusts:
  // the engine judges each call of it. The list is in the fingerprint, so
  // only the sessions that post to a thread have it, and always.
  const tools =
    session.threadAttached === true
      ? [...allowed, THREAD_POST_ENGINE_TOOL]
      : allowed;
  const limited = tools === config.tools ? config : { ...config, tools };
  const prompt = session.platformPrompt;
  return prompt ? { ...limited, platform_prompt: prompt } : limited;
}
