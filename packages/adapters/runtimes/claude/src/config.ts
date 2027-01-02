import type {
  GitEnvironment,
  TelemetryExport,
  TranscriptMirror,
} from "@werft-ai/runtime-core";

import type { DriverConfig } from "./driver.ts";

export type PermissionMode =
  | "default"
  | "acceptEdits"
  | "dontAsk"
  | "plan"
  | "bypassPermissions"
  | "auto";

export type RuntimePlugin = { path: string; type: "local" };

/**
 * Who a run acts for, said without any credential. A session belongs to an
 * owner partition (`AuthorizationContext.owner_scope` on the platform side),
 * so that partition is what a checkpoint belongs to as well: another user of
 * the same partition may resume it, the same endpoint under another partition
 * may not. It is hashed into the checkpoint fingerprint, which is why it must
 * be stable across credential rotation and must never be the secret itself.
 */
export type RuntimePrincipal = { ownerScope: string };

/**
 * What a worker holds in place of a provider credential: a token
 * the egress proxy at `transport` exchanges for the real one. `endpoint`
 * stays the upstream the proxy forwards to, which is what policy approves
 * and the checkpoint fingerprint names.
 */
export type EgressTokenAuth = {
  kind: "egress_token";
  token: string;
  transport: string;
};

export type RuntimeProfile = (
  | {
      auth: { kind: "api_key"; value: string } | EgressTokenAuth;
      endpoint: string;
      kind: "anthropic";
    }
  | {
      auth:
        | { kind: "api_key"; value: string }
        | { kind: "bearer"; value: string }
        | EgressTokenAuth;
      endpoint: string;
      kind: "litellm";
    }
) & { principal: RuntimePrincipal };

/**
 * Caller-asserted identities for the parts of a config the checkpoint
 * fingerprint cannot hash by value: an in-process MCP server is a live object
 * graph, and a local plugin is a path whose contents can change underneath
 * it. Each is keyed the way the SDK names it — MCP servers by registry name,
 * plugins by path — and the value is whatever the caller can keep stable for
 * one tool surface and change for another: a version, a content digest, a
 * release id. The fingerprint hashes the identity in place of the object, so
 * two runs claim compatibility exactly when their callers say so.
 */
export type ComponentIdentities = {
  mcpServers?: Record<string, string>;
  plugins?: Record<string, string>;
};

export type ClaudeRuntimeConfig = DriverConfig & {
  appendSystemPrompt?: string;
  claudeConfigDir: string;
  /**
   * Deny rules, in the engine's own spelling, given to the engine as
   * `disallowedTools` in every permission mode. Checked against the pinned
   * tool catalog before the run starts; a run whose rules the engine would
   * drop does not start. Not part of the checkpoint fingerprint.
   */
  disallowedTools?: readonly string[];
  /** As `RuntimeProfileConfig.builtinTools`; see `BuiltinToolValues`. */
  builtinTools?: { ask: readonly string[]; block: readonly string[] };
  /**
   * The fixed answer language. The engine gets it as its `language` setting,
   * which alone loses to an agent's instructions that name another one, so
   * `answerLanguage` also says it in the system prompt and ahead of a
   * resume's first input. Not part of the checkpoint fingerprint.
   */
  responseLanguage?: "ko" | "en" | "ja";
  /** No fixed one: only `answerLanguage` says so. Not in the fingerprint. */
  followUserLanguage?: boolean;
  /**
   * The agent's instructions, appended to the system prompt after
   * `appendSystemPrompt` and before the repository's. Not part of the
   * checkpoint fingerprint. A resumed run replays the system prompt it
   * recorded, so a change reaches it as a turn's preface.
   */
  agentInstructions?: string;
  /**
   * Sets the engine's `skipWebFetchPreflight`: WebFetch no longer asks
   * api.anthropic.com about a host first. Not part of the checkpoint
   * fingerprint.
   */
  skipWebFetchPreflight?: true;
  /**
   * A call auto mode refuses is put to a person through `onPermission`
   * from the engine's PermissionDenied hook; an allow lets the same call
   * through once when the model makes it again. Not part of the checkpoint
   * fingerprint.
   */
  classifierApproval?: true;
  /** Put into the engine's environment as it is; never into its arguments. */
  gitEnvironment?: GitEnvironment;
  sessionEnvironment?: Readonly<Record<string, string>>;
  /**
   * Variables the agent's Bash commands see and the engine's own process, its
   * MCP servers and its hooks do not. A name the engine already has is left
   * as it is.
   */
  shellEnvironment?: Readonly<Record<string, string>>;
  /** A file each of those commands reads first, when it is there. */
  commandsFile?: string;
  /** The userinfo of the engine's proxy variables (`proxyUrlWithTraceId`). */
  egressTraceId?: string;
  /** Not part of the checkpoint fingerprint. */
  telemetry?: TelemetryExport;
  /**
   * Required for every plugin and for every MCP server that is not plain
   * data; a run missing one is refused before it starts, because no
   * checkpoint it took could say what it was compatible with.
   */
  identities?: ComponentIdentities;
  mcpServers?: Record<string, unknown>;
  permissionMode?: PermissionMode;
  /**
   * `mcp__<server>__<tool>` names of a platform server's tools the server
   * judges itself. The run hands each name that reads as one exact tool in
   * the engine's rule syntax to the engine as an allow rule (in every mode
   * but plan), so the permission stage lets them pass after the
   * allowlist check and the checkpoint admission, and a same-name deny or ask
   * rule still wins. Not part of the checkpoint fingerprint: whether the
   * engine asks changes no tool surface.
   */
  trustedTools?: readonly string[];
  /**
   * `mcp__werft__<tool>` names of the built-in `werft` server's tools. No
   * release pins them, so they are allowed without being in `tools`, and
   * they read only, so the run gives them allow rules like a trusted tool. They do not make the run one "with trusted tools":
   * the auto mode rules follow `trustedTools` alone. Not part of the
   * checkpoint fingerprint.
   */
  servedTools?: readonly string[];
  plugins?: RuntimePlugin[];
  profile: RuntimeProfile;
  /**
   * The repository's own instruction file (AGENTS.md, else CLAUDE.md; the
   * caller picks), let into the system prompt by the caller
   * rather than loaded by the engine: the engine only reads it together with
   * the rest of the project source — settings.json with its hooks, env and
   * permission rules — so this requires `settingSources: []`. `contents` is
   * whatever the caller read (null when the repository has none); where it
   * reads it from is the trust decision, and it is the caller's.
   *
   * The checkpoint fingerprint takes the switch, not the text or the file's
   * name, so a branch that changed its instruction file, or moved it from
   * CLAUDE.md to AGENTS.md, does not make a session's checkpoints
   * unresumable. The system prompt of a resumed run keeps the text it
   * started with: the engine replays the one it recorded (`snapshot`) until
   * the conversation is compacted, and after that carries this run's
   * `contents`. A change reaches it through `instructionsChanged`.
   */
  repositoryClaudeMd?: { contents: string | null };
  /**
   * The most output tokens the engine asks for in one Messages request
   * (`max_tokens`); the thinking budget fits inside it. Unset leaves the
   * engine's default. Not part of the checkpoint fingerprint.
   */
  maxOutputTokens?: number;
  /** The engine never compacts its conversation. Not part of the checkpoint fingerprint. */
  compactionOff?: true;
  /**
   * Turns the engine's own memory on, at this directory: its settings name
   * it (`autoMemoryDirectory`) and its environment no longer disables it.
   * Unset, the engine's memory is off. Not part of the checkpoint fingerprint.
   */
  memoryDirectory?: string;
  /** Folders beside `cwd` the engine works in. Not part of the checkpoint fingerprint. */
  readableDirectories?: readonly string[];
  /** The engine's `TMPDIR`; unset is the host's. Not part of the checkpoint fingerprint. */
  tmpDir?: string;
  /**
   * How many times the engine retries a failed Messages request (5xx,
   * overload, rate limit, connection) before the turn fails with
   * `terminal_reason: "api_error"`. Unset leaves the engine's own policy.
   */
  providerMaxRetries?: number;
  /**
   * Where the engine mirrors root and subagent transcripts. Without it the
   * transcript lives only on the container's disk, which no checkpoint can
   * outlive.
   */
  sessionStore?: TranscriptMirror;
  /**
   * Resume from the transcript on this container's own disk instead of from a
   * checkpoint. Only a local tool has any business setting it: a restore that
   * forgot to bind its mirror would otherwise look exactly like this and
   * silently replay whatever the disk happens to hold.
   */
  localTranscriptResume?: true;
  /**
   * A resume whose `repositoryClaudeMd` differs from the one the session
   * started with. The engine replays the system prompt it recorded
   * (`snapshot`), so the new text reaches it only as `resumeTexts` with the
   * first input.
   */
  instructionsChanged?: true;
  settingSources?: [] | ["project"];
  /**
   * PEM bundle the engine trusts in addition to the system store, for a
   * Messages endpoint behind a private CA or a TLS-terminating egress. It is
   * named here, by whoever composes the runtime, and never picked up from the
   * host environment: an ambient bundle would quietly become a trust root for
   * credential-bearing API traffic.
   */
  trustedCaBundle?: string;
  /**
   * PEM bundle of the system roots and the platform's authorities, for the
   * TLS variables that replace a tool's roots rather than add to them
   * (`SSL_CERT_FILE`, `GIT_SSL_CAINFO`, `CURL_CA_BUNDLE`,
   * `REQUESTS_CA_BUNDLE`). Named by the composer, as `trustedCaBundle` is.
   */
  combinedCaBundle?: string;
};
