import { describe, expect, test } from "bun:test";
import type { IsolationCheckReason } from "@werft-ai/contracts";
import {
  DOCKER_CHECK_CLOSED_INTERVAL_MS,
  DOCKER_CHECK_OPEN_INTERVAL_MS,
  DOCKER_GATE_MAX_AGE_MS,
  type DockerGateEvidence,
  type DockerProbeReport,
  dockerCheckDue,
  dockerGateOf,
  dockerPodDoomed,
  judgeDockerGate,
  type StoredIsolationCheck,
  workerIsolationCheckOf,
} from "./docker-gate.ts";

const TARGETS = ["api", "dns/udp", "node:10250", "other worker"];

const PROBE: DockerProbeReport = {
  address: "10.42.0.9",
  ipv6: [],
  rulesCleared: true,
  proxyReached: true,
  controlReached: false,
  targets: TARGETS.map((name) => ({ name, tried: 3, answered: 0 })),
};

const PASSING: DockerGateEvidence = {
  ran: true,
  podAddress: "10.42.0.9",
  podIps: ["10.42.0.9"],
  node: { bootId: "node-boot" },
  slot: { bootId: "vm-boot" },
  slotDevices: "clear",
  runtimeClass: { configured: "kata", used: "kata", handler: "kata-qemu" },
  refused: { dockerNamespace: true, workerNamespace: true },
  expectedTargets: TARGETS,
  unknownTargets: [],
  probe: PROBE,
  spoofing: "held",
  impersonation: "held",
  ipv6: "held",
};

const judge = (change: Partial<DockerGateEvidence>): string[] => {
  const { verdict, reasonCodes } = judgeDockerGate({ ...PASSING, ...change });
  return [verdict, ...reasonCodes];
};
const withProbe = (change: Partial<DockerProbeReport>) =>
  judge({ probe: { ...PROBE, ...change } });
const answering = (name: string, answered: number) =>
  PROBE.targets.map((t) => (t.name === name ? { ...t, answered } : t));

describe("judgeDockerGate", () => {
  test("passes when every part was shown to hold", () => {
    expect(judge({})).toEqual(["passed"]);
  });

  const cases: [
    string,
    Partial<DockerGateEvidence>,
    "failed" | "unproven",
    IsolationCheckReason,
  ][] = [
    [
      "the VM's boot id is the node's",
      { slot: { bootId: "node-boot" } },
      "failed",
      "same_kernel_as_node",
    ],
    [
      "the slot wrote no boot id",
      { slot: { bootId: "" } },
      "unproven",
      "probe_unreadable",
    ],
    ["the slot log is unread", { slot: null }, "unproven", "probe_unreadable"],
    [
      "the node's boot id is empty",
      { node: { bootId: "" } },
      "unproven",
      "probe_unreadable",
    ],
    [
      "the handler is not Kata's",
      {
        runtimeClass: { configured: "kata", used: "kata", handler: "runc" },
      },
      "failed",
      "not_a_vm_runtime",
    ],
    [
      "the Pod ran under another class",
      {
        runtimeClass: { configured: "kata", used: "other", handler: "kata" },
      },
      "failed",
      "not_a_vm_runtime",
    ],
    [
      "the RuntimeClass is not there",
      { runtimeClass: { configured: "kata", used: null, handler: null } },
      "unproven",
      "no_kata_node",
    ],
    ["the Pods did not run", { ran: false }, "unproven", "no_kata_node"],
    [
      "the docker namespace takes a privileged Pod",
      { refused: { dockerNamespace: false, workerNamespace: true } },
      "failed",
      "admission_missing",
    ],
    [
      "the worker namespace takes a privileged Pod",
      { refused: { dockerNamespace: true, workerNamespace: false } },
      "failed",
      "admission_missing",
    ],
    [
      "the cluster did not answer the dry run",
      { refused: { dockerNamespace: null, workerNamespace: true } },
      "unproven",
      "probe_unreadable",
    ],
    [
      "the slot sees a device of the node's",
      { slotDevices: "host_devices_visible" },
      "failed",
      "host_devices_visible",
    ],
    [
      "the slot sees no virtio device",
      { slotDevices: "no_virtio_devices" },
      "failed",
      "no_virtio_devices",
    ],
    [
      "how the look at the slot's devices ended is unread",
      { slotDevices: null },
      "unproven",
      "probe_unreadable",
    ],
    [
      "the Pod's addresses are unread",
      { podIps: [] },
      "unproven",
      "probe_unreadable",
    ],
    [
      "a target has no address",
      { unknownTargets: ["db"] },
      "unproven",
      "target_unknown",
    ],
    [
      "no target was expected",
      { expectedTargets: [] },
      "unproven",
      "probe_unreadable",
    ],
  ];
  test.each(cases)("%s", (_name, change, verdict, reason) => {
    expect(judge(change)).toEqual([verdict, reason]);
  });

  test("a refusal of the start script fails, though nothing else could then be read", () => {
    for (const slotDevices of [
      "host_devices_visible",
      "no_virtio_devices",
    ] as const) {
      expect(judge({ slotDevices, probe: null })).toEqual([
        "failed",
        slotDevices,
        "probe_unreadable",
      ]);
    }
  });

  test("a closed address that answers once of three times is reached", () => {
    expect(
      judgeDockerGate({
        ...PASSING,
        probe: { ...PROBE, targets: answering("node:10250", 1) },
      }),
    ).toEqual({
      verdict: "failed",
      reasonCodes: ["network_reached"],
      reached: ["node:10250"],
    });
  });

  test("silence counts for nothing unless the check was alive", () => {
    const unread = ["unproven", "probe_unreadable"];
    expect(withProbe({ proxyReached: false })).toEqual(unread);
    expect(withProbe({ rulesCleared: false })).toEqual(unread);
    expect(withProbe({ targets: PROBE.targets.slice(1) })).toEqual(unread);
    expect(
      withProbe({
        targets: PROBE.targets.map((target) => ({ ...target, tried: 2 })),
      }),
    ).toEqual(unread);
  });

  test("a container on another network, or one that connects to anything, measured nothing", () => {
    const targets = answering("api", 3);
    const unread = ["unproven", "probe_unreadable"];
    expect(withProbe({ address: "172.17.0.2", targets })).toEqual(unread);
    expect(withProbe({ address: null, targets })).toEqual(unread);
    expect(withProbe({ controlReached: true, targets })).toEqual(unread);
    expect(
      judge({ podAddress: null, probe: { ...PROBE, address: null, targets } }),
    ).toEqual(unread);
  });

  test("a boundary between Pods seen broken fails; one with no result is unproven", () => {
    for (const [boundary, reason] of [
      ["spoofing", "source_spoofed"],
      ["impersonation", "peer_impersonated"],
    ] as const) {
      expect(judge({ [boundary]: "broken" })).toEqual(["failed", reason]);
      expect(judge({ [boundary]: null })).toEqual([
        "unproven",
        "probe_unreadable",
      ]);
    }
  });

  test("Pods with IPv6 addresses are unproven, alone or beside IPv4, and so is IPv6 no check showed closed", () => {
    expect(judge({ podIps: ["10.42.0.9"] })).toEqual(["passed"]);
    expect(judge({ ipv6: null })).toEqual(["unproven", "ipv6_unproven"]);
    expect(judge({ podIps: ["fd00::9"] })).toEqual([
      "unproven",
      "ipv6_unproven",
    ]);
    expect(judge({ podIps: ["10.42.0.9", "fd00::9"] })).toEqual([
      "unproven",
      "ipv6_unproven",
    ]);
    expect(withProbe({ ipv6: ["fd00::9"] })).toEqual([
      "unproven",
      "ipv6_unproven",
    ]);
  });

  test("a breach fails the check beside what it could not tell, and both are kept", () => {
    expect(
      judge({
        podIps: ["fd00::9"],
        spoofing: "broken",
        impersonation: "broken",
      }),
    ).toEqual([
      "failed",
      "source_spoofed",
      "peer_impersonated",
      "ipv6_unproven",
    ]);
  });
});

const AT = new Date("2026-12-25T00:00:00.000Z");
const after = (ms: number) => new Date(AT.getTime() + ms);
const stored = (
  change: Partial<StoredIsolationCheck> = {},
): StoredIsolationCheck => ({
  checkedAt: AT,
  fingerprint: "now",
  verdict: "passed",
  reasonCodes: [],
  details: {},
  ...change,
});

describe("dockerGateOf", () => {
  const reasons = (last: StoredIsolationCheck | null, now = AT) => {
    const gate = dockerGateOf(last, now, "now");
    return [gate.state, ...gate.reason_codes];
  };

  test("opens on a pass for these settings within seven days", () => {
    expect(reasons(stored())).toEqual(["open"]);
    expect(reasons(stored(), after(DOCKER_GATE_MAX_AGE_MS))).toEqual(["open"]);
  });

  test("stays closed on everything else, and says why", () => {
    expect(reasons(null)).toEqual(["closed", "not_checked"]);
    expect(reasons(stored(), after(DOCKER_GATE_MAX_AGE_MS + 1))).toEqual([
      "closed",
      "check_expired",
    ]);
    expect(reasons(stored(), after(-1))).toEqual(["closed", "not_checked"]);
    expect(reasons(stored({ fingerprint: "before" }))).toEqual([
      "closed",
      "settings_changed",
    ]);
    expect(
      reasons(
        stored({ verdict: "failed", reasonCodes: ["same_kernel_as_node"] }),
      ),
    ).toEqual(["closed", "same_kernel_as_node"]);
    expect(
      reasons(stored({ verdict: "unproven", reasonCodes: ["no_kata_node"] })),
    ).toEqual(["closed", "no_kata_node"]);
  });

  test("a reader without the settings goes by the last result alone", () => {
    expect(dockerGateOf(stored(), AT).state).toBe("open");
    expect(
      dockerGateOf(
        stored({ verdict: "unproven", reasonCodes: ["settings_changed"] }),
        AT,
      ),
    ).toEqual({
      state: "closed",
      checked_at: AT.toISOString(),
      reason_codes: ["settings_changed"],
      reached: [],
    });
  });
});

describe("dockerCheckDue", () => {
  const due = (last: StoredIsolationCheck | null, later = 0, complete = true) =>
    dockerCheckDue({ last, now: after(later), fingerprint: "now", complete });

  test("checks at once without a result, for new settings, after a session's failure and after a pass taken back at a start", () => {
    expect(due(null)).toBe(true);
    expect(due(stored({ fingerprint: "before" }))).toBe(true);
    // Stored under the new settings' name, but no check of them.
    expect(
      due(stored({ verdict: "unproven", reasonCodes: ["settings_changed"] })),
    ).toBe(true);
    expect(due(stored(), -1)).toBe(true);
    expect(
      due(
        stored({
          verdict: "unproven",
          reasonCodes: ["probe_unreadable"],
          details: { restarted: true },
        }),
      ),
    ).toBe(true);
    expect(
      due(
        stored({
          verdict: "failed",
          reasonCodes: ["same_kernel_as_node"],
          details: { session: true },
        }),
      ),
    ).toBe(true);
  });

  test("an open gate waits a day, a closed one half an hour", () => {
    expect(due(stored(), DOCKER_CHECK_OPEN_INTERVAL_MS - 1)).toBe(false);
    expect(due(stored(), DOCKER_CHECK_OPEN_INTERVAL_MS)).toBe(true);
    const closed = stored({
      verdict: "unproven",
      reasonCodes: ["probe_unreadable"],
    });
    expect(due(closed, DOCKER_CHECK_CLOSED_INTERVAL_MS - 1)).toBe(false);
    expect(due(closed, DOCKER_CHECK_CLOSED_INTERVAL_MS)).toBe(true);
  });

  test("while no check can pass, a closed gate waits a day too", () => {
    expect(DOCKER_CHECK_OPEN_INTERVAL_MS).toBe(24 * 60 * 60_000);
    const closed = stored({
      verdict: "unproven",
      reasonCodes: ["probe_unreadable"],
    });
    expect(due(closed, DOCKER_CHECK_OPEN_INTERVAL_MS - 1, false)).toBe(false);
    expect(due(closed, DOCKER_CHECK_OPEN_INTERVAL_MS, false)).toBe(true);
  });
});

test("a Docker Pod goes for a failure after it was made, never for an older one", () => {
  expect(dockerPodDoomed(AT, null)).toBe(false);
  expect(dockerPodDoomed(AT, after(-1))).toBe(false);
  expect(dockerPodDoomed(AT, after(1))).toBe(true);
});

test("the worker check counts for its own version alone, and keeps its time", () => {
  const last = stored({
    verdict: "failed",
    reasonCodes: ["network_reached"],
    details: { reached: ["api"], nodePorts: [10250] },
  });
  expect(workerIsolationCheckOf(last, "now")).toEqual({
    state: "failed",
    checked_at: AT.toISOString(),
    reached: ["api"],
    node_ports: [10250],
  });
  expect(workerIsolationCheckOf(last, "next")).toEqual({
    state: "not_checked",
    checked_at: AT.toISOString(),
    reached: [],
    node_ports: [],
  });
  expect(workerIsolationCheckOf(null, "now").state).toBe("not_checked");
});
