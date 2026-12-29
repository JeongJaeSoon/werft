import type {
  MonitoringSignal,
  PermissionMode,
  RUNTIME_KIND_VALUES,
} from "@werft-ai/contracts";

export type RuntimeKind = (typeof RUNTIME_KIND_VALUES)[number];

export type Support = "native" | "emulated" | "none";

/** What an engine offers beyond the capability table. */
export type FeatureKey =
  | "approval_park"
  | "classifier_review"
  | "mcp"
  | "session_resume"
  | "skills"
  | "subagents"
  | "user_hooks";

export interface RuntimeCapabilityTable {
  /** The engine can stop an in-flight turn and report what stayed queued. */
  interrupt: boolean;
  /** A turn-end checkpoint yields a handle a later resume accepts. */
  checkpoint: boolean;
  /** A checkpoint can be taken while an approval waits. */
  approvalCheckpoint: boolean;
  /** start() honours `mode: "resume"`. */
  resume: boolean;
  mcp: Support;
  skills: Support;
  permissionModes: Readonly<Record<PermissionMode, Support>>;
}

/** How a skill an engine was handed reaches its model. */
export interface SkillCalling {
  /** The tool the model calls a skill through; null when it needs none. */
  tool: string | null;
  /**
   * The name the engine shows a skill under: `<bundle slug>:<skill>`, or the
   * skill's own name. Two skills one engine shows under one name collide.
   */
  names: "bundle_qualified" | "skill_only";
}

/** The logs, metrics and traces an engine writes about itself over OTLP. */
export interface EngineTelemetry {
  /** The name its maker gives the engine. */
  name: string;
  /** The `service.name` the engine sends as. */
  serviceName: string;
  /** The signals its maker calls a beta. */
  betaSignals: readonly MonitoringSignal[];
  /** The names of its spans, span events, log records and metrics. */
  records: readonly string[];
  /** The units its metrics are counted in. */
  units: readonly string[];
  /**
   * What each attribute that says nothing of a conversation, code or a tool
   * holds. Unless an owner has the rest sent, no other name goes, nor another
   * value under one of these.
   */
  attributes: Readonly<Record<string, KnownValue>>;
}

/**
 * What an attribute's value is known to be before it is read: one of a list,
 * a number, true or false, a time, an id the engine made up, or a model a
 * connection has.
 */
export type KnownValue =
  | readonly string[]
  | "number"
  | "flag"
  | "time"
  | "id"
  | "model";

/**
 * Plain data: the control plane reads it without importing an engine SDK.
 * `kind` is the session's wire identifier, `checkpointEngine` the one stored
 * manifests carry; they stay separate because manifests already written name
 * the engine their own way.
 */
export interface RuntimeDescriptor {
  contractVersion: "runtime-contract/v1";
  kind: RuntimeKind;
  checkpointEngine: string;
  runtimeVersion: string;
  engineVersion: string;
  capabilities: RuntimeCapabilityTable;
  extraFeatures: Partial<Record<FeatureKey, Support>>;
  skillCalling: SkillCalling;
  toolEnv: "engine_inherited" | "tool_scoped";
  /**
   * Whether the runtime may be given a secret variable. `none` until its
   * transcript is scrubbed before it is first stored; the control plane
   * refuses to deliver a secret to a runtime that says `none`.
   */
  secretEnv: "supported" | "none";
  /**
   * Repository files the engine takes as instructions, in order of
   * preference: the first the repository has is read. Which file was read is
   * not part of any checkpoint fingerprint.
   */
  instructionFiles: readonly string[];
  /** Absent for an engine that writes none. */
  telemetry?: EngineTelemetry;
}

/** What a started run actually offers; at most what its descriptor declares. */
export type NegotiatedCapabilities = {
  effective: RuntimeCapabilityTable;
  effectiveExtraFeatures: Partial<Record<FeatureKey, Support>>;
};
