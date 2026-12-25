import { z } from "zod";
import { timestampSchema } from "../shared/index.ts";

/**
 * What an isolation check looked at. `worker` is the chart's check of a Pod
 * with the worker labels, run after each install and upgrade. `docker` is the
 * scheduler's own check of a Docker session's Pod, which the Docker gate reads.
 */
export const ISOLATION_CHECK_KIND_VALUES = ["worker", "docker"] as const;
export type IsolationCheckKind = (typeof ISOLATION_CHECK_KIND_VALUES)[number];

/** `failed` saw the boundary broken; `unproven` could not tell. */
export const ISOLATION_CHECK_VERDICT_VALUES = [
  "passed",
  "failed",
  "unproven",
] as const;
export type IsolationCheckVerdict =
  (typeof ISOLATION_CHECK_VERDICT_VALUES)[number];

/** Reasons that show the boundary broken: a check with any of them failed. */
export const ISOLATION_CHECK_FAILED_REASON_VALUES = [
  /** The Pod sees a device or disk of the node's. */
  "host_devices_visible",
  /** The Pod sees no device a virtual machine has. */
  "no_virtio_devices",
  /** The Pod runs on the node's own kernel. */
  "same_kernel_as_node",
  /** The highest level's RuntimeClass does not name a Kata handler. */
  "not_a_vm_runtime",
  /** An address the network policy closes answered. */
  "network_reached",
  /** The cluster accepts a privileged Pod the rules must refuse. */
  "admission_missing",
  /** Packets with a forged source address arrived at another Pod. */
  "source_spoofed",
  /** The Pod took, or stopped, traffic meant for another Pod. */
  "peer_impersonated",
] as const;

/** Reasons that say only that the check could not tell. */
export const ISOLATION_CHECK_UNPROVEN_REASON_VALUES = [
  /** The check's Pods did not run: no node took the VM, or it is not there. */
  "no_kata_node",
  /** An address the check must try could not be worked out. */
  "target_unknown",
  /** The check ended without a result that can be relied on. */
  "probe_unreadable",
  /** Pods get IPv6 addresses, which the check has not been proven for. */
  "ipv6_unproven",
  /** The Docker settings changed and are being checked again. */
  "settings_changed",
] as const;

export const ISOLATION_CHECK_REASON_VALUES = [
  ...ISOLATION_CHECK_FAILED_REASON_VALUES,
  ...ISOLATION_CHECK_UNPROVEN_REASON_VALUES,
] as const;
export type IsolationCheckReason =
  (typeof ISOLATION_CHECK_REASON_VALUES)[number];

/** The Docker gate as it stands: only the last check decides it. */
export const dockerGateSchema = z
  .object({
    /** `open` only while the last check passed, for these settings, lately. */
    state: z.enum(["open", "closed"]),
    /** When the last check ended; null when none has. */
    checked_at: timestampSchema.nullable(),
    /**
     * Why the gate is closed, what shows a breach first. Empty while it is
     * open. `not_checked`: there is no result. `check_expired`: the last one
     * passed, too long ago to count.
     */
    reason_codes: z.array(
      z.enum([
        ...ISOLATION_CHECK_REASON_VALUES,
        "not_checked",
        "check_expired",
      ]),
    ),
    /** What answered though it is closed to workers, by name, never address. */
    reached: z.array(z.string()),
  })
  .strict();
export type DockerGate = z.infer<typeof dockerGateSchema>;
export type DockerGateReason = DockerGate["reason_codes"][number];

/** The last result of the chart's isolation check, for the version installed. */
export const workerIsolationCheckSchema = z
  .object({
    /** `not_checked`: no result, or only one from another version. */
    state: z.enum([...ISOLATION_CHECK_VERDICT_VALUES, "not_checked"]),
    /** When a check last ended, whichever version it was for. */
    checked_at: timestampSchema.nullable(),
    /** What answered though it is closed to workers, by name, never address. */
    reached: z.array(z.string()),
    /** The ports of its own node a worker reaches. A warning, not a failure. */
    node_ports: z.array(z.number().int()),
  })
  .strict();
export type WorkerIsolationCheck = z.infer<typeof workerIsolationCheckSchema>;
