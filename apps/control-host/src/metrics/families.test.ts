import { describe, expect, test } from "bun:test";
import { WORKER_START_KINDS } from "@werft-ai/contracts";
import {
  OPEN_SESSION_HOLDINGS,
  type PlatformMetricsSnapshot,
  TOOL_DENIAL_BASES,
} from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import {
  firstSeen,
  METRIC_PREFIX,
  metricFamilies,
  OTHER,
  renderMetrics,
  sessionState,
  TOOL_LABEL_LIMIT,
  toolLabel,
} from "./families.ts";
import { metricsHandler } from "./server.ts";

const T0 = Date.parse("2026-10-01T00:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

function snapshot(
  overrides: Partial<PlatformMetricsSnapshot> = {},
): PlatformMetricsSnapshot {
  return {
    openSessions: [],
    recentEgressDenials: { total: 0, topSession: 0 },
    recentToolDenials: TOOL_DENIAL_BASES.map((basis) => ({ basis, count: 0 })),
    sessions: [],
    settledTurns: [],
    failedTurns: [],
    outcomeUnknownTurns: 0,
    waitingForCapacity: 0,
    warmSeats: { starting: 0, ready: 0, failed: 0 },
    unsavedSessions: [{ reason: "publish_failed", count: 1 }],
    heldRepliesUnanswered: 0,
    answersResumed: {
      judged_again: 2,
      too_late: 1,
      source_deleted: 0,
      text_gone: 0,
      sent_again: 0,
      unconfirmed: 0,
      stopped: 0,
    },
    slackUninstallPurgesOverdue: 0,
    slackOutbox: { rowErrors: 0, oldestWaitSeconds: 0 },
    toolCalls: [],
    providerUsage: [],
    launchQueue: { sessions: 0, oldestWaitSeconds: 0 },
    packageAdvisoryListAt: null,
    inputQueueOldestAgeSeconds: 0,
    conversationTurns: (["called", "engaged", "overheard"] as const).map(
      (value) => ({
        class: value,
        waiting: 0,
        oldestWaitSeconds: 0,
        running: 0,
      }),
    ),
    overheardUnlistenedDropped: 0,
    malformedAnswers: 0,
    repositoryReads: [],
    sessionWorkerImages: [],
    inputStorage: { usedBytes: 0, limitBytes: null },
    providerThrottles: [],
    seatHandovers: {
      told: 0,
      handed: 0,
      seconds: 0,
      le: [0, 0, 0, 0, 0, 0],
      late: 0,
    },
    providerLineWaits: [],
    providerLineOuts: [],
    schedulerPasses: null,
    workerStartups: [],
    ...overrides,
  };
}

// Two restores, 3 s and 40 s of workspace; only the first launch row was
// still there to give its slot-to-claim time.
const RESTORES: PlatformMetricsSnapshot["workerStartups"][number] = {
  startKind: "restore",
  startups: 2,
  phases: {
    launch: { count: 1, seconds: 4, le: [0, 0, 0, 1, 1, 1, 1, 1, 1, 1] },
    workspace: { count: 2, seconds: 43, le: [0, 0, 0, 1, 1, 1, 1, 2, 2, 2] },
    engine: { count: 2, seconds: 1.5, le: [0, 2, 2, 2, 2, 2, 2, 2, 2, 2] },
  },
};

const row = (
  status: string,
  admission: string,
  awaiting: { approval?: boolean; answer?: boolean } = {},
) => ({
  status,
  admission,
  awaitingApproval: awaiting.approval ?? false,
  awaitingAnswer: awaiting.answer ?? false,
  count: 1,
});

// A 3 s pass, a 12 s one that stopped launching at its time, and two that
// failed after 4 s and 7 s.
const PASSES: NonNullable<PlatformMetricsSnapshot["schedulerPasses"]> = {
  completed: 1,
  more: 1,
  failed: 2,
  durationSeconds: 26,
  durationLe: [0, 0, 0, 0, 0, 2, 3, 4, 4, 4, 4],
  launches: 5,
  reconciled: 9,
  idleStops: 1,
  workspacesScanned: 16,
  phaseSeconds: { reconcile: 1.5, make_room: 0.25, fill: 11.25, workspaces: 2 },
  lastPassEndAt: at(30),
};

const image = (
  image: string,
  status: string,
  admission: string,
  count: number,
) => ({ image, status, admission, count });

describe("session state", () => {
  test.each([
    [row("running", "active"), "running", "running"],
    [
      row("running", "active", { approval: true }),
      "awaiting_approval",
      "needs_input",
    ],
    [
      row("running", "active", { approval: true, answer: true }),
      "awaiting_approval",
      "needs_input",
    ],
    [row("idle", "active", { answer: true }), "awaiting_answer", "needs_input"],
    [row("queued", "active", { approval: true }), "queued", "queued"],
    [row("idle", "active"), "idle", "idle"],
    [row("failed", "active"), "failed", "failed"],
    [row("idle", "paused"), "paused", "idle"],
    [row("running", "pausing"), "paused", "running"],
    [row("idle", "resuming"), "idle", "idle"],
    [row("idle", "recovery_required"), "recovery_required", "idle"],
    [row("failed", "recovery_required"), "recovery_required", "failed"],
    // An emergency stop that cut a running turn: it waits on a decision.
    [row("stopped", "recovery_required"), "recovery_required", "stopped"],
    [row("stopped", "active"), "ended", "stopped"],
    [row("idle", "closed"), "ended", "idle"],
    [row("running", "stopping", { approval: true }), "ended", "needs_input"],
  ])("%o is %s", (input, state, status) => {
    expect(sessionState(input)).toEqual({ state, status } as never);
  });
});

describe("label values", () => {
  test("an MCP tool folds to its server", () => {
    expect(toolLabel("mcp__github__create_pull_request")).toBe("mcp__github");
    expect(toolLabel("mcp__my_server__do")).toBe("mcp__my_server");
    expect(toolLabel("mcp__github___do")).toBe("mcp__github_");
    expect(toolLabel("mcp__bare")).toBe("mcp__bare");
    expect(toolLabel("Bash")).toBe("Bash");
  });

  test("the first values seen stay; later ones fold into other, and a busy newcomer does not displace them", () => {
    const seen = Array.from({ length: TOOL_LABEL_LIMIT + 1 }, (_, i) => ({
      value: `tool${String(i).padStart(3, "0")}`,
      firstAt: at(i),
    }));
    const before = firstSeen(seen, TOOL_LABEL_LIMIT);
    expect(before("tool000")).toBe("tool000");
    expect(before("tool099")).toBe("tool099");
    expect(before("tool100")).toBe(OTHER);
    // Later scrapes: new names arrive, none of them ever enters.
    const after = firstSeen(
      [...seen, { value: "late", firstAt: at(10_000) }],
      TOOL_LABEL_LIMIT,
    );
    for (const { value } of seen) expect(after(value)).toBe(before(value));
    expect(after("late")).toBe(OTHER);
  });
});

// Labels whose values come from a small set, or from the capped names.
const ALLOWED_LABELS: Record<string, string[]> = {
  sessions: ["state", "status", "admission"],
  sessions_open: ["agent", "holding"],
  sessions_by_worker_image: ["image"],
  turns_total: ["status"],
  turns_failed_total: ["code"],
  turn_duration_seconds: ["status", "le"],
  turns_outcome_unknown: [],
  tool_calls_total: ["tool"],
  tool_calls: ["tool", "outcome"],
  provider_tokens_total: ["model", "priced_by", "kind"],
  provider_cost_usd_total: ["model", "priced_by"],
  provider_throttled: ["connection", "model"],
  provider_throttles_total: ["connection", "model"],
  provider_line_waiting: ["connection", "model", "grade"],
  provider_line_oldest_wait_seconds: ["connection", "model", "grade"],
  provider_line_agent_waiting: ["connection", "model", "grade", "agent"],
  provider_line_agent_oldest_wait_seconds: [
    "connection",
    "model",
    "grade",
    "agent",
  ],
  provider_line_agent_sent_last_minute: ["connection", "model", "agent"],
  launch_queue_sessions: [],
  package_advisory_list_age_seconds: [],
  launch_queue_oldest_wait_seconds: [],
  scheduler_pass_duration_seconds: ["le"],
  scheduler_passes_total: ["outcome"],
  scheduler_pass_launches_total: [],
  scheduler_pass_reconciled_total: [],
  scheduler_pass_idle_stops_total: [],
  scheduler_pass_workspaces_scanned_total: [],
  scheduler_pass_phase_seconds_total: ["phase"],
  scheduler_last_pass_end_timestamp_seconds: [],
  worker_startups_total: ["start_kind"],
  worker_startup_duration_seconds: ["phase", "start_kind", "le"],
  sessions_waiting_for_capacity: [],
  warm_seats: ["state"],
  seat_handover_requested_total: [],
  seat_handover_duration_seconds: ["le"],
  seat_handover_late_total: [],
  sessions_unsaved: ["reason"],
  held_replies_unanswered: [],
  unasked_answers_resumed: ["result"],
  slack_uninstall_purges_overdue: [],
  slack_outbox_row_errors: [],
  slack_outbox_oldest_wait_seconds: [],
  input_queue_oldest_age_seconds: [],
  egress_denials_last_10m: [],
  egress_denials_top_session_last_10m: [],
  tool_denials_last_10m: ["basis"],
  conversation_turns_waiting: ["class"],
  conversation_turns_oldest_wait_seconds: ["class"],
  conversation_turns_running: ["class"],
  conversation_overheard_unlistened_dropped_total: [],
  conversation_malformed_answers_total: [],
  conversation_repository_reads_total: ["tool", "outcome"],
  input_storage_used_bytes: [],
  input_storage_limit_bytes: [],
  input_storage_limit_reached: ["threshold"],
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("cardinality", () => {
  // A busy installation: many sessions, many distinct tool and model names.
  const busy = snapshot({
    sessions: Array.from({ length: 6 }, (_, i) =>
      row(
        ["queued", "running", "idle", "failed", "stopped", "running"][i] ??
          "idle",
        "active",
      ),
    ),
    settledTurns: [
      {
        status: "completed",
        count: 3,
        timed: 3,
        seconds: 12,
        le: [0, 1, 3, 3, 3, 3, 3, 3, 3, 3],
      },
    ],
    toolCalls: Array.from({ length: 300 }, (_, i) => ({
      name: i % 2 === 0 ? `tool-${i}` : `mcp__srv${i % 7}__op${i}`,
      outcome: "ok" as const,
      count: 1,
      firstAt: at(i),
    })),
    providerUsage: Array.from({ length: 80 }, (_, i) => ({
      model: `model-${i}`,
      pricedBy: "table" as const,
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: "0.000001",
      firstAt: at(i),
    })),
    providerThrottles: Array.from({ length: 80 }, (_, i) => ({
      connectionId: "anthropic-main",
      model: `model-${i}`,
      throttled: i % 2 === 0,
      count: 1,
      firstAt: at(i),
    })),
    providerLineWaits: Array.from({ length: 80 }, (_, i) => ({
      connectionId: "anthropic-main",
      model: `model-${i}`,
      grade: i % 2 === 0 ? ("first" as const) : ("second" as const),
      agent: `agent-${i}`,
      waiting: 1,
      oldestWaitSeconds: i,
    })),
    providerLineOuts: Array.from({ length: 80 }, (_, i) => ({
      connectionId: "anthropic-main",
      model: `model-${i}`,
      agent: `agent-${i}`,
      sent: 1,
    })),
    schedulerPasses: PASSES,
    workerStartups: WORKER_START_KINDS.map((startKind) => ({
      ...RESTORES,
      startKind,
    })),
    openSessions: Array.from({ length: 80 }, (_, i) => ({
      agent: `agent-${i}`,
      holding:
        OPEN_SESSION_HOLDINGS[i % OPEN_SESSION_HOLDINGS.length] ?? "seat",
      count: 1,
    })),
  });

  test("every label is a known one and no value is an id", () => {
    for (const family of metricFamilies(busy)) {
      const allowed = ALLOWED_LABELS[family.name];
      expect(allowed, family.name).toBeDefined();
      for (const sample of family.samples) {
        for (const [key, value] of Object.entries(sample.labels)) {
          expect(allowed, `${family.name}.${key}`).toContain(key);
          expect(value, `${family.name}.${key}`).not.toMatch(UUID);
        }
      }
    }
  });

  test("tool and model series stay within their caps, other included", () => {
    const families = Object.fromEntries(
      metricFamilies(busy).map((family) => [family.name, family]),
    );
    const values = (name: string, label: string) =>
      new Set(families[name]?.samples.map((s) => s.labels[label]));
    expect(values("tool_calls_total", "tool").size).toBeLessThanOrEqual(
      TOOL_LABEL_LIMIT + 1,
    );
    expect(values("tool_calls_total", "tool").has(OTHER)).toBe(true);
    expect(values("provider_cost_usd_total", "model").size).toBe(51);
    expect(values("provider_throttles_total", "model").size).toBe(51);
    expect(values("provider_throttled", "model").size).toBe(51);
    // Folded calls are summed, not dropped.
    const total = families.tool_calls_total?.samples.reduce(
      (sum, s) => sum + Number(s.value),
      0,
    );
    expect(total).toBe(300);
  });
});

describe("exposition", () => {
  test("renders names under the one prefix, histogram series and exact cost sums", () => {
    const text = renderMetrics(
      snapshot({
        sessions: [row("running", "active", { approval: true })],
        settledTurns: [
          {
            status: "completed",
            count: 2,
            timed: 1,
            seconds: 42.5,
            le: [0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
          },
        ],
        failedTurns: [
          { code: "PROVIDER_BUSY", count: 3 },
          { code: "none", count: 1 },
        ],
        outcomeUnknownTurns: 1,
        toolCalls: [
          { name: 'we"ird\\name', outcome: "denied", count: 2, firstAt: at(0) },
        ],
        providerUsage: [
          // One pair kept in two slots of the totals: one sample, summed.
          {
            model: "claude-sonnet-5",
            pricedBy: "table",
            inputTokens: 60,
            outputTokens: 15,
            cacheReadInputTokens: 7,
            cacheCreationInputTokens: 0,
            costUsd: "0.060001",
            firstAt: at(2),
          },
          {
            model: "claude-sonnet-5",
            pricedBy: "table",
            inputTokens: 40,
            outputTokens: 5,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 3,
            costUsd: "0.04",
            firstAt: at(0),
          },
          {
            model: "claude-sonnet-5",
            pricedBy: "fallback",
            inputTokens: 1,
            outputTokens: 1,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUsd: "12.5",
            firstAt: at(1),
          },
        ],
        launchQueue: { sessions: 2, oldestWaitSeconds: 17.25 },
        inputQueueOldestAgeSeconds: 3,
        sessionWorkerImages: [
          image("ghcr.io/x/worker@sha256:aa", "running", "active", 2),
          image("ghcr.io/x/worker@sha256:aa", "idle", "paused", 1),
          image("ghcr.io/x/worker@sha256:bb", "idle", "recovery_required", 1),
          // Ended either way: by status, and by admission.
          image("ghcr.io/x/worker@sha256:bb", "stopped", "active", 5),
          image("ghcr.io/x/worker@sha256:cc", "idle", "closed", 4),
        ],
      }),
    );
    const lines = text.trimEnd().split("\n");
    for (const line of lines) {
      if (line.startsWith("#")) continue;
      expect(line.startsWith(`${METRIC_PREFIX}_`), line).toBe(true);
    }
    expect(lines).toContain(
      'werft_sessions{state="awaiting_approval",status="needs_input",admission="active"} 1',
    );
    expect(lines).toContain("# TYPE werft_turn_duration_seconds histogram");
    expect(lines).toContain(
      'werft_turn_duration_seconds_bucket{status="completed",le="60"} 1',
    );
    expect(lines).toContain(
      'werft_turn_duration_seconds_bucket{status="completed",le="+Inf"} 1',
    );
    expect(lines).toContain(
      'werft_turn_duration_seconds_sum{status="completed"} 42.5',
    );
    expect(lines).toContain('werft_turns_total{status="completed"} 2');
    expect(lines).toContain('werft_turns_failed_total{code="PROVIDER_BUSY"} 3');
    expect(lines).toContain('werft_turns_failed_total{code="none"} 1');
    expect(lines).toContain(
      'werft_tool_calls{tool="we\\"ird\\\\name",outcome="denied"} 2',
    );
    expect(lines).toContain(
      'werft_provider_cost_usd_total{model="claude-sonnet-5",priced_by="fallback"} 12.500000',
    );
    expect(
      lines.filter((line) =>
        line.startsWith(
          'werft_provider_cost_usd_total{model="claude-sonnet-5",priced_by="table"}',
        ),
      ),
    ).toEqual([
      'werft_provider_cost_usd_total{model="claude-sonnet-5",priced_by="table"} 0.100001',
    ]);
    expect(lines).toContain(
      'werft_provider_tokens_total{model="claude-sonnet-5",priced_by="table",kind="cache_read"} 7',
    );
    expect(lines).toContain("werft_launch_queue_oldest_wait_seconds 17.25");
    expect(lines).toContain("werft_input_queue_oldest_age_seconds 3");
    expect(
      lines.filter((line) =>
        line.startsWith("werft_sessions_by_worker_image{"),
      ),
    ).toEqual([
      'werft_sessions_by_worker_image{image="ghcr.io/x/worker@sha256:aa"} 3',
      'werft_sessions_by_worker_image{image="ghcr.io/x/worker@sha256:bb"} 1',
    ]);
    expect(text).toContain("not Kubernetes infrastructure cost");
  });

  test("costs folded into other add up to the micro-dollar", () => {
    const providerUsage = Array.from({ length: 52 }, (_, i) => ({
      model: `m${i}`,
      pricedBy: "table" as const,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: "0.100001",
      firstAt: at(i),
    }));
    expect(renderMetrics(snapshot({ providerUsage }))).toContain(
      'werft_provider_cost_usd_total{model="other",priced_by="table"} 0.200002',
    );
  });

  test("without the session limits the launch queue has no sample; the rest still render", () => {
    const lines = renderMetrics(
      snapshot({ launchQueue: null, inputQueueOldestAgeSeconds: 3 }),
    )
      .trimEnd()
      .split("\n");
    expect(
      lines.filter((line) => line.startsWith("werft_launch_queue_")),
    ).toEqual([]);
    expect(lines).toContain("werft_input_queue_oldest_age_seconds 3");
  });

  test("the age of the advisory list is a sample once there is a list", () => {
    const name = "werft_package_advisory_list_age_seconds";
    const sampled = (packageAdvisoryListAt: Date | null) =>
      renderMetrics(snapshot({ packageAdvisoryListAt }))
        .split("\n")
        .find((line) => line.startsWith(`${name} `));
    expect(sampled(null)).toBeUndefined();
    const age = Number(
      sampled(new Date(Date.now() - 3_600_000))?.slice(name.length),
    );
    expect(age).toBeGreaterThanOrEqual(3600);
    expect(age).toBeLessThan(3660);
  });

  test("the sessions waiting for room are always a sample, zero included: the alert on a wait that does not end reads it", () => {
    for (const waitingForCapacity of [0, 3]) {
      const lines = renderMetrics(snapshot({ waitingForCapacity }))
        .trimEnd()
        .split("\n");
      expect(lines).toContain(
        "# TYPE werft_sessions_waiting_for_capacity gauge",
      );
      expect(lines).toContain(
        `werft_sessions_waiting_for_capacity ${waitingForCapacity}`,
      );
    }
  });

  test("warm seats are a sample per state, zeros included", () => {
    const lines = renderMetrics(
      snapshot({ warmSeats: { starting: 1, ready: 2, failed: 0 } }),
    ).split("\n");
    expect(lines).toContain("# TYPE werft_warm_seats gauge");
    expect(lines.filter((line) => line.startsWith("werft_warm_seats"))).toEqual(
      [
        'werft_warm_seats{state="starting"} 1',
        'werft_warm_seats{state="ready"} 2',
        'werft_warm_seats{state="failed"} 0',
      ],
    );
  });

  test("seat handovers are a counter of the workers told, a histogram of the slots that came back and a counter of those that came back late, zeros included", () => {
    const none = renderMetrics(snapshot()).trimEnd().split("\n");
    expect(none).toContain(
      "# TYPE werft_seat_handover_requested_total counter",
    );
    expect(none).toContain("werft_seat_handover_requested_total 0");
    expect(none).toContain("werft_seat_handover_duration_seconds_count 0");
    expect(none).toContain("# TYPE werft_seat_handover_late_total counter");
    expect(none).toContain("werft_seat_handover_late_total 0");

    const lines = renderMetrics(
      snapshot({
        seatHandovers: {
          told: 5,
          handed: 3,
          seconds: 142.5,
          le: [0, 1, 1, 2, 2, 3],
          late: 1,
        },
      }),
    )
      .trimEnd()
      .split("\n");

    expect(lines).toContain("werft_seat_handover_requested_total 5");
    expect(lines).toContain("werft_seat_handover_late_total 1");
    expect(lines).toContain(
      "# TYPE werft_seat_handover_duration_seconds histogram",
    );
    expect(
      lines.filter((line) =>
        line.startsWith("werft_seat_handover_duration_seconds"),
      ),
    ).toEqual([
      'werft_seat_handover_duration_seconds_bucket{le="5"} 0',
      'werft_seat_handover_duration_seconds_bucket{le="15"} 1',
      'werft_seat_handover_duration_seconds_bucket{le="30"} 1',
      'werft_seat_handover_duration_seconds_bucket{le="60"} 2',
      'werft_seat_handover_duration_seconds_bucket{le="120"} 2',
      'werft_seat_handover_duration_seconds_bucket{le="300"} 3',
      'werft_seat_handover_duration_seconds_bucket{le="+Inf"} 3',
      "werft_seat_handover_duration_seconds_sum 142.5",
      "werft_seat_handover_duration_seconds_count 3",
    ]);
  });
});

describe("conversation turns", () => {
  const lines = (
    conversationTurns: PlatformMetricsSnapshot["conversationTurns"],
  ) => renderMetrics(snapshot({ conversationTurns })).trimEnd().split("\n");

  test("each priority class is a sample of waiting, oldest wait and running, zero included", () => {
    const out = lines([
      { class: "called", waiting: 2, oldestWaitSeconds: 40.5, running: 1 },
      { class: "engaged", waiting: 1, oldestWaitSeconds: 12, running: 0 },
      { class: "overheard", waiting: 0, oldestWaitSeconds: 0, running: 3 },
    ]);
    const of = (prefix: string) =>
      out.filter((line) => line.startsWith(`werft_${prefix}{`));
    expect(of("conversation_turns_waiting")).toEqual([
      'werft_conversation_turns_waiting{class="called"} 2',
      'werft_conversation_turns_waiting{class="engaged"} 1',
      'werft_conversation_turns_waiting{class="overheard"} 0',
    ]);
    expect(of("conversation_turns_oldest_wait_seconds")).toEqual([
      'werft_conversation_turns_oldest_wait_seconds{class="called"} 40.5',
      'werft_conversation_turns_oldest_wait_seconds{class="engaged"} 12',
      'werft_conversation_turns_oldest_wait_seconds{class="overheard"} 0',
    ]);
    expect(of("conversation_turns_running")).toEqual([
      'werft_conversation_turns_running{class="called"} 1',
      'werft_conversation_turns_running{class="engaged"} 0',
      'werft_conversation_turns_running{class="overheard"} 3',
    ]);
    expect(out).toContain("# TYPE werft_conversation_turns_running gauge");
  });

  test("their help speaks of order alone: no word of a ceiling on turns", () => {
    const help = metricFamilies(snapshot())
      .filter((family) => family.name.startsWith("conversation_turns_"))
      .map((family) => family.help);
    expect(help).toHaveLength(3);
    for (const text of help) {
      expect(text).not.toMatch(
        /\b(cap|caps|limit|limits|quota|full|cells?)\b/i,
      );
    }
  });
});

describe("refusals of the last ten minutes", () => {
  const samples = (overrides: Partial<PlatformMetricsSnapshot>) =>
    renderMetrics(snapshot(overrides))
      .trimEnd()
      .split("\n")
      .filter(
        (line) =>
          !line.startsWith("#") &&
          (line.startsWith("werft_egress_denials_") ||
            line.startsWith("werft_tool_denials_")),
      );

  test("blocked destinations: the sum and one session's most, with no label; tool refusals by every denying basis", () => {
    expect(
      samples({
        recentEgressDenials: { total: 31, topSession: 24 },
        recentToolDenials: TOOL_DENIAL_BASES.map((basis, i) => ({
          basis,
          count: i * 2,
        })),
      }),
    ).toEqual([
      "werft_egress_denials_last_10m 31",
      "werft_egress_denials_top_session_last_10m 24",
      'werft_tool_denials_last_10m{basis="not_permitted"} 0',
      'werft_tool_denials_last_10m{basis="hook_deny"} 2',
      'werft_tool_denials_last_10m{basis="approval_denied"} 4',
      'werft_tool_denials_last_10m{basis="approval_expired"} 6',
      'werft_tool_denials_last_10m{basis="approval_cancelled"} 8',
    ]);
  });

  test("none: every sample is there at 0, so an alert reads a series from the start", () => {
    expect(samples({})).toEqual([
      "werft_egress_denials_last_10m 0",
      "werft_egress_denials_top_session_last_10m 0",
      ...TOOL_DENIAL_BASES.map(
        (basis) => `werft_tool_denials_last_10m{basis="${basis}"} 0`,
      ),
    ]);
  });
});

describe("overheard posts dropped as listening stopped", () => {
  test("one counter with no label, zero included", () => {
    const of = (overheardUnlistenedDropped: number) =>
      renderMetrics(snapshot({ overheardUnlistenedDropped }))
        .trimEnd()
        .split("\n")
        .filter((line) =>
          line.includes(
            "werft_conversation_overheard_unlistened_dropped_total",
          ),
        );
    expect(of(7)).toEqual([
      "# HELP werft_conversation_overheard_unlistened_dropped_total Overheard channel posts removed from the judgment buffer before any judgment read them, because the agent stopped listening to the channel.",
      "# TYPE werft_conversation_overheard_unlistened_dropped_total counter",
      "werft_conversation_overheard_unlistened_dropped_total 7",
    ]);
    expect(of(0).at(-1)).toBe(
      "werft_conversation_overheard_unlistened_dropped_total 0",
    );
  });
});

test("judgment and summary answers not in their shape are one counter with no label, zero included", () => {
  const of = (malformedAnswers: number) =>
    renderMetrics(snapshot({ malformedAnswers }))
      .split("\n")
      .filter((line) =>
        line.startsWith("werft_conversation_malformed_answers_total"),
      );
  expect(of(3)).toEqual(["werft_conversation_malformed_answers_total 3"]);
  expect(of(0)).toEqual(["werft_conversation_malformed_answers_total 0"]);
});

describe("repository reads of agents' own turns", () => {
  const lines = (repositoryReads: PlatformMetricsSnapshot["repositoryReads"]) =>
    renderMetrics(snapshot({ repositoryReads }))
      .trimEnd()
      .split("\n")
      .filter((line) =>
        line.includes("werft_conversation_repository_reads_total"),
      );

  test("one counter by tool and outcome, as the tallies hold them", () => {
    const out = lines([
      { tool: "read_repository_file", outcome: "read", count: 4 },
      {
        tool: "read_repository_file",
        outcome: "private_repository",
        count: 2,
      },
      { tool: "read_ci_status", outcome: "unavailable", count: 1 },
    ]);
    expect(out).toEqual([
      "# HELP werft_conversation_repository_reads_total Repository reads by agents' own conversation turns, by tool and outcome: read, or the reason it was refused (such as private_repository, repository_not_allowed or unavailable).",
      "# TYPE werft_conversation_repository_reads_total counter",
      'werft_conversation_repository_reads_total{tool="read_repository_file",outcome="read"} 4',
      'werft_conversation_repository_reads_total{tool="read_repository_file",outcome="private_repository"} 2',
      'werft_conversation_repository_reads_total{tool="read_ci_status",outcome="unavailable"} 1',
    ]);
  });

  test("no agent, repository or path is a label, so series do not grow with them", () => {
    const [family] = metricFamilies(
      snapshot({
        repositoryReads: [
          { tool: "list_repositories", outcome: "read", count: 1 },
        ],
      }),
    ).filter((each) => each.name === "conversation_repository_reads_total");
    expect(
      family?.samples.flatMap((sample) => Object.keys(sample.labels)),
    ).toEqual(["tool", "outcome"]);
    expect(lines([]).length).toBe(2);
  });
});

describe("handler", () => {
  const logger = createLogger({ level: "error" });
  const get = (path: string) => new Request(`http://metrics${path}`);

  test("concurrent scrapes share one read", async () => {
    let reads = 0;
    let release: (text: string) => void = () => {};
    const handler = metricsHandler(() => {
      reads++;
      if (reads > 1) return Promise.resolve("x 2\n");
      return new Promise((resolve) => {
        release = resolve;
      });
    }, logger);
    const first = handler(get("/metrics"));
    const second = handler(get("/metrics"));
    release("x 1\n");
    const responses = await Promise.all([first, second]);
    expect(reads).toBe(1);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("version=0.0.4");
      expect(await response.text()).toBe("x 1\n");
    }
    await handler(get("/metrics"));
    expect(reads).toBe(2);
  });

  test("a failed read answers 503 and the next scrape reads again", async () => {
    let fail = true;
    const handler = metricsHandler(async () => {
      if (fail) throw new Error("database gone");
      return "x 1\n";
    }, logger);
    expect((await handler(get("/metrics"))).status).toBe(503);
    fail = false;
    expect((await handler(get("/metrics"))).status).toBe(200);
  });

  test("only /metrics and /healthz answer", async () => {
    const handler = metricsHandler(async () => "", logger);
    expect((await handler(get("/healthz"))).status).toBe(200);
    expect((await handler(get("/v1/sessions"))).status).toBe(404);
    expect(
      (await handler(new Request("http://metrics/metrics", { method: "POST" })))
        .status,
    ).toBe(405);
  });
});
describe("provider throttles", () => {
  const lines = (
    providerThrottles: PlatformMetricsSnapshot["providerThrottles"],
  ) => renderMetrics(snapshot({ providerThrottles })).split("\n");

  test("1 while the retry-after runs, 0 after; the count as kept", () => {
    const out = lines([
      {
        connectionId: "anthropic-main",
        model: "claude-sonnet-5-5",
        throttled: true,
        count: 3,
        firstAt: at(0),
      },
      {
        connectionId: "anthropic-main",
        model: "claude-haiku-5-5",
        throttled: false,
        count: 1,
        firstAt: at(1),
      },
    ]);
    expect(out).toContain(
      'werft_provider_throttled{connection="anthropic-main",model="claude-sonnet-5-5"} 1',
    );
    expect(out).toContain(
      'werft_provider_throttled{connection="anthropic-main",model="claude-haiku-5-5"} 0',
    );
    expect(out).toContain(
      'werft_provider_throttles_total{connection="anthropic-main",model="claude-sonnet-5-5"} 3',
    );
    expect(out).toContain("# TYPE werft_provider_throttles_total counter");
  });

  test("no 429 kept yet: the families are there with no sample", () => {
    const out = lines([]);
    expect(out).toContain("# TYPE werft_provider_throttled gauge");
    expect(
      out.filter((line) => line.startsWith("werft_provider_throttle")),
    ).toEqual([]);
  });
});

describe("open sessions", () => {
  const lines = (openSessions: PlatformMetricsSnapshot["openSessions"]) =>
    renderMetrics(snapshot({ openSessions }))
      .split("\n")
      .filter((line) => /^(# TYPE )?werft_sessions_open[{ ]/.test(line));

  test("one gauge by agent and holding, as read; their sum is every open session", () => {
    const rendered = lines([
      { agent: "helper", holding: "seat", count: 2 },
      { agent: "helper", holding: "volume", count: 5 },
      { agent: "triage", holding: "checkpoint", count: 7 },
      { agent: "_none", holding: "paused", count: 1 },
    ]);
    expect(rendered).toEqual([
      "# TYPE werft_sessions_open gauge",
      'werft_sessions_open{agent="helper",holding="seat"} 2',
      'werft_sessions_open{agent="helper",holding="volume"} 5',
      'werft_sessions_open{agent="triage",holding="checkpoint"} 7',
      'werft_sessions_open{agent="_none",holding="paused"} 1',
    ]);
    const sum = rendered
      .slice(1)
      .reduce((total, line) => total + Number(line.split(" ")[1]), 0);
    expect(sum).toBe(15);
  });

  test("labelled by agent alone: no team, workspace or session label", () => {
    const family = metricFamilies(
      snapshot({
        openSessions: OPEN_SESSION_HOLDINGS.map((holding) => ({
          agent: "helper",
          holding,
          count: 1,
        })),
      }),
    ).find((f) => f.name === "sessions_open");
    expect(family?.samples).toHaveLength(OPEN_SESSION_HOLDINGS.length);
    for (const sample of family?.samples ?? []) {
      expect(Object.keys(sample.labels).sort()).toEqual(["agent", "holding"]);
    }
    expect(family?.help).not.toMatch(/team/i);
  });

  test("no open session: the family is there with no sample", () => {
    expect(lines([])).toEqual(["# TYPE werft_sessions_open gauge"]);
  });
});

describe("provider line waits", () => {
  const throttle = {
    connectionId: "anthropic-main",
    model: "claude-sonnet-5-5",
    throttled: true,
    count: 1,
    firstAt: at(0),
  };
  const wait = (
    grade: "first" | "second",
    agent: string,
    waiting: number,
    oldestWaitSeconds: number,
  ) => ({
    connectionId: "anthropic-main",
    model: "claude-sonnet-5-5",
    grade,
    agent,
    waiting,
    oldestWaitSeconds,
  });
  const lines = (
    providerLineWaits: PlatformMetricsSnapshot["providerLineWaits"],
  ) =>
    renderMetrics(
      snapshot({ providerThrottles: [throttle], providerLineWaits }),
    )
      .split("\n")
      .filter((line) => line.startsWith("werft_provider_line_"));
  const place = 'connection="anthropic-main",model="claude-sonnet-5-5"';

  test("two first and three second: 2 and 3 by grade, each with its longest wait, and by agent", () => {
    expect(
      lines([
        wait("first", "helper", 1, 12),
        wait("first", "triage", 1, 40),
        wait("second", "helper", 3, 75),
      ]),
    ).toEqual([
      `werft_provider_line_waiting{${place},grade="first"} 2`,
      `werft_provider_line_waiting{${place},grade="second"} 3`,
      `werft_provider_line_oldest_wait_seconds{${place},grade="first"} 40`,
      `werft_provider_line_oldest_wait_seconds{${place},grade="second"} 75`,
      `werft_provider_line_agent_waiting{${place},grade="first",agent="helper"} 1`,
      `werft_provider_line_agent_waiting{${place},grade="first",agent="triage"} 1`,
      `werft_provider_line_agent_waiting{${place},grade="second",agent="helper"} 3`,
      `werft_provider_line_agent_oldest_wait_seconds{${place},grade="first",agent="helper"} 12`,
      `werft_provider_line_agent_oldest_wait_seconds{${place},grade="first",agent="triage"} 40`,
      `werft_provider_line_agent_oldest_wait_seconds{${place},grade="second",agent="helper"} 75`,
    ]);
  });

  test("an empty line is 0 in both grades, with no agent series", () => {
    expect(lines([])).toEqual([
      `werft_provider_line_waiting{${place},grade="first"} 0`,
      `werft_provider_line_waiting{${place},grade="second"} 0`,
      `werft_provider_line_oldest_wait_seconds{${place},grade="first"} 0`,
      `werft_provider_line_oldest_wait_seconds{${place},grade="second"} 0`,
    ]);
  });

  test("calls let out in the last minute are given by agent, only for agents with one", () => {
    const sent = (
      providerLineOuts: PlatformMetricsSnapshot["providerLineOuts"],
    ) =>
      renderMetrics(
        snapshot({ providerThrottles: [throttle], providerLineOuts }),
      )
        .split("\n")
        .filter((line) =>
          line.startsWith("werft_provider_line_agent_sent_last_minute"),
        );
    const out = (agent: string, count: number) => ({
      connectionId: "anthropic-main",
      model: "claude-sonnet-5-5",
      agent,
      sent: count,
    });
    expect(sent([out("helper", 12), out("_unknown", 2)])).toEqual([
      `werft_provider_line_agent_sent_last_minute{${place},agent="helper"} 12`,
      `werft_provider_line_agent_sent_last_minute{${place},agent="_unknown"} 2`,
    ]);
    expect(sent([])).toEqual([]);
  });
});

describe("input storage", () => {
  const lines = (usedBytes: number, limitBytes: number | null) =>
    renderMetrics(snapshot({ inputStorage: { usedBytes, limitBytes } })).split(
      "\n",
    );

  test("warns at 80% of the limit and at the limit", () => {
    expect(lines(799, 1_000)).toContain(
      'werft_input_storage_limit_reached{threshold="0.8"} 0',
    );
    const at80 = lines(800, 1_000);
    expect(at80).toContain("werft_input_storage_used_bytes 800");
    expect(at80).toContain("werft_input_storage_limit_bytes 1000");
    expect(at80).toContain(
      'werft_input_storage_limit_reached{threshold="0.8"} 1',
    );
    expect(at80).toContain(
      'werft_input_storage_limit_reached{threshold="1"} 0',
    );
    expect(lines(1_000, 1_000)).toContain(
      'werft_input_storage_limit_reached{threshold="1"} 1',
    );
  });

  test("with no readable limit only the used bytes are given", () => {
    const out = lines(800, null);
    expect(out).toContain("werft_input_storage_used_bytes 800");
    expect(
      out.filter((line) => line.startsWith("werft_input_storage_limit")),
    ).toEqual([]);
  });
});

describe("scheduler passes", () => {
  const lines = (schedulerPasses: PlatformMetricsSnapshot["schedulerPasses"]) =>
    renderMetrics(snapshot({ schedulerPasses }))
      .split("\n")
      .filter((line) => line.includes("werft_scheduler_"));

  test("the totals render as one histogram, the counters and the last end", () => {
    expect(lines(PASSES)).toEqual([
      "# HELP werft_scheduler_pass_duration_seconds Wall-clock time of each scheduler pass that ran under the pass lock, from taking the lock to its summary line.",
      "# TYPE werft_scheduler_pass_duration_seconds histogram",
      'werft_scheduler_pass_duration_seconds_bucket{le="0.1"} 0',
      'werft_scheduler_pass_duration_seconds_bucket{le="0.25"} 0',
      'werft_scheduler_pass_duration_seconds_bucket{le="0.5"} 0',
      'werft_scheduler_pass_duration_seconds_bucket{le="1"} 0',
      'werft_scheduler_pass_duration_seconds_bucket{le="2.5"} 0',
      'werft_scheduler_pass_duration_seconds_bucket{le="5"} 2',
      'werft_scheduler_pass_duration_seconds_bucket{le="10"} 3',
      'werft_scheduler_pass_duration_seconds_bucket{le="20"} 4',
      'werft_scheduler_pass_duration_seconds_bucket{le="30"} 4',
      'werft_scheduler_pass_duration_seconds_bucket{le="60"} 4',
      'werft_scheduler_pass_duration_seconds_bucket{le="180"} 4',
      'werft_scheduler_pass_duration_seconds_bucket{le="+Inf"} 4',
      "werft_scheduler_pass_duration_seconds_sum 26",
      "werft_scheduler_pass_duration_seconds_count 4",
      "# HELP werft_scheduler_passes_total Scheduler passes that ran under the pass lock: completed, more (it stopped launching at its time with sessions still in line), or failed (a step failed, the pass exited non-zero; it outranks more).",
      "# TYPE werft_scheduler_passes_total counter",
      'werft_scheduler_passes_total{outcome="completed"} 1',
      'werft_scheduler_passes_total{outcome="more"} 1',
      'werft_scheduler_passes_total{outcome="failed"} 2',
      "# HELP werft_scheduler_pass_launches_total Workers the scheduler passes launched.",
      "# TYPE werft_scheduler_pass_launches_total counter",
      "werft_scheduler_pass_launches_total 5",
      "# HELP werft_scheduler_pass_reconciled_total Executions the scheduler passes went through against the provider, summed over the passes.",
      "# TYPE werft_scheduler_pass_reconciled_total counter",
      "werft_scheduler_pass_reconciled_total 9",
      "# HELP werft_scheduler_pass_idle_stops_total Idle workers the scheduler passes asked to stop so a waiting session gets their room.",
      "# TYPE werft_scheduler_pass_idle_stops_total counter",
      "werft_scheduler_pass_idle_stops_total 1",
      "# HELP werft_scheduler_pass_workspaces_scanned_total Workspace volumes the scheduler passes listed for reclaim, every one listed, summed over the passes.",
      "# TYPE werft_scheduler_pass_workspaces_scanned_total counter",
      "werft_scheduler_pass_workspaces_scanned_total 16",
      "# HELP werft_scheduler_pass_phase_seconds_total Time the scheduler passes spent in each phase: reconcile (rows against the provider, orphans, networks), make_room (idle stops, parks, seat handovers, yields), fill (launches), workspaces (volume reclaim).",
      "# TYPE werft_scheduler_pass_phase_seconds_total counter",
      'werft_scheduler_pass_phase_seconds_total{phase="reconcile"} 1.5',
      'werft_scheduler_pass_phase_seconds_total{phase="make_room"} 0.25',
      'werft_scheduler_pass_phase_seconds_total{phase="fill"} 11.25',
      'werft_scheduler_pass_phase_seconds_total{phase="workspaces"} 2',
      "# HELP werft_scheduler_last_pass_end_timestamp_seconds When the last scheduler pass that ran under the pass lock ended, in Unix seconds on the database's clock.",
      "# TYPE werft_scheduler_last_pass_end_timestamp_seconds gauge",
      `werft_scheduler_last_pass_end_timestamp_seconds ${at(30).getTime() / 1_000}`,
    ]);
  });

  test("count minus the 10 s bucket is the passes past the line", () => {
    const families = Object.fromEntries(
      metricFamilies(snapshot({ schedulerPasses: PASSES })).map((family) => [
        family.name,
        family,
      ]),
    );
    const samples = families.scheduler_pass_duration_seconds?.samples ?? [];
    const value = (suffix: string, le?: string) =>
      Number(
        samples.find(
          (s) =>
            s.suffix === suffix && (le === undefined || s.labels.le === le),
        )?.value,
      );
    expect(value("_count") - value("_bucket", "10")).toBe(1);
  });

  test("no totals row: every scheduler family is there with no sample, not a zero", () => {
    const out = lines(null);
    expect(out).toContain(
      "# TYPE werft_scheduler_pass_duration_seconds histogram",
    );
    expect(out.filter((line) => !line.startsWith("#"))).toEqual([]);
  });
});

describe("worker startups", () => {
  const lines = (workerStartups: PlatformMetricsSnapshot["workerStartups"]) =>
    renderMetrics(snapshot({ workerStartups }))
      .split("\n")
      .filter(
        (line) =>
          line.includes("werft_worker_startup") && !line.startsWith("#"),
      );

  test("a counter by start kind and one histogram per phase and start kind", () => {
    const out = lines([RESTORES]);
    expect(out.slice(0, 1)).toEqual([
      'werft_worker_startups_total{start_kind="restore"} 2',
    ]);
    const phase = (name: string) =>
      out.filter((line) => line.includes(`phase="${name}"`));
    expect(phase("workspace")).toEqual([
      ...["0.5", "1", "2.5"].map(
        (le) =>
          `werft_worker_startup_duration_seconds_bucket{phase="workspace",start_kind="restore",le="${le}"} 0`,
      ),
      ...["5", "10", "20", "30"].map(
        (le) =>
          `werft_worker_startup_duration_seconds_bucket{phase="workspace",start_kind="restore",le="${le}"} 1`,
      ),
      ...["60", "120", "300", "+Inf"].map(
        (le) =>
          `werft_worker_startup_duration_seconds_bucket{phase="workspace",start_kind="restore",le="${le}"} 2`,
      ),
      'werft_worker_startup_duration_seconds_sum{phase="workspace",start_kind="restore"} 43',
      'werft_worker_startup_duration_seconds_count{phase="workspace",start_kind="restore"} 2',
    ]);
    // The launch phase counts only the startups whose launch row said it: its
    // +Inf bucket is that count (1), not the startups (2).
    expect(phase("launch")).toContain(
      'werft_worker_startup_duration_seconds_count{phase="launch",start_kind="restore"} 1',
    );
    expect(phase("launch")).toContain(
      'werft_worker_startup_duration_seconds_bucket{phase="launch",start_kind="restore",le="+Inf"} 1',
    );
    expect(phase("engine")).toContain(
      'werft_worker_startup_duration_seconds_sum{phase="engine",start_kind="restore"} 1.5',
    );
  });

  test("each start kind reported is its own series, and one not reported has none", () => {
    const clone = { ...RESTORES, startKind: "clone" as const, startups: 1 };
    const out = lines([RESTORES, clone]);
    expect(
      out.filter((line) => line.startsWith("werft_worker_startups_total")),
    ).toEqual([
      'werft_worker_startups_total{start_kind="restore"} 2',
      'werft_worker_startups_total{start_kind="clone"} 1',
    ]);
    expect(out.some((line) => line.includes('start_kind="reuse"'))).toBe(false);
  });

  test("no startup reported yet (an older gateway or worker): the families are there with no sample, not a zero", () => {
    const all = renderMetrics(snapshot()).split("\n");
    expect(all).toContain("# TYPE werft_worker_startups_total counter");
    expect(all).toContain(
      "# TYPE werft_worker_startup_duration_seconds histogram",
    );
    expect(lines([])).toEqual([]);
  });
});
