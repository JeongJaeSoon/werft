import type {
  ClaimEngineTelemetry,
  PermissionMode,
  RuntimeConfig,
} from "@werft-ai/contracts";

import type { AgentRun } from "./agent-run.ts";
import type { TranscriptMirror } from "./checkpoint-manifest.ts";
import type { RuntimeDescriptor } from "./descriptor.ts";
import type { GitEnvironment } from "./git-environment.ts";
import type { RepositoryGuide } from "./repository-guide.ts";
import type { ToolDecisionObserver } from "./tool-decision.ts";

export type AgentInput = {
  message: string;
  uuid: string;
  /**
   * The platform's own word on this input, ahead of the message and apart
   * from it: a message that calls a skill by name still calls it.
   */
  note?: string | undefined;
  /**
   * The platform's own words on the session as this input starts that hold
   * names a repository, or a command of the session, can have given. They go
   * as the engine's context and never in the sender's message.
   */
  notices?: readonly string[];
  /**
   * Named texts that go with the message, after it and in this order, as
   * material for the engine to read and not as the sender's words. They are
   * part of the one message: the engine takes the whole as one turn.
   */
  attachments?: readonly AgentInputAttachment[];
  /**
   * The host holds allows people gave a parked turn, good until the turn of
   * this input ends: a run keeps the turn open for a subagent it wakes to
   * make its call again.
   */
  bringsAllows?: true;
} & CarriedAnswers;

/**
 * What people answered, before this input, about calls auto mode had refused:
 * arguments hashes (`approvalInputHash`). Read only with
 * `classifierApproval`.
 */
export type CarriedAnswers = {
  /**
   * Allowed: the run sends the next same call, whichever agent makes it, to
   * the host as a `refusedBefore` ask instead of to auto mode, once; one the
   * host does not
   * allow there stays refused as those below do. `folder` is where the person
   * was shown the call made, absent when nobody said: a call that depends on
   * its folder and is made in another goes to a person as a new ask.
   */
  refusedCallAllows?: readonly {
    inputHash: string;
    folder?: string | null | undefined;
  }[];
  /**
   * Denied, not answered in time, or allowed by someone who may no longer
   * approve: refused, whichever agent makes the call, asking neither auto
   * mode nor the host, until an input brings none. Those the run holds itself stand beside them. Counts over
   * an allow for the same call.
   */
  refusedCalls?: readonly {
    inputHash: string;
    outcome?: "denied" | "expired" | "withdrawn" | undefined;
  }[];
};
export type AgentInputAttachment = { title: string; text: string };

/**
 * A run either starts a fresh engine session or resumes one from the handle
 * a previous checkpoint produced. There is deliberately no separate open()
 * entry point: the mode travels with the config.
 */
export type RuntimeMode =
  | { mode: "new"; resume?: undefined }
  | {
      mode: "resume";
      resume: string;
      /**
       * Resume from the transcript on this container's own disk instead of
       * from a checkpoint; only a local tool sets it.
       */
      localTranscriptResume?: true;
      /**
       * The repository's instruction file changed since the session's
       * checkpoint pinned it; the run starts with the new one, which an engine
       * replaying its recorded system prompt would not see.
       */
      instructionsChanged?: true;
    };

/**
 * What the engine writes about itself and the OTLP address it writes to, on
 * this host. The address holds no credential.
 */
export type TelemetryExport = {
  endpoint: string;
  signals: ClaimEngineTelemetry["signals"];
  /** The words of the conversation, code and tools too. */
  includeContent: boolean;
  /** How counters are counted; null where no metric is taken. */
  metrics: ClaimEngineTelemetry["metrics"];
};

export type RuntimeStartConfig = RuntimeMode & {
  correlationId: string;
  cwd: string;
  /**
   * Git settings every process the engine starts inherits in its
   * environment (`gitEnvironment`); the adapter puts them there unchanged.
   * Read from the claim at every start, so never part of a checkpoint's
   * fingerprint.
   */
  gitEnvironment?: GitEnvironment;
  sessionEnvironment?: Readonly<Record<string, string>>;
  /**
   * Variables for the commands the agent runs, never for the engine's own
   * process or the other processes it starts.
   */
  shellEnvironment?: Readonly<Record<string, string>>;
  /**
   * A shell file read before each of those commands, for as long as it is
   * there: the worker rewrites it while the engine runs.
   */
  commandsFile?: string;
  /**
   * The claim's egress trace ID, put into the engine's proxy variables as
   * their userinfo (`proxyUrlWithTraceId`). Read from the claim at every
   * start, so never part of a checkpoint's fingerprint.
   */
  egressTraceId?: string;
  /**
   * Where the claim's inspected-HTTPS authorities were written: `authorities`
   * alone, and `bundle` with the system roots before them. Read from the
   * claim at every start, so never part of a checkpoint's fingerprint.
   */
  egressTrust?: { authorities: string; bundle: string };
  /**
   * Absent, the engine is told nothing of it and writes nothing. Turned on
   * and off between two starts of one session, so never part of a
   * checkpoint's fingerprint.
   */
  telemetry?: TelemetryExport;
  home: string;
  /**
   * The most this run may spend, in USD, as the engine estimates it. The
   * engine ends the turn that crosses it. It counts from zero for every run,
   * resumed ones included, so a caller holding a longer budget passes what
   * is left of it.
   */
  maxBudgetUsd?: number;
  maxTurns?: number;
  /**
   * The agent's memory folder, laid out before the start: the engine keeps
   * its own memory there and nowhere else. Absent, the engine's own memory is
   * off. Never part of a checkpoint's fingerprint: an agent's memory is
   * turned on and off between two starts of one session.
   */
  memoryDirectory?: string;
  /**
   * Folders outside the workspace the engine may read without asking. Never
   * part of a checkpoint's fingerprint.
   */
  readableDirectories?: readonly string[];
  /**
   * The most output tokens one provider request may ask for. A caller whose
   * provider call was reserved with a cap passes it, so the engine never asks
   * for more than was held. Unset leaves the engine's own default. Never part
   * of a checkpoint's fingerprint.
   */
  maxOutputTokens?: number;
  /**
   * The engine never compacts the conversation, on its own or when asked: a
   * caller that rebuilds a session from its own context sets it. Never part
   * of a checkpoint's fingerprint.
   */
  compactionOff?: true;
  model: string;
  permissionMode: PermissionMode;
  /**
   * Where the engine puts its temporary files, for a caller that keeps each
   * run's files apart; unset is the host's own. Never part of a checkpoint's
   * fingerprint.
   */
  tmpDir?: string;
  /**
   * Deny rules in the engine's rule spelling, from the claim's
   * `runtime_config.disallowed_tools`, that hold in every permission mode.
   * An adapter that cannot enforce them in every mode must refuse to start
   * instead of dropping them. Absent when nothing is denied. Never part of a
   * checkpoint's fingerprint.
   */
  disallowedTools?: readonly string[];
  /**
   * What the agent's settings say of the engine's own tools, in every
   * permission mode (`runtime_config.builtin_tools`): a person is asked about
   * each call of an `ask` one, whatever they kept for the session, and a
   * `block` one is not given. Writing `memoryDirectory` is neither asked about
   * nor blocked. Never part of a checkpoint's fingerprint.
   */
  builtinTools?: { ask: readonly string[]; block: readonly string[] };
  /**
   * The language the agent's release asks the engine to answer in
   * (`runtime_config.response_language`). An adapter passes it through the
   * engine's own language setting, never as prompt text. Absent for
   * `follow-user` and for a release that predates the field. Never part of a
   * checkpoint's fingerprint, so a session resumes on any worker.
   */
  responseLanguage?: "ko" | "en" | "ja";
  /**
   * The release chose to follow the person's language: the adapter says so in
   * the system prompt. Never part of a checkpoint's fingerprint.
   */
  followUserLanguage?: boolean;
  /**
   * The agent's instructions (`runtime_config.agents_md`), for the system
   * prompt between the platform's parts and the repository's file. Never
   * part of a checkpoint's fingerprint: a change reaches a live session as a
   * turn's preface, so its checkpoints still resume.
   */
  agentInstructions?: string;
  /**
   * The workspace turned off the engine's check of a WebFetch host with
   * Anthropic (`runtime_config.skip_web_fetch_preflight`). Absent: the check
   * stays on. Never part of a checkpoint's fingerprint.
   */
  skipWebFetchPreflight?: true;
  /**
   * A call auto mode refuses is put to a person, who may let the same call
   * through once (`runtime_config.classifier_approval`). Absent: the
   * refusal stands as the engine gave it. Never part of a checkpoint's
   * fingerprint.
   */
  classifierApproval?: true;
  tools: readonly string[];
};

/**
 * What a worker holds in place of a provider credential: a token the egress
 * proxy at `transport` exchanges for the real one.
 */
export type EgressTokenAuth = {
  kind: "egress_token";
  token: string;
  transport: string;
};

export type ProviderAuth =
  | { kind: "api_key"; value: string }
  | { kind: "bearer"; value: string }
  | EgressTokenAuth;

/**
 * Who and what a run acts against. `principal` is the session's owner
 * partition, never a credential: it is hashed into every checkpoint
 * fingerprint, so it must survive credential rotation.
 */
export type RuntimeBindings = {
  principal: { ownerScope: string };
  provider: {
    auth: ProviderAuth;
    endpoint: string;
    /** The claim's provider kind; which ones an engine speaks is its adapter's to say. */
    kind: RuntimeConfig["provider"]["kind"];
  };
  /** Where the engine mirrors its transcript; without one no checkpoint outlives the container. */
  transcript?: TranscriptMirror;
};

/** A piece of the platform's own wording to the engine. */
export type InstructionPart = { text: string };

/** Another server one registered server stands for. */
export type McpServerPart = {
  /** The egress proxy's route for it. */
  url: string;
  /**
   * The names of its tools, where the others go on without it: asked only
   * for a run that exposes one of them, and not waited for long.
   */
  optionalTools?: readonly string[];
};

/** A remote MCP server, reached through the egress proxy with the attempt's token. */
export type PlatformMcpServer = {
  name: string;
  /** What the server is for the fingerprint: its release binding. */
  binding: string;
  url: string;
  /** The other servers it stands for; their tools are its own. */
  parts?: readonly McpServerPart[];
  /**
   * What its calls make can be handed over as a file, so a call nobody was
   * there to confirm leaves that way open.
   */
  fileInstead?: boolean;
  token: string;
  /**
   * The tool allowlist; the run exposes only this server's share of it, and
   * for the built-in `werft` server also the tools it serves
   * (`servedMcpTools`).
   */
  tools: readonly string[];
  /** The platform's own server, not a remote one an owner named. */
  platform?: boolean;
  /**
   * Tools of a `platform` server whose every call the server judges itself.
   * An adapter runs them with no judgment of the engine's (a person's answer
   * or a classifier's) and only after its own allowlist check, the
   * checkpoint admission and the ledger record. Absent means the engine
   * judges every tool as it always did.
   */
  trusted?: readonly string[];
  /**
   * Tools whose every call a person is asked about, whatever the mode, and
   * whose allow is for that one call as they were shown it. One they could
   * not be shown whole is refused with nobody asked.
   */
  asks?: readonly string[];
  /**
   * The server asks a person itself before it runs a write. A call of `asks`
   * its person allowed goes out saying so from the first, so the server does
   * not turn it down and use their allow up.
   */
  confirms?: boolean;
};

/**
 * A tool the worker answers in its own process. It takes no argument: what
 * it reads is the worker's to know, never the model's to name.
 */
export type LocalTool = {
  /** Its name in its server: the engine calls it `mcp__<server>__<name>`. */
  name: string;
  description: string;
  /**
   * The JSON Schema of what it takes, an object; absent, it takes nothing
   * and a call with an argument is refused.
   */
  inputSchema?: Record<string, unknown>;
  /** The result's text; `isError` when the call was refused. */
  call(
    signal: AbortSignal,
    input: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }>;
};

/** Tools served in the worker's own process, which judges every call itself. */
export type LocalToolServer = {
  name: string;
  /** What the server is for the fingerprint. */
  binding: string;
  tools: readonly LocalTool[];
};

export type RuntimeBundle = {
  instructions: readonly InstructionPart[];
  /**
   * The repository's own instructions file as committed (the first of
   * `files` it has), let in by the run config; `text` is null when the
   * repository has none. Null when the run config keeps it out.
   */
  repoInstructions: { files: readonly string[]; text: string | null } | null;
  mcpServers: readonly PlatformMcpServer[];
  /**
   * Tool servers the worker answers itself, beside the remote ones; their
   * tools run with no judgment of the engine's. Absent for a work session.
   */
  localToolServers?: readonly LocalToolServer[];
  /**
   * Extension bundles the worker published read-only at `path`, identified by
   * their content digest. Absent when the session has none, so a config
   * without extensions describes exactly what it did before the field.
   */
  extensions?: readonly RuntimeExtensionBundle[];
};

export type RuntimeExtensionBundle = {
  /** The bundle's slug: the name its skills carry in the engine (`<name>:<skill>`). */
  name: string;
  digest: string;
  /** Absolute directory of the published tree. */
  path: string;
};

export type RuntimeStart = {
  config: RuntimeStartConfig;
  bindings: RuntimeBindings;
  bundle: RuntimeBundle;
  /** Told of each judgment on a tool call; absent, none is reported. */
  toolDecisions?: ToolDecisionObserver;
  /**
   * Asked after the agent attached a repository, before the model reads the
   * answer: every one attached since the start, for `shellEnvironment` to be
   * replaced by its values while it is checked out. Absent, none are set.
   */
  repositoryEnvironments?: () => Promise<readonly RepositoryEnvironment[]>;
  /**
   * The guides of the repositories the session has now, its own first: asked
   * as the run starts, after the agent attached one and when the conversation
   * was compacted. Absent, the model is told of none.
   */
  repositoryGuides?: () => readonly RepositoryGuide[];
  /**
   * Asked as each tool call ends: what the platform has for the model to read
   * beside that call's result, each given once. Absent, never anything.
   */
  takeNotes?: () => readonly string[];
  /**
   * Asked as each input starts: what owners wrote that auto mode may allow,
   * to be handed to it word for word. Absent, or while it cannot be read,
   * nothing is.
   */
  allowRules?: () => Promise<readonly string[]>;
  /** How many of those had no room and were not handed over, when that changes. */
  allowRulesLeftOut?: (count: number) => void;
  /**
   * Asked as each input starts, after the agent attached a repository and
   * before each call that may write to one.
   */
  privateRepositories?: () => Promise<KnownPrivateRepositories>;
  /** How many of those had no room and were not named, when that changes. */
  privateRepositoriesLeftOut?: (count: number) => void;
};

export type KnownPrivateRepositories = {
  /**
   * The repositories (`<host>/<owner>/<name>`) GitHub says are private. What
   * judges a call takes any other for public.
   */
  names: readonly string[];
  /**
   * Whether each one the session has or may still attach is. While one is not,
   * the platform's GitHub tools are judged as any other.
   */
  every: boolean;
};

export type RepositoryEnvironment = {
  repositoryId: string;
  values: Readonly<Record<string, string>>;
};

export interface AgentRuntime {
  readonly descriptor: RuntimeDescriptor;
  start(start: RuntimeStart): AgentRun;
}
