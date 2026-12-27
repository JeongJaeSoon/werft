// The platform metrics in the Prometheus text exposition format (0.0.4).
// Every name, label and help line lives here; apps/docs/content/docs/run-server/self-hosting/reference/metrics.mdx is
// their reference for operators.
import { ENDED_ADMISSION_STATES } from "@werft-ai/contracts";
import {
  type PlatformMetricsSnapshot,
  SEAT_HANDOVER_BUCKETS,
  WORKER_STARTUP_BUCKETS,
  WORKER_STARTUP_PHASES,
} from "@werft-ai/db";
import {
  type ProviderCallGrade,
  publicStatus,
  SCHEDULER_PASS_DURATION_BUCKETS,
  SCHEDULER_PASS_PHASES,
} from "@werft-ai/platform";
import type { FamilyName } from "./otel-names.ts";

/** The one place the metric prefix is set. */
export const METRIC_PREFIX = "werft";

/**
 * The shares of the storage limit an operator is warned at, as fractions so
 * the comparison is exact in integers.
 */
export const STORAGE_WARNING_THRESHOLDS = [
  { label: "0.8", numerator: 4n, denominator: 5n },
  { label: "1", numerator: 1n, denominator: 1n },
] as const;

/** Upper bounds of the turn-duration histogram; the turn time defaults to 3600 s. */
export const TURN_DURATION_BUCKETS = [
  1, 5, 15, 30, 60, 120, 300, 600, 1800, 3600,
] as const;

// Label values read from data (tool and model names) are cut to the first
// ones ever seen, so the series a collector holds stay bounded.
export const TOOL_LABEL_LIMIT = 100;
const MODEL_LABEL_LIMIT = 50;
export const OTHER = "other";

const PROVIDER_CALL_GRADES: readonly ProviderCallGrade[] = ["first", "second"];

export type SessionState =
  | "ended"
  | "paused"
  | "recovery_required"
  | "awaiting_approval"
  | "awaiting_answer"
  | "running"
  | "queued"
  | "idle"
  | "failed";

const ENDED_ADMISSIONS = new Set<string>(ENDED_ADMISSION_STATES);
const PAUSED_ADMISSIONS = new Set(["pausing", "paused"]);

/** The session's public status and the state the `sessions` gauge files it under. */
export function sessionState(
  row: PlatformMetricsSnapshot["sessions"][number],
): {
  state: SessionState;
  status: string;
} {
  const status = publicStatus(
    row.status,
    row.awaitingApproval || row.awaitingAnswer,
  );
  // Before the status test: a kill that cut a running turn leaves the session
  // `stopped` and still waiting on a recovery decision.
  if (row.admission === "recovery_required") {
    return { state: "recovery_required", status };
  }
  if (ENDED_ADMISSIONS.has(row.admission) || row.status === "stopped") {
    return { state: "ended", status };
  }
  if (PAUSED_ADMISSIONS.has(row.admission)) return { state: "paused", status };
  if (status === "needs_input") {
    return {
      state: row.awaitingApproval ? "awaiting_approval" : "awaiting_answer",
      status,
    };
  }
  return { state: status as SessionState, status };
}

/** `mcp__<server>__<tool>` names one server's tool; a server is one label value. */
export function toolLabel(name: string): string {
  if (!name.startsWith("mcp__")) return name;
  const rest = name.slice("mcp__".length);
  const end = rest.indexOf("__");
  return `mcp__${end < 0 ? rest : rest.slice(0, end)}`;
}

/**
 * Keeps the `limit` values seen first (ties by value) and maps the rest to
 * `other`. Rows are never deleted, so a value once kept stays kept and no
 * series moves into `other` later.
 */
export function firstSeen(
  seen: readonly { value: string; firstAt: Date }[],
  limit: number,
): (value: string) => string {
  const earliest = new Map<string, number>();
  for (const { value, firstAt } of seen) {
    const at = firstAt.getTime();
    earliest.set(value, Math.min(earliest.get(value) ?? at, at));
  }
  const kept = new Set(
    [...earliest]
      .sort(([a, at], [b, bt]) => at - bt || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, limit)
      .map(([value]) => value),
  );
  return (value) => (kept.has(value) ? value : OTHER);
}

type Labels = Record<string, string>;
type Sample = { suffix?: string; labels: Labels; value: number | string };
export type Family = {
  /** Its name over OTLP stands beside this one in otel-names.ts. */
  name: FamilyName;
  type: "gauge" | "counter" | "histogram";
  help: string;
  samples: Sample[];
};

/** Sums samples whose labels became equal (folded names), keeping first order. */
class Tally {
  private readonly rows = new Map<string, { labels: Labels; value: bigint }>();
  add(labels: Labels, value: bigint) {
    const key = JSON.stringify(labels);
    const row = this.rows.get(key);
    if (row) row.value += value;
    else this.rows.set(key, { labels, value });
  }
  samples(scale = 0): Sample[] {
    return [...this.rows.values()].map(({ labels, value }) => ({
      labels,
      value: scale === 0 ? value.toString() : decimal(value, scale),
    }));
  }
}

/** Keeps the largest value of samples whose labels became equal, in first order. */
class Longest {
  private readonly rows = new Map<string, Sample>();
  add(labels: Labels, value: number) {
    const key = JSON.stringify(labels);
    const row = this.rows.get(key);
    if (row === undefined || Number(row.value) < value) {
      this.rows.set(key, { labels, value });
    }
  }
  samples(): Sample[] {
    return [...this.rows.values()];
  }
}

// cost_usd is numeric(14, 6): summed as integer micro-dollars, so folding
// several models into `other` adds no float error.
function micros(text: string): bigint {
  const [whole = "0", fraction = ""] = text.split(".");
  return (
    BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0").slice(0, 6))
  );
}

function decimal(value: bigint, scale: number): string {
  const unit = 10n ** BigInt(scale);
  return `${value / unit}.${(value % unit).toString().padStart(scale, "0")}`;
}

export function metricFamilies(snapshot: PlatformMetricsSnapshot): Family[] {
  const { limitBytes } = snapshot.inputStorage;
  const tool = firstSeen(
    snapshot.toolCalls.map((row) => ({
      value: toolLabel(row.name),
      firstAt: row.firstAt,
    })),
    TOOL_LABEL_LIMIT,
  );
  const model = firstSeen(
    snapshot.providerUsage.map((row) => ({
      value: row.model,
      firstAt: row.firstAt,
    })),
    MODEL_LABEL_LIMIT,
  );

  const sessions = new Tally();
  for (const row of snapshot.sessions) {
    const { state, status } = sessionState(row);
    sessions.add(
      { state, status, admission: row.admission },
      BigInt(row.count),
    );
  }

  const images = new Tally();
  for (const row of snapshot.sessionWorkerImages) {
    const { state } = sessionState({
      ...row,
      awaitingApproval: false,
      awaitingAnswer: false,
    });
    if (state !== "ended") images.add({ image: row.image }, BigInt(row.count));
  }

  const calls = new Tally();
  const results = new Tally();
  for (const row of snapshot.toolCalls) {
    const name = tool(toolLabel(row.name));
    calls.add({ tool: name }, BigInt(row.count));
    results.add({ tool: name, outcome: row.outcome }, BigInt(row.count));
  }

  const tokens = new Tally();
  const cost = new Tally();
  for (const row of snapshot.providerUsage) {
    const labels = { model: model(row.model), priced_by: row.pricedBy };
    for (const [kind, count] of [
      ["input", row.inputTokens],
      ["output", row.outputTokens],
      ["cache_read", row.cacheReadInputTokens],
      ["cache_creation", row.cacheCreationInputTokens],
    ] as const) {
      tokens.add({ ...labels, kind }, BigInt(count));
    }
    cost.add(labels, micros(row.costUsd));
  }

  const throttledModel = firstSeen(
    snapshot.providerThrottles.map((row) => ({
      value: row.model,
      firstAt: row.firstAt,
    })),
    MODEL_LABEL_LIMIT,
  );
  const throttled = new Tally();
  const throttles = new Tally();
  for (const row of snapshot.providerThrottles) {
    const labels = {
      connection: row.connectionId,
      model: throttledModel(row.model),
    };
    throttled.add(labels, row.throttled ? 1n : 0n);
    throttles.add(labels, BigInt(row.count));
  }

  // Each grade of every line a provider stood up has a series, 0 while
  // empty; an agent has one only while it has a call in a line.
  const lineWaiting = new Tally();
  const lineOldest = new Longest();
  for (const row of snapshot.providerThrottles) {
    for (const grade of PROVIDER_CALL_GRADES) {
      const labels = {
        connection: row.connectionId,
        model: throttledModel(row.model),
        grade,
      };
      lineWaiting.add(labels, 0n);
      lineOldest.add(labels, 0);
    }
  }
  const agentWaiting = new Tally();
  const agentOldest = new Longest();
  for (const row of snapshot.providerLineWaits) {
    const labels = {
      connection: row.connectionId,
      model: throttledModel(row.model),
      grade: row.grade,
    };
    lineWaiting.add(labels, BigInt(row.waiting));
    lineOldest.add(labels, row.oldestWaitSeconds);
    agentWaiting.add({ ...labels, agent: row.agent }, BigInt(row.waiting));
    agentOldest.add({ ...labels, agent: row.agent }, row.oldestWaitSeconds);
  }
  const agentSent = new Tally();
  for (const row of snapshot.providerLineOuts) {
    agentSent.add(
      {
        connection: row.connectionId,
        model: throttledModel(row.model),
        agent: row.agent,
      },
      BigInt(row.sent),
    );
  }

  const durations: Sample[] = [];
  for (const row of snapshot.settledTurns) {
    TURN_DURATION_BUCKETS.forEach((bound, i) => {
      durations.push({
        suffix: "_bucket",
        labels: { status: row.status, le: String(bound) },
        value: row.le[i] ?? 0,
      });
    });
    durations.push(
      {
        suffix: "_bucket",
        labels: { status: row.status, le: "+Inf" },
        value: row.timed,
      },
      { suffix: "_sum", labels: { status: row.status }, value: row.seconds },
      { suffix: "_count", labels: { status: row.status }, value: row.timed },
    );
  }

  // No row (no pass yet, or a scheduler older than the totals): every
  // scheduler family is left without samples rather than read as zero.
  const passes = snapshot.schedulerPasses;
  const passTotal = (
    value: (totals: NonNullable<typeof passes>) => number,
  ): Sample[] =>
    passes === null ? [] : [{ labels: {}, value: value(passes) }];
  const passDurations: Sample[] = [];
  if (passes !== null) {
    const count = passes.completed + passes.more + passes.failed;
    SCHEDULER_PASS_DURATION_BUCKETS.forEach((bound, i) => {
      passDurations.push({
        suffix: "_bucket",
        labels: { le: String(bound) },
        value: passes.durationLe[i] ?? 0,
      });
    });
    passDurations.push(
      { suffix: "_bucket", labels: { le: "+Inf" }, value: count },
      { suffix: "_sum", labels: {}, value: passes.durationSeconds },
      { suffix: "_count", labels: {}, value: count },
    );
  }

  // A start kind no worker reported has no series, as under an older gateway.
  const startupDurations: Sample[] = [];
  for (const row of snapshot.workerStartups) {
    for (const phase of WORKER_STARTUP_PHASES) {
      const totals = row.phases[phase];
      const labels = { phase, start_kind: row.startKind };
      WORKER_STARTUP_BUCKETS.forEach((bound, i) => {
        startupDurations.push({
          suffix: "_bucket",
          labels: { ...labels, le: String(bound) },
          value: totals.le[i] ?? 0,
        });
      });
      startupDurations.push(
        {
          suffix: "_bucket",
          labels: { ...labels, le: "+Inf" },
          value: totals.count,
        },
        { suffix: "_sum", labels, value: totals.seconds },
        { suffix: "_count", labels, value: totals.count },
      );
    }
  }

  return [
    {
      name: "sessions",
      type: "gauge",
      help: "Sessions by state, with the public status and the admission state it is read from.",
      samples: sessions.samples(),
    },
    {
      name: "sessions_open",
      type: "gauge",
      help: "Sessions not stopping, stopped, closing or closed, by the agent's slug and what each holds, under the first that fits: seat (a launch holds a worker slot), paused (pausing or paused), checkpoint (set aside by a task's time rules, its volume reclaimable once a restore point covers it), volume (its workspace volume and no worker). Only agents with an open session. agent _none is a session no agent runs, _unknown one whose agent is not read back.",
      samples: snapshot.openSessions.map((row) => ({
        labels: { agent: row.agent, holding: row.holding },
        value: row.count,
      })),
    },
    {
      name: "sessions_by_worker_image",
      type: "gauge",
      help: "Sessions the `sessions` gauge does not count as ended, by the worker image their newest launch was pinned to. Sessions never launched are not counted.",
      samples: images.samples(),
    },
    {
      name: "turns_total",
      type: "counter",
      help: "Turns that ended completed, failed, interrupted or cancelled.",
      samples: snapshot.settledTurns.map((row) => ({
        labels: { status: row.status },
        value: row.count,
      })),
    },
    {
      name: "turns_failed_total",
      type: "counter",
      help: "Turns that ended failed, by their error code; they add up to turns_total's failed. code none is a turn without one: a failure no code names, or one from before turns had them.",
      samples: snapshot.failedTurns.map((row) => ({
        labels: { code: row.code },
        value: row.count,
      })),
    },
    {
      name: "turn_duration_seconds",
      type: "histogram",
      help: "Wall-clock time from start to end of the turns in turns_total that started.",
      samples: durations,
    },
    {
      name: "turns_outcome_unknown",
      type: "gauge",
      help: "Turns whose execution went away before they ended, waiting on an operator's recovery decision.",
      samples: [{ labels: {}, value: snapshot.outcomeUnknownTurns }],
    },
    {
      name: "sessions_waiting_for_capacity",
      type: "gauge",
      help: "Sessions whose worker waits for room no node has (a Kubernetes worker Pod marked Unschedulable).",
      samples: [{ labels: {}, value: snapshot.waitingForCapacity }],
    },
    {
      name: "warm_seats",
      type: "gauge",
      help: "Workers started ahead that no session was given yet, by state: starting (its Pod is coming up, or waits for a node with room), ready (its worker asks for a session), failed (it did not start or died; another is started ten minutes later).",
      samples: Object.entries(snapshot.warmSeats).map(([state, value]) => ({
        labels: { state },
        value,
      })),
    },
    {
      name: "sessions_unsaved",
      type: "gauge",
      help: "Sessions that hold a worker slot and whose last checkpoint attempt failed, by reason. background_writer ends with the background work; any other that stays above 0 is work that is lost if its worker goes.",
      samples: snapshot.unsavedSessions.map((row) => ({
        labels: { reason: row.reason },
        value: row.count,
      })),
    },
    {
      name: "held_replies_unanswered",
      type: "gauge",
      help: "Slack replies held for their work's judgment that M1 spoke to and nothing answers ten minutes on, by post: no unasked turn, no session turn.",
      samples: [{ labels: {}, value: snapshot.heldRepliesUnanswered }],
    },
    {
      name: "unasked_answers_resumed",
      type: "gauge",
      help: "Slack posts the agent chose to answer unasked whose answer did not start or was not confirmed, by what became of it.",
      samples: Object.entries(snapshot.answersResumed).map(
        ([result, value]) => ({ labels: { result }, value }),
      ),
    },
    {
      name: "slack_uninstall_purges_overdue",
      type: "gauge",
      help: "Removed Slack installs whose delete of what they brought from Slack is past its 14th business day and not finished.",
      samples: [{ labels: {}, value: snapshot.slackUninstallPurgesOverdue }],
    },
    {
      name: "slack_outbox_row_errors",
      type: "gauge",
      help: "Posts to Slack still on record that were given up because working on them failed inside Werft on every try for an hour. Slack refusing one is not counted.",
      samples: [{ labels: {}, value: snapshot.slackOutbox.rowErrors }],
    },
    {
      name: "slack_outbox_oldest_wait_seconds",
      type: "gauge",
      help: "How long the longest-waiting post to Slack that may go has waited; 0 when none waits.",
      samples: [{ labels: {}, value: snapshot.slackOutbox.oldestWaitSeconds }],
    },
    {
      name: "tool_calls_total",
      type: "counter",
      help: "Tool calls the engine made.",
      samples: calls.samples(),
    },
    {
      name: "tool_calls",
      type: "gauge",
      help: "Tool calls by their current outcome: ok, failed, denied (a person denied the permission request) or unknown (no result yet).",
      samples: results.samples(),
    },
    {
      name: "provider_tokens_total",
      type: "counter",
      help: "Provider tokens metered on calls, by model, pricing and kind.",
      samples: tokens.samples(),
    },
    {
      name: "provider_cost_usd_total",
      type: "counter",
      help: "Estimated provider cost in USD of metered calls, as the platform price table charged it (not Kubernetes infrastructure cost).",
      samples: cost.samples(6),
    },
    {
      name: "provider_throttled",
      type: "gauge",
      help: "1 while the provider's last 429 with a retry-after on the connection and model has not run out, else 0; under model other, how many folded models it holds for.",
      samples: throttled.samples(),
    },
    {
      name: "provider_throttles_total",
      type: "counter",
      help: "429 answers with a retry-after in seconds the provider gave a call, by connection and the model the call named.",
      samples: throttles.samples(),
    },
    {
      name: "provider_line_waiting",
      type: "gauge",
      help: "Model calls standing in a provider's line on the connection and model and still asking, by grade: first (a person waits on it), second (anything else). 0 when none waits.",
      samples: lineWaiting.samples(),
    },
    {
      name: "provider_line_oldest_wait_seconds",
      type: "gauge",
      help: "How long the longest-waiting call of provider_line_waiting has waited since its first ask, by grade; 0 when none waits.",
      samples: lineOldest.samples(),
    },
    {
      name: "provider_line_agent_waiting",
      type: "gauge",
      help: "provider_line_waiting by the agent's slug; only agents with a call in a line. agent _none is a session with no agent, _unknown a call whose agent is not read back (a judgment or summary call).",
      samples: agentWaiting.samples(),
    },
    {
      name: "provider_line_agent_oldest_wait_seconds",
      type: "gauge",
      help: "provider_line_oldest_wait_seconds by the agent's slug; only agents with a call in a line.",
      samples: agentOldest.samples(),
    },
    {
      name: "provider_line_agent_sent_last_minute",
      type: "gauge",
      help: "Second-grade model calls a standing line let out for the agent's own work in the last minute, by the agent's slug; only agents it let one out for. A call the provider turned away and the line let out again counts again. agent _unknown is an agent no longer read back.",
      samples: agentSent.samples(),
    },
    {
      name: "launch_queue_sessions",
      type: "gauge",
      help: "Sessions waiting for the scheduler to launch a worker.",
      samples:
        snapshot.launchQueue === null
          ? []
          : [{ labels: {}, value: snapshot.launchQueue.sessions }],
    },
    {
      name: "launch_queue_oldest_wait_seconds",
      type: "gauge",
      help: "How long the longest-waiting session in the launch queue has waited, 0 when it is empty.",
      samples:
        snapshot.launchQueue === null
          ? []
          : [{ labels: {}, value: snapshot.launchQueue.oldestWaitSeconds }],
    },
    {
      name: "package_advisory_list_age_seconds",
      type: "gauge",
      help: "How long ago the list of known malicious packages in use was made. A newer one is looked for every six hours. No sample while there is none.",
      samples:
        snapshot.packageAdvisoryListAt === null
          ? []
          : [
              {
                labels: {},
                value: Math.max(
                  0,
                  (Date.now() - snapshot.packageAdvisoryListAt.getTime()) /
                    1000,
                ),
              },
            ],
    },
    {
      name: "seat_handover_requested_total",
      type: "counter",
      help: "Idle workers told to stop the background work their session left running so a waiting turn, a person's or a routine's, gets their slot, each launch once. Less seat_handover_duration_seconds_count: the workers that kept their slot (a capture that failed, or one that stops for no one) and the few still stopping. One that kept it says so in its own log: worker.handover.kept, metric seat_handover_kept_total.",
      samples: [{ labels: {}, value: snapshot.seatHandovers.told }],
    },
    {
      name: "seat_handover_duration_seconds",
      type: "histogram",
      help: "From the scheduler's ask to the slot coming back, for the workers of seat_handover_requested_total that gave their slot up.",
      samples: [
        ...SEAT_HANDOVER_BUCKETS.map((bound, i) => ({
          suffix: "_bucket",
          labels: { le: String(bound) },
          value: snapshot.seatHandovers.le[i] ?? 0,
        })),
        {
          suffix: "_bucket",
          labels: { le: "+Inf" },
          value: snapshot.seatHandovers.handed,
        },
        { suffix: "_sum", labels: {}, value: snapshot.seatHandovers.seconds },
        { suffix: "_count", labels: {}, value: snapshot.seatHandovers.handed },
      ],
    },
    {
      name: "seat_handover_late_total",
      type: "counter",
      help: "Of the workers of seat_handover_duration_seconds, those whose slot came back more than 120 seconds after they were told: the scheduler had stopped counting on that slot and asked the next worker for the same turn.",
      samples: [{ labels: {}, value: snapshot.seatHandovers.late }],
    },
    {
      name: "scheduler_pass_duration_seconds",
      type: "histogram",
      help: "Wall-clock time of each scheduler pass that ran under the pass lock, from taking the lock to its summary line.",
      samples: passDurations,
    },
    {
      name: "scheduler_passes_total",
      type: "counter",
      help: "Scheduler passes that ran under the pass lock: completed, more (it stopped launching at its time with sessions still in line), or failed (a step failed, the pass exited non-zero; it outranks more).",
      samples:
        passes === null
          ? []
          : [
              { labels: { outcome: "completed" }, value: passes.completed },
              { labels: { outcome: "more" }, value: passes.more },
              { labels: { outcome: "failed" }, value: passes.failed },
            ],
    },
    {
      name: "scheduler_pass_launches_total",
      type: "counter",
      help: "Workers the scheduler passes launched.",
      samples: passTotal((totals) => totals.launches),
    },
    {
      name: "scheduler_pass_reconciled_total",
      type: "counter",
      help: "Executions the scheduler passes went through against the provider, summed over the passes.",
      samples: passTotal((totals) => totals.reconciled),
    },
    {
      name: "scheduler_pass_idle_stops_total",
      type: "counter",
      help: "Idle workers the scheduler passes asked to stop so a waiting session gets their room.",
      samples: passTotal((totals) => totals.idleStops),
    },
    {
      name: "scheduler_pass_workspaces_scanned_total",
      type: "counter",
      help: "Workspace volumes the scheduler passes listed for reclaim, every one listed, summed over the passes.",
      samples: passTotal((totals) => totals.workspacesScanned),
    },
    {
      name: "scheduler_pass_phase_seconds_total",
      type: "counter",
      help: "Time the scheduler passes spent in each phase: reconcile (rows against the provider, orphans, networks), make_room (idle stops, parks, seat handovers, yields), fill (launches), workspaces (volume reclaim).",
      samples:
        passes === null
          ? []
          : SCHEDULER_PASS_PHASES.map((phase) => ({
              labels: { phase },
              value: passes.phaseSeconds[phase],
            })),
    },
    {
      name: "scheduler_last_pass_end_timestamp_seconds",
      type: "gauge",
      help: "When the last scheduler pass that ran under the pass lock ended, in Unix seconds on the database's clock.",
      samples: passTotal((totals) => totals.lastPassEndAt.getTime() / 1_000),
    },
    {
      name: "worker_startups_total",
      type: "counter",
      help: "Worker startups that reached the engine's first answer, by how the worker found its workspace: restore (from a checkpoint), clone, reuse (the volume's own checkout), recreate (its own unsound checkout started over), init (an empty local git), keep (its own local git).",
      samples: snapshot.workerStartups.map((row) => ({
        labels: { start_kind: row.startKind },
        value: row.startups,
      })),
    },
    {
      name: "worker_startup_duration_seconds",
      type: "histogram",
      help: "Time of each phase of the startups in worker_startups_total: launch (slot reserved to the worker's claim, on the database clock; left out when the launch row no longer says it), workspace (preparing the workspace to its restore and pinned repositories in place), engine (from there to the engine's first answer).",
      samples: startupDurations,
    },
    {
      name: "conversation_turns_waiting",
      type: "gauge",
      help: "Conversation turns queued for the conversation runtime and not yet taken, by priority class: called (a person called the agent), engaged (a reply in a thread it took part in), overheard (channel posts nobody addressed to it), scheduled (a routine's run, which the server runs itself and nobody waits on).",
      samples: snapshot.conversationTurns.map((row) => ({
        labels: { class: row.class },
        value: row.waiting,
      })),
    },
    {
      name: "conversation_turns_oldest_wait_seconds",
      type: "gauge",
      help: "How long the longest-waiting turn of conversation_turns_waiting has waited since its try was queued, by priority class; 0 when none waits.",
      samples: snapshot.conversationTurns.map((row) => ({
        labels: { class: row.class },
        value: row.oldestWaitSeconds,
      })),
    },
    {
      name: "conversation_turns_running",
      type: "gauge",
      help: "Conversation turns the conversation runtime is running now, by priority class.",
      samples: snapshot.conversationTurns.map((row) => ({
        labels: { class: row.class },
        value: row.running,
      })),
    },
    {
      name: "conversation_overheard_unlistened_dropped_total",
      type: "counter",
      help: "Overheard channel posts removed from the judgment buffer before any judgment read them, because the agent stopped listening to the channel.",
      samples: [{ labels: {}, value: snapshot.overheardUnlistenedDropped }],
    },
    {
      name: "conversation_malformed_answers_total",
      type: "counter",
      help: "Judgment and channel summary calls whose answer was not in the shape asked for, those asked again included.",
      samples: [{ labels: {}, value: snapshot.malformedAnswers }],
    },
    {
      name: "conversation_repository_reads_total",
      type: "counter",
      help: "Repository reads by agents' own conversation turns, by tool and outcome: read, or the reason it was refused (such as private_repository, repository_not_allowed or unavailable).",
      samples: snapshot.repositoryReads.map((row) => ({
        labels: { tool: row.tool, outcome: row.outcome },
        value: row.count,
      })),
    },
    {
      name: "egress_denials_last_10m",
      type: "gauge",
      help: "Destinations the egress proxy refused a session's engine that were first recorded in the last ten minutes, all sessions together: one per turn, host, port, method and reason, however often it was refused again.",
      samples: [{ labels: {}, value: snapshot.recentEgressDenials.total }],
    },
    {
      name: "egress_denials_top_session_last_10m",
      type: "gauge",
      help: "The most egress_denials_last_10m one session recorded; which session it is is read off egress_denials.",
      samples: [{ labels: {}, value: snapshot.recentEgressDenials.topSession }],
    },
    {
      name: "tool_denials_last_10m",
      type: "gauge",
      help: "Tool calls refused in the last ten minutes, by the audit record's basis: not_permitted (the agent's tool policy), hook_deny (the platform's own checks, and calls auto mode blocked without asking a person), approval_denied, approval_expired or approval_cancelled.",
      samples: snapshot.recentToolDenials.map((row) => ({
        labels: { basis: row.basis },
        value: row.count,
      })),
    },
    {
      name: "input_queue_oldest_age_seconds",
      type: "gauge",
      help: "Age of the oldest visible input no worker has claimed, 0 when there is none.",
      samples: [{ labels: {}, value: snapshot.inputQueueOldestAgeSeconds }],
    },
    {
      name: "input_storage_used_bytes",
      type: "gauge",
      help: "Bytes of input messages the storage limit counts, as the installation's counter holds them.",
      samples: [{ labels: {}, value: snapshot.inputStorage.usedBytes }],
    },
    {
      name: "input_storage_limit_bytes",
      type: "gauge",
      help: "The storage limit (STORAGE_LIMIT_BYTES) input messages are held to; absent while the installation config cannot be read.",
      samples: limitBytes === null ? [] : [{ labels: {}, value: limitBytes }],
    },
    {
      name: "input_storage_limit_reached",
      type: "gauge",
      help: '1 when input_storage_used_bytes is at or past the threshold share of the storage limit, else 0; absent while the limit cannot be read. While threshold="1" is 1, input held to the limit is refused.',
      samples:
        limitBytes === null
          ? []
          : STORAGE_WARNING_THRESHOLDS.map(
              ({ label, numerator, denominator }) => ({
                labels: { threshold: label },
                value:
                  BigInt(snapshot.inputStorage.usedBytes) * denominator >=
                  BigInt(limitBytes) * numerator
                    ? 1
                    : 0,
              }),
            ),
    },
  ];
}

function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
}

export function renderMetrics(snapshot: PlatformMetricsSnapshot): string {
  return renderFamilies(metricFamilies(snapshot));
}

export function renderFamilies(families: readonly Family[]): string {
  const lines: string[] = [];
  for (const family of families) {
    const name = `${METRIC_PREFIX}_${family.name}`;
    lines.push(
      `# HELP ${name} ${family.help}`,
      `# TYPE ${name} ${family.type}`,
    );
    for (const sample of family.samples) {
      const labels = Object.entries(sample.labels)
        .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
        .join(",");
      lines.push(
        `${name}${sample.suffix ?? ""}${labels ? `{${labels}}` : ""} ${sample.value}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
