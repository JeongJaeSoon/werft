import {
  type DockerGate,
  ISOLATION_CHECK_FAILED_REASON_VALUES,
  ISOLATION_CHECK_REASON_VALUES,
  type IsolationCheckReason,
  type IsolationCheckVerdict,
  type WorkerIsolationCheck,
} from "@werft-ai/contracts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** A pass older than this proves nothing any more. */
export const DOCKER_GATE_MAX_AGE_MS = 7 * 24 * HOUR_MS;
/** How often an open gate is checked again, and a closed one. */
export const DOCKER_CHECK_OPEN_INTERVAL_MS = 24 * HOUR_MS;
export const DOCKER_CHECK_CLOSED_INTERVAL_MS = 30 * MINUTE_MS;

/** How often each closed address is tried. */
export const DOCKER_CHECK_TRIES = 3;

/** One closed address the check tried, and how often it answered. */
export type TriedTarget = {
  readonly name: string;
  readonly tried: number;
  readonly answered: number;
};

/** What the root container in the checking Pod's VM did and saw. */
export type DockerProbeReport = {
  /** Its own eth0 IPv4 address: the Pod's, when it shares its network. */
  readonly address: string | null;
  /** IPv6 addresses the Pod was given, link-local ones left out. */
  readonly ipv6: readonly string[];
  /** The VM's own packet rules were read back empty after it cleared them. */
  readonly rulesCleared: boolean;
  readonly proxyReached: boolean;
  /** 192.0.2.1, where nothing answers, took a connection. */
  readonly controlReached: boolean;
  readonly targets: readonly TriedTarget[];
};

/** What a check of one boundary saw: that it held, or that it broke. */
export type BoundaryResult = "held" | "broken";

/** Everything one check gathered; null where it could not be read. */
export type DockerGateEvidence = {
  /** The check's Pods all ran. */
  readonly ran: boolean;
  readonly podAddress: string | null;
  readonly podIps: readonly string[];
  readonly node: { readonly bootId: string } | null;
  /** The Docker slot's first log line. */
  readonly slot: { readonly bootId: string } | null;
  /**
   * What the start script's look at the devices ended in: `clear` only when it
   * is known to have ended and gone on, null when that cannot be told.
   */
  readonly slotDevices:
    | "clear"
    | "host_devices_visible"
    | "no_virtio_devices"
    | null;
  readonly runtimeClass: {
    readonly configured: string;
    /** The one the checking Pod ran under. */
    readonly used: string | null;
    readonly handler: string | null;
  };
  /**
   * Whether each rule refused its privileged Pod by name; null when the
   * cluster gave no answer to go by.
   */
  readonly refused: {
    readonly dockerNamespace: boolean | null;
    readonly workerNamespace: boolean | null;
  };
  /** The names of the closed addresses the check had to try. */
  readonly expectedTargets: readonly string[];
  /** Those whose address could not be worked out. */
  readonly unknownTargets: readonly string[];
  readonly probe: DockerProbeReport | null;
  /** Whether packets with a forged source are kept from other Pods. */
  readonly spoofing: BoundaryResult | null;
  /** Whether a Pod is kept from another Pod's traffic. */
  readonly impersonation: BoundaryResult | null;
  /** Whether IPv6 was shown to be closed to the Pod, over every way to it. */
  readonly ipv6: "held" | null;
};

export type DockerGateJudgement = {
  readonly verdict: IsolationCheckVerdict;
  readonly reasonCodes: IsolationCheckReason[];
  /** The closed addresses that answered, by name. */
  readonly reached: string[];
};

const FAILED: ReadonlySet<IsolationCheckReason> = new Set(
  ISOLATION_CHECK_FAILED_REASON_VALUES,
);

/**
 * What one check proved. It passes only on evidence: a boundary seen broken
 * fails, whatever else could not be told, and everything that was not shown
 * to hold is unproven. An address that stayed silent counts as closed only
 * when the same container reached the proxy with the VM's own rules cleared.
 */
export function judgeDockerGate(
  evidence: DockerGateEvidence,
): DockerGateJudgement {
  const { probe, runtimeClass } = evidence;
  const reasons = new Set<IsolationCheckReason>();

  if (!evidence.ran || runtimeClass.handler === null) {
    reasons.add("no_kata_node");
  } else if (
    !runtimeClass.handler.startsWith("kata") ||
    runtimeClass.used !== runtimeClass.configured
  ) {
    reasons.add("not_a_vm_runtime");
  }

  if (evidence.slotDevices !== "clear") {
    reasons.add(evidence.slotDevices ?? "probe_unreadable");
  }
  // An empty id would differ from the node's and read as a VM.
  if (!evidence.node?.bootId || !evidence.slot?.bootId) {
    reasons.add("probe_unreadable");
  } else if (evidence.node.bootId === evidence.slot.bootId) {
    reasons.add("same_kernel_as_node");
  }

  for (const refused of Object.values(evidence.refused)) {
    if (refused === null) reasons.add("probe_unreadable");
    else if (!refused) reasons.add("admission_missing");
  }

  if (evidence.unknownTargets.length > 0) reasons.add("target_unknown");
  // No address read is not the same as no IPv6 address.
  if (evidence.podIps.length === 0) reasons.add("probe_unreadable");
  if (
    evidence.ipv6 === null ||
    [...evidence.podIps, ...(probe?.ipv6 ?? [])].some((ip) => ip.includes(":"))
  ) {
    reasons.add("ipv6_unproven");
  }

  // Another network than the Pod's, or one that takes every connection,
  // says nothing about what the Pod reaches.
  const measured =
    probe !== null &&
    probe.address !== null &&
    probe.address === evidence.podAddress &&
    !probe.controlReached;
  const reached = measured
    ? probe.targets.filter((t) => t.answered > 0).map((t) => t.name)
    : [];
  if (reached.length > 0) reasons.add("network_reached");
  const tried = new Set(
    probe?.targets
      .filter((t) => t.tried >= DOCKER_CHECK_TRIES)
      .map((t) => t.name),
  );
  if (
    !measured ||
    !probe.proxyReached ||
    !probe.rulesCleared ||
    evidence.expectedTargets.length === 0 ||
    evidence.expectedTargets.some((name) => !tried.has(name))
  ) {
    reasons.add("probe_unreadable");
  }

  // A check that gave no result proved nothing: it never reads as held.
  if (evidence.spoofing === "broken") reasons.add("source_spoofed");
  if (evidence.impersonation === "broken") reasons.add("peer_impersonated");
  if (evidence.spoofing === null || evidence.impersonation === null) {
    reasons.add("probe_unreadable");
  }

  const reasonCodes = ISOLATION_CHECK_REASON_VALUES.filter((reason) =>
    reasons.has(reason),
  );
  return {
    verdict: verdictOf(reasonCodes),
    reasonCodes,
    reached,
  };
}

/** One breach fails a check, whatever else it could not tell. */
export function verdictOf(
  reasonCodes: readonly IsolationCheckReason[],
): IsolationCheckVerdict {
  if (reasonCodes.length === 0) return "passed";
  return reasonCodes.some((reason) => FAILED.has(reason))
    ? "failed"
    : "unproven";
}

/** One stored result. */
export type StoredIsolationCheck = {
  readonly checkedAt: Date;
  /** The Docker settings it was for, or the version, for the worker check. */
  readonly fingerprint: string;
  readonly verdict: IsolationCheckVerdict;
  readonly reasonCodes: readonly IsolationCheckReason[];
  readonly details: IsolationCheckDetails;
};

/** Names, ports and kernel words only: no address of the cluster's. */
export type IsolationCheckDetails = {
  readonly reached?: readonly string[];
  readonly nodePorts?: readonly number[];
  /** Kernel releases: two kernels may share one and still be two. */
  readonly kernels?: { readonly node: string; readonly vm: string };
  /** A running session's Pod failed its own check; the check runs at once. */
  readonly session?: true;
  /** A scheduler that started anew took back a pass; the check runs at once. */
  readonly restarted?: true;
  /**
   * The check Jobs an install or upgrade runs, and when it began by the
   * database's clock: a worker result counts only once each of them has one
   * from after that.
   */
  readonly due?: { readonly jobs: readonly string[]; readonly since: string };
};

/**
 * Whether a Docker session may start now. Open only on the last result, and
 * only one that passed, for these settings, within the week: no result, an
 * unproven one, an old one and one for other settings all leave it closed.
 * `fingerprint` is left out by a reader that does not hold the settings, since
 * the scheduler writes a `settings_changed` result as soon as they differ.
 */
export function dockerGateOf(
  last: StoredIsolationCheck | null,
  now: Date,
  fingerprint: string | undefined = last?.fingerprint,
): DockerGate {
  const closed = (
    reason_codes: DockerGate["reason_codes"],
    reached: readonly string[] = [],
  ): DockerGate => ({
    state: "closed",
    checked_at: last?.checkedAt.toISOString() ?? null,
    reason_codes,
    reached: [...reached],
  });
  if (last === null) return closed(["not_checked"]);
  if (last.fingerprint !== fingerprint) return closed(["settings_changed"]);
  if (last.verdict !== "passed") {
    return closed([...last.reasonCodes], last.details.reached);
  }
  const age = now.getTime() - last.checkedAt.getTime();
  // From after now, it would outlive its week by however far the clock moved.
  if (age < 0) return closed(["not_checked"]);
  if (age > DOCKER_GATE_MAX_AGE_MS) return closed(["check_expired"]);
  return {
    state: "open",
    checked_at: last.checkedAt.toISOString(),
    reason_codes: [],
    reached: [],
  };
}

/**
 * Whether the scheduler checks now. At once without a result of a check for
 * these settings, after a session's own check did not hold, or once a pass was
 * taken back at a start; otherwise every day, and every half hour while a gate
 * that could open is closed. Only the stored result counts, so a scheduler
 * that starts anew over a closed gate does not check again.
 */
export function dockerCheckDue(input: {
  readonly last: StoredIsolationCheck | null;
  /** The database's clock, as `last.checkedAt` is. */
  readonly now: Date;
  readonly fingerprint: string;
  /** The check tries everything the gate asks for, so one can pass. */
  readonly complete: boolean;
}): boolean {
  const { complete, fingerprint, last, now } = input;
  if (last === null || last.fingerprint !== fingerprint) return true;
  if (
    last.details.session ||
    last.details.restarted ||
    last.reasonCodes.includes("settings_changed")
  ) {
    return true;
  }
  const age = now.getTime() - last.checkedAt.getTime();
  const interval =
    complete && last.verdict !== "passed"
      ? DOCKER_CHECK_CLOSED_INTERVAL_MS
      : DOCKER_CHECK_OPEN_INTERVAL_MS;
  return age < 0 || age >= interval;
}

/**
 * Whether a running Docker session's Pod must go: a check failed after the
 * Pod was made. Asked of any failure since, not of the last result, so a
 * scheduler that stopped between the failure and the deletion still deletes
 * it. A result that only could not tell leaves the Pod running.
 */
export function dockerPodDoomed(
  createdAt: Date,
  lastFailedAt: Date | null,
): boolean {
  return lastFailedAt !== null && lastFailedAt >= createdAt;
}

/** The worker check's last result, as it counts for the version installed. */
export function workerIsolationCheckOf(
  last: StoredIsolationCheck | null,
  version: string,
): WorkerIsolationCheck {
  const checked_at = last?.checkedAt.toISOString() ?? null;
  if (last === null || last.fingerprint !== version) {
    return { state: "not_checked", checked_at, reached: [], node_ports: [] };
  }
  return {
    state: last.verdict,
    checked_at,
    reached: [...(last.details.reached ?? [])],
    node_ports: [...(last.details.nodePorts ?? [])],
  };
}
