import type { SessionRuntime } from "@werft-ai/contracts";

import type { AgentRuntime, RuntimeStart } from "./agent-runtime.ts";
import { CodedError } from "./app-error.ts";
import type {
  CheckpointCodec,
  RestorableRuntime,
  RuntimeFingerprint,
} from "./checkpoint-manifest.ts";
import type { RuntimeDescriptor, RuntimeKind } from "./descriptor.ts";
import type { EventCodec } from "./event-codec.ts";
import type {
  TranscriptStore,
  TranscriptStoreOptions,
} from "./transcript-store.ts";

/** What fixes how a stored transcript replays: a start short of how it resumes. */
export type RuntimeProfileInput = {
  config: Omit<
    RuntimeStart["config"],
    | "builtinTools"
    | "correlationId"
    | "disallowedTools"
    | "gitEnvironment"
    | "sessionEnvironment"
    | "shellEnvironment"
    | "commandsFile"
    | "localTranscriptResume"
    | "maxBudgetUsd"
    | "mode"
    | "resume"
  >;
  bindings: Omit<RuntimeStart["bindings"], "transcript">;
  bundle: RuntimeStart["bundle"];
};

export type RuntimeProcessObserver = {
  /** `signal` is a number for one with no name, a real-time signal. */
  onExit?(
    pid: number,
    code: number | null,
    signal: NodeJS.Signals | number | null,
  ): void;
  /**
   * `kill` sends SIGKILL to this very process, and nothing once it has
   * exited: a signal sent to `pid` could then reach whoever has the number.
   */
  onSpawn(pid: number, kill: () => void): void;
  /** The engine is being stopped, as it could not be kept from being read. */
  onUnprotected?(error: Error): void;
};

/** What the host lends every runtime it creates. */
export type RuntimeHostDeps = {
  processObserver?: RuntimeProcessObserver;
  /** Where the engine keeps its own state on this container. */
  stateDir: string;
  /** How often a failed provider request is retried; unset leaves the engine's own policy. */
  providerMaxRetries?: number;
  /** How long an approval waits for its tool call to reach the event stream. */
  toolCallWaitMs?: number;
  /**
   * Judged before every tool call, in every permission mode: a string refuses
   * the call, and the model reads it as the reason. For advice the host can
   * give at once from where the engine runs; it is never a security gate.
   */
  precheckTool?: ToolPrecheck;
  /**
   * Asked as each tool call ends: true ends the engine's turn there, with no
   * model call on the result. The session goes on with its next input.
   */
  endsTurn?: () => boolean;
  /**
   * Told of each shell command as it ends, failed or not: what it answers
   * goes under the command's result, for the model alone. The result waits
   * for it.
   */
  commandEnded?: CommandEnded;
  /** The same of each other tool's call that did not fail. */
  toolRan?: ToolRan;
};

export type EndedCommand = { command: string; output: string; tookMs: number };
export type CommandEnded = (
  command: EndedCommand,
) => Promise<string | undefined>;

export type ToolRan = (
  tool: string,
  input: Record<string, unknown>,
) => Promise<string | undefined>;

export type ToolPrecheck = (
  tool: string,
  input: Record<string, unknown>,
) => Promise<string | null>;

export interface RuntimeModule {
  readonly descriptor: RuntimeDescriptor;
  readonly checkpointCodec: CheckpointCodec;
  /**
   * Reads the events this adapter's mapper writes, for a reader inside the
   * worker that needs the engine-neutral fields before the control plane adds
   * them.
   */
  readonly eventCodec?: EventCodec;
  /**
   * The names of every tool this build's engine has built in, for a host that
   * denies them all. Absent for an engine that takes no deny rules, which such
   * a host cannot run.
   */
  readonly builtinTools?: readonly string[];
  /**
   * Throws `RuntimeMismatch` for a session made for another build than this
   * one or one of the earlier builds in `restorable`, which the claim says
   * this image resumes.
   */
  assertCompatible(
    runtime: SessionRuntime,
    restorable?: readonly RestorableRuntime[],
  ): void;
  /**
   * The fingerprint a checkpoint of this profile is stamped with. With a
   * `scheme`, the digest an image of that earlier scheme stamped instead
   * (one of `imageFingerprint()`'s `restorableSchemes`), for the candidates
   * of a restore.
   */
  fingerprint(
    profile: RuntimeProfileInput,
    scheme?: number,
  ): RuntimeFingerprint;
  createRuntime(deps: RuntimeHostDeps): AgentRuntime;
  imageFingerprint(): string;
  /** Where this engine's transcripts are mirrored to and restored from. */
  openTranscriptStore(options: TranscriptStoreOptions): TranscriptStore;
  /**
   * The directory under the engine's state directory it writes its
   * transcripts to, which the host may move onto the workspace volume.
   */
  transcriptsDirectory(stateDir: string): string;
}

export class UnsupportedRuntime extends CodedError {
  constructor(message: string) {
    super("RUNTIME_UNAVAILABLE", message);
  }
}

export class RuntimeMismatch extends CodedError {
  constructor(message: string) {
    super("RUNTIME_UNAVAILABLE", message);
  }
}

export class RuntimeRegistry {
  private readonly modules = new Map<RuntimeKind, RuntimeModule>();

  constructor(modules: readonly RuntimeModule[]) {
    for (const module of modules) {
      const kind = module.descriptor.kind;
      if (this.modules.has(kind)) {
        throw new Error(`Runtime ${kind} is installed twice`);
      }
      this.modules.set(kind, module);
    }
  }

  require(kind: RuntimeKind): RuntimeModule {
    const module = this.modules.get(kind);
    if (module === undefined) {
      throw new UnsupportedRuntime(
        `This worker runs ${[...this.modules.keys()].join(", ")}, not ${kind}`,
      );
    }
    return module;
  }

  descriptors(): readonly RuntimeDescriptor[] {
    return [...this.modules.values()].map((module) => module.descriptor);
  }
}
