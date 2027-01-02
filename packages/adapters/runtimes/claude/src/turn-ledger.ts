import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import { CLAUDE_AGENT_SDK_VERSION } from "@werft-ai/runtime-claude-codec";
import type {
  AdmissionHold,
  CarriedAnswers,
  CheckpointLeaseGrant,
  CheckpointPoint,
  CheckpointPreparation,
  ParkReadiness,
} from "@werft-ai/runtime-core";
import { BackgroundCommands } from "./background-commands.ts";
import type { NativeSdkMessage } from "./driver.ts";
import { Subagents } from "./subagents.ts";

/**
 * Bookkeeping ClaudeSdkRun shares with the fake adapter: which SDK session a
 * checkpoint would resume, which sent input uuids no `result` has consumed yet,
 * and whether frames are mid-turn. A checkpoint taken while anything is
 * outstanding would point at a transcript the SDK has not flushed.
 *
 * The SDK may fold several queued sends into one turn. A result names the
 * batch's last input in `user_message_uuid` and up to 64 members in
 * `user_message_uuids`, so the ledger keeps send order and settles every
 * pending input queued up to and including that last uuid, plus any listed
 * one. A result that attributes no uuid (delivery failures, zeroed or
 * session-scoped errors) settles nothing: the ledger fails closed rather than
 * guess which input the transcript now holds. Informational frames after a
 * result do not reopen the turn unless input is still pending.
 *
 * A `system/mirror_error` frame latches for the run. The SDK emits it once it
 * has given up on a transcript batch, and then keeps going — the turn can still
 * come back successful. The mirrored transcript is missing entries nobody can
 * name, so nothing this run captures is safely resumable, and it refuses to
 * prepare a checkpoint until a fresh run re-mirrors from the local file.
 *
 * A turn boundary is not quiescence. A tool the engine let
 * through the PreToolUse gate is in flight until a hook or its tool_result
 * settles it, a permission callback is a tool about to run, and a background
 * task (a backgrounded Bash, a subagent) keeps writing after the turn's result.
 * The ledger refuses a checkpoint while any of them is outstanding, and a
 * checkpoint lease, once taken, refuses every new tool and input until it is
 * released.
 *
 * What this proves is the engine's own view: tools it runs and tasks it
 * tracks. A process a command detached from the engine, a server a project
 * hook started, or a sibling hook command that runs beside a refused tool is
 * invisible here and can still write.
 */
export class TurnLedger {
  private backgroundTasks: LiveTask[] = [];
  private readonly commands = new BackgroundCommands();
  private consumed = false;
  private lease: object | undefined;
  private mirrorError: string | undefined;
  private readonly pending = new Set<string>();
  /** Tools whose permission callback is open, one entry per callback. */
  private readonly asking: string[] = [];
  /** The subagent that made each of those the main thread did not. */
  private readonly askingInSubagent = new Map<string, string>();
  readonly subagents = new Subagents();
  /** Every uuid that reached the engine on this run, settled or not. */
  private readonly sent = new Set<string>();
  private sessionId: string | undefined;
  private streaming = false;
  /**
   * The engine is answering with no input pending: a background task ended
   * and it says so on its own. Open from the first frame of that answer (the
   * task's notification, or the init an answer with none begins with) until
   * the answer's result, like a turn: a
   * checkpoint taken in between holds the notification without the answer,
   * and the engine restored from it answers again.
   */
  private unprompted = false;
  /** The last result ended such an answer, whatever input came in meanwhile. */
  private lastEndedUnprompted = false;
  /** A background task failed since the last result, and before this answer. */
  private taskFailed = false;
  /** One failed under the running answer, which may leave it to the next. */
  private taskFailedMeanwhile = false;
  /** A task ended under the running answer: the engine may answer to it yet. */
  private taskEndedMeanwhile = false;
  /** The engine took up an input on this run. */
  private tookInput = false;
  /** What the last result left behind it, when it ended such an answer. */
  private lastBackground: LeftInBackground | undefined;
  /**
   * The lease such an answer began under. Its capture may hold the task's
   * notification without the answer however soon the answer ends, so it
   * stays refused until that lease is given back.
   */
  private cutInto: object | undefined;
  private readonly toolsInFlight = new Set<string>();
  /**
   * Calls that ended on this run, whose tool_result an approval-wait
   * checkpoint has to find mirrored; dropped once it has been.
   */
  private readonly settledTools = new Set<string>();
  /** Calls PreToolUse let through: these ran. */
  private readonly admitted = new Set<string>();
  /** Calls the host's admission guard holds now. */
  private readonly atGuard = new Set<string>();
  /** Calls the guard, a person or auto mode refused. */
  private readonly refused = new Set<string>();
  /**
   * Calls whose result came in the open turn. The turn's end forgets these in
   * the three sets above and no other: a background subagent's call outlives
   * the turn it began in.
   */
  private readonly answered = new Set<string>();
  /**
   * The open turn was interrupted, or the engine wrote a result for a call of
   * its main thread the guard still held: it runs no call it had not admitted
   * by then.
   */
  private stopped = false;
  #admissionGuard: ((toolUseId: string) => Promise<void>) | undefined;
  #startConfirmed: Promise<boolean> = Promise.resolve(true);
  readonly #resultListeners: (() => void)[] = [];
  readonly #unpromptedListeners: (() => void)[] = [];
  /** Takes the answers an input brings for its own turn, as it is sent. */
  carryAnswers: ((answers: CarriedAnswers) => void) | undefined;

  constructor(resume?: string) {
    this.sessionId = resume;
  }

  queued(uuid: string): void {
    if (this.lease !== undefined) {
      throw new Error(`A checkpoint is being captured; input ${uuid} waits`);
    }
    if (this.pending.has(uuid)) {
      throw new Error(`Input uuid is already queued: ${uuid}`);
    }
    this.pending.add(uuid);
    this.sent.add(uuid);
  }

  /** Sent on this run: the engine would deduplicate it rather than run it. */
  wasSent(uuid: string): boolean {
    return this.sent.has(uuid);
  }

  /** Inputs no result has settled yet, in send order. */
  pendingUuids(): string[] {
    return [...this.pending];
  }

  /** Undo queued() when the input never reached the engine. */
  release(uuid: string): void {
    this.pending.delete(uuid);
    this.sent.delete(uuid);
  }

  /**
   * The empty result an engine gives ahead of its first input when it resumes
   * a session whose background subagents ended with the engine before: it
   * notes that they did, asks the model nothing, and answers no input. Such a
   * result is not observed.
   */
  answersNothing(message: NativeSdkMessage): boolean {
    return (
      message.type === "result" &&
      message.is_error !== true &&
      message.num_turns === 0 &&
      consumedUuids(message).length === 0 &&
      this.pending.size > 0 &&
      !this.tookInput
    );
  }

  observe(message: NativeSdkMessage): void {
    if (typeof message.session_id === "string") {
      this.sessionId = message.session_id;
    }
    if (message.type === "command_lifecycle" && message.state === "started") {
      this.tookInput = true;
    }
    this.commands.observe(message);
    this.subagents.observe(message);
    if (message.type === "system" && message.subtype === "mirror_error") {
      this.mirrorError ??= mirrorErrorDetail(message);
    }
    if (
      message.type === "system" &&
      message.subtype === "background_tasks_changed"
    ) {
      this.backgroundTasks = liveTasks(message);
    }
    const tellsModel = isPutToModel(message);
    if (tellsModel && this.unprompted) this.taskEndedMeanwhile = true;
    if (tellsModel && message.status === "failed") {
      this.taskFailed = true;
      this.taskFailedMeanwhile = this.unprompted || this.pending.size > 0;
    }
    if (message.type === "user") {
      const ids = toolResultIds(message);
      if (
        message.parent_tool_use_id == null &&
        ids.some((id) => this.atGuard.has(id))
      ) {
        this.stopped = true;
      }
      for (const id of ids) {
        this.answered.add(id);
        this.toolsInFlight.delete(id);
        this.settledTools.add(id);
      }
    }
    if (message.type !== "result") {
      this.streaming = this.pending.size > 0;
      if (
        this.pending.size === 0 &&
        (((message.type === "assistant" ||
          // What a wakeup or a watched line event begins with: before any
          // word of the answer, the transcript already holds its prompt.
          (message.type === "system" && message.subtype === "init")) &&
          message.parent_tool_use_id == null) ||
          tellsModel)
      ) {
        const began = !this.unprompted;
        this.unprompted = true;
        this.cutInto ??= this.lease;
        if (began) for (const listener of this.#unpromptedListeners) listener();
      }
      return;
    }
    this.streaming = false;
    this.lastEndedUnprompted = this.unprompted;
    this.unprompted = false;
    this.lastBackground = this.lastEndedUnprompted
      ? {
          running: this.backgroundTasks.length > 0,
          failed: this.taskFailed || message.is_error === true,
          ended_meanwhile: this.taskEndedMeanwhile,
        }
      : undefined;
    this.taskEndedMeanwhile = false;
    this.taskFailed = this.taskFailedMeanwhile;
    this.taskFailedMeanwhile = false;
    for (const id of this.answered) {
      this.admitted.delete(id);
      this.atGuard.delete(id);
      this.refused.delete(id);
    }
    this.answered.clear();
    this.stopped = false;
    this.subagents.turnEnded({ unprompted: this.lastEndedUnprompted });
    for (const listener of this.#resultListeners) listener();
    const last = message.user_message_uuid;
    if (typeof last === "string" && this.pending.has(last)) {
      for (const uuid of [...this.pending]) {
        this.pending.delete(uuid);
        if (uuid === last) break;
      }
    }
    for (const uuid of consumedUuids(message)) this.pending.delete(uuid);
  }

  /**
   * The last result ended an answer the engine began with no input pending.
   * An input queued while it ran is not what that result answers, even
   * though the result names none.
   */
  endedUnprompted(): boolean {
    return this.lastEndedUnprompted;
  }

  /**
   * For the last result, when it ended such an answer: whether a background
   * task still ran by then, whether the answer may tell of one that failed or
   * failed itself, and whether one ended while it was given.
   */
  leftInBackground(): LeftInBackground | undefined {
    return this.lastBackground;
  }

  /** Such an answer is running now. */
  answeringUnprompted(): boolean {
    return this.unprompted;
  }

  /**
   * Tools and tasks stay outstanding: the end of the stream does not prove
   * the engine or anything it started has exited, so a run that lost its
   * stream mid-tool stays unfit to checkpoint.
   */
  streamEnded(): void {
    this.streaming = false;
  }

  /**
   * PreToolUse: the engine waits on this answer before it runs the tool, in
   * the main thread and in every subagent alike, so a lease taken between two
   * calls here holds against all of them.
   */
  toolStarting(toolUseId: string): ToolAdmission {
    if (this.lease !== undefined) return leasedAdmission;
    this.toolsInFlight.add(toolUseId);
    this.admitted.add(toolUseId);
    return { allowed: true };
  }

  /**
   * Awaits the host's `guard` for a call on PreToolUse's behalf, and keeps
   * which calls it did not let through. Rejects as the guard did.
   */
  async throughGuard(
    toolUseId: string,
    guard: (toolUseId: string) => Promise<void>,
  ): Promise<void> {
    this.atGuard.add(toolUseId);
    try {
      await guard(toolUseId);
    } catch (error) {
      // Still held: the refusal's result is to come.
      if (this.atGuard.has(toolUseId)) this.refused.add(toolUseId);
      throw error;
    } finally {
      this.atGuard.delete(toolUseId);
    }
  }

  /**
   * The result the engine wrote for this call stands for no run of it: the
   * host's admission guard refused the call, the permission it needed was not
   * given or is still asked for, or the turn was stopped before the engine
   * admitted it. Any other call PreToolUse let through ran, whatever its
   * result says. Asked when the call's result arrives.
   */
  notRun(toolUseId: string): boolean {
    return (
      this.atGuard.has(toolUseId) ||
      this.refused.has(toolUseId) ||
      this.asking.includes(toolUseId) ||
      (this.stopped && !this.admitted.has(toolUseId))
    );
  }

  /**
   * The engine is about to be asked to stop what it runs. With no turn open
   * that stops nothing, the next turn's calls included.
   */
  interrupting(): void {
    this.stopped = this.pending.size > 0 || this.unprompted;
  }

  /** PostToolUse, PostToolUseFailure, or a refusal (`toolRefused`). */
  toolSettled(toolUseId: string): void {
    this.toolsInFlight.delete(toolUseId);
    this.settledTools.add(toolUseId);
  }

  /** The call was not given the permission it needed: it ended without a run. */
  toolRefused(toolUseId: string): void {
    this.toolSettled(toolUseId);
    this.refused.add(toolUseId);
  }

  /** Called at every `result` the run observes: the turn it ends is over. */
  onResult(listener: () => void): void {
    this.#resultListeners.push(listener);
  }

  /**
   * Called once at the first frame of each answer the engine begins with no
   * input pending: a background task ended, a watched line came, or a
   * wakeup it set came due.
   */
  onUnpromptedStart(listener: () => void): void {
    this.#unpromptedListeners.push(listener);
  }

  /**
   * What each live background task says it is doing, in the engine's words,
   * for a notice that names it better than its process; empty for one that
   * says nothing.
   */
  backgroundTaskDescriptions(): string[] {
    return this.backgroundTasks.map((task) => task.description);
  }

  /** Each live background task, with its shell's command; null for none. */
  liveBackgroundTasks(): { id: string; command: string | null }[] {
    return this.backgroundTasks.map(({ id, shell }) => ({
      id,
      command: shell ? this.commands.of(id) : null,
    }));
  }

  /** The live background tasks that are shell commands, not subagents. */
  backgroundShellTaskIds(only?: (command: string) => boolean): string[] {
    return this.backgroundTasks.flatMap((task) => {
      if (!task.shell) return [];
      if (only === undefined) return [task.id];
      const command = this.commands.of(task.id);
      return command !== null && only(command) ? [task.id] : [];
    });
  }

  /** The live background tasks that are no shell command. */
  backgroundSubagentIds(): string[] {
    return this.backgroundTasks.flatMap((task) =>
      task.shell ? [] : [task.id],
    );
  }

  /** What PreToolUse awaits before it admits a call, while a host holds one. */
  get admissionGuard(): ((toolUseId: string) => Promise<void>) | undefined {
    return this.#admissionGuard;
  }

  /**
   * Every tool waits for the start check and runs only if it passed. Apart
   * from the admission guard, which the host replaces at will.
   */
  holdToolsUntilConfirmed(confirmed: Promise<boolean>): void {
    this.#startConfirmed = confirmed;
  }

  get startConfirmed(): Promise<boolean> {
    return this.#startConfirmed;
  }

  holdAdmission(guard: (toolUseId: string) => Promise<void>): AdmissionHold {
    this.#admissionGuard = guard;
    return {
      release: () => {
        if (this.#admissionGuard === guard) this.#admissionGuard = undefined;
      },
    };
  }

  /** The calls waiting on a person, whose tool_use a checkpoint must hold. */
  awaitingIds(): readonly string[] {
    return this.asking;
  }

  /**
   * The settled calls whose tool_result `mirrored` does not hold yet; the
   * ones it does are forgotten.
   */
  unmirroredResults(mirrored: ReadonlySet<string>): string[] {
    for (const id of this.settledTools) {
      if (mirrored.has(id)) this.settledTools.delete(id);
    }
    return [...this.settledTools];
  }

  /** A permission callback opened; pair an admitted one with permissionSettled(). */
  permissionStarting(toolUseId: string, agentId?: string): ToolAdmission {
    if (this.lease !== undefined) return leasedAdmission;
    this.waits(toolUseId, agentId);
    return { allowed: true };
  }

  permissionSettled(toolUseId: string): void {
    const index = this.asking.indexOf(toolUseId);
    if (index !== -1) this.asking.splice(index, 1);
    // Another callback for the same call may still be open.
    if (this.asking.includes(toolUseId)) return;
    const agent = this.askingInSubagent.get(toolUseId);
    if (agent === undefined) return;
    this.askingInSubagent.delete(toolUseId);
    if (![...this.askingInSubagent.values()].includes(agent)) {
      this.subagents.answered(agent);
    }
  }

  private waits(toolUseId: string, agentId: string | undefined): void {
    this.asking.push(toolUseId);
    if (agentId === undefined) return;
    this.askingInSubagent.set(toolUseId, agentId);
    this.subagents.asked(agentId);
  }

  /**
   * What goes on beside the calls that wait on a person: a call that runs, or
   * a subagent or the main thread with more to do. A subagent's wait holds the
   * main thread's call that ends with it (Agent, or SendMessage until the
   * subagent it woke has its answer), and nothing of that call runs.
   */
  private runsBeside(): RunsBeside | undefined {
    const agents = new Set(this.askingInSubagent.values());
    const held = new Set(
      [...agents].map((id) => this.subagents.ofMainThread(id)?.call),
    );
    const calls = [...this.toolsInFlight].filter(
      (id) => !this.asking.includes(id),
    );
    const executing = calls.filter((id) => !held.has(id)).length;
    if (executing > 0) return { calls: executing };
    const mainGoesOn =
      agents.size > 0 &&
      calls.length === 0 &&
      this.asking.every((id) => this.askingInSubagent.has(id));
    return mainGoesOn ||
      [...agents].some((id) => this.subagents.ofMainThread(id) === undefined) ||
      this.backgroundTasks.some(({ id }) => !agents.has(id))
      ? { background: true }
      : undefined;
  }

  /**
   * PermissionDenied put the refused call to a person: until
   * permissionSettled() it waits on them as a permission callback does,
   * its tool_use written and no result yet, and nothing of it runs.
   */
  refusalWaiting(toolUseId: string, agentId?: string): void {
    this.toolsInFlight.delete(toolUseId);
    this.waits(toolUseId, agentId);
  }

  /**
   * Parkable once nothing runs but tools waiting on a person: a tool the
   * gate admitted that is not asking is executing, and a background task
   * keeps writing. Both would be cut mid-write by the park's interrupt. A
   * background subagent is not parked as it waits either: the interrupt marks
   * it stopped by the user, and the engine never wakes one marked so.
   */
  parkable(): ParkReadiness {
    if (this.mirrorError !== undefined) {
      return {
        ok: false,
        reason: "checkpoint_unavailable",
        detail: this.mirrorError,
      };
    }
    const beside = this.runsBeside();
    if (beside?.calls !== undefined) {
      return { ok: false, reason: "tool_executing" };
    }
    if (this.backgroundTasks.length > 0 || beside !== undefined) {
      return { ok: false, reason: "tool_executing", background: true };
    }
    if (this.sessionId === undefined) {
      return {
        ok: false,
        reason: "checkpoint_unavailable",
        detail: "No SDK session has started",
      };
    }
    return { ok: true, resume: this.sessionId };
  }

  claimConsumer(): void {
    if (this.consumed) {
      throw new Error("AgentRun events can only be consumed once");
    }
    this.consumed = true;
  }

  prepareCheckpoint(
    point: CheckpointPoint = "turn_end",
  ): CheckpointPreparation {
    if (point === "approval_wait") return this.prepareApprovalCheckpoint();
    const mirror = this.mirrorRefusal();
    if (mirror !== undefined) return mirror;
    const tools = this.toolsInFlight.size + this.asking.length;
    // The engine's own answer counts ahead of a lease: one that begins while
    // a capture holds the lease is how that capture learns its transcript
    // is mid-answer. With a call of that answer still running, the call is
    // the nearer reason.
    if (
      this.streaming ||
      this.pending.size > 0 ||
      (this.unprompted && tools === 0) ||
      (this.lease !== undefined && this.cutInto === this.lease)
    ) {
      return {
        status: "rejected",
        reason: "turn_in_flight",
        detail: "A turn is still running",
      };
    }
    const lease = this.leaseRefusal();
    if (lease !== undefined) return lease;
    // With no answer open, a call that runs is a background subagent's: the
    // same work as the subagent between two calls, so the same reason.
    const ofSubagent =
      !this.unprompted &&
      this.asking.length === 0 &&
      this.backgroundTasks.some((task) => !task.shell);
    if (tools > 0 && !ofSubagent) {
      return {
        status: "rejected",
        reason: "tool_in_flight",
        detail: `${tools} tool call(s) still running`,
      };
    }
    return this.readyOrBackground();
  }

  /**
   * Mid-turn by definition: what has to hold is that every call the engine
   * admitted has either settled or waits on a person. Whether the mirror
   * already holds their transcript is the caller's barrier.
   */
  private prepareApprovalCheckpoint(): CheckpointPreparation {
    const mirror = this.mirrorRefusal();
    if (mirror !== undefined) return mirror;
    const lease = this.leaseRefusal();
    if (lease !== undefined) return lease;
    if (this.asking.length === 0) {
      return {
        status: "rejected",
        reason: "turn_in_flight",
        detail: "No permission callback is waiting",
      };
    }
    const beside = this.runsBeside();
    if (beside?.calls !== undefined) {
      return {
        status: "rejected",
        reason: "tool_in_flight",
        detail: `${beside.calls} tool call(s) still running`,
      };
    }
    if (beside !== undefined) {
      return {
        status: "rejected",
        reason: "background_writer",
        detail: "More goes on beside the calls that wait on a person",
      };
    }
    return this.ready();
  }

  private mirrorRefusal(): CheckpointPreparation | undefined {
    if (this.mirrorError === undefined) return undefined;
    return {
      status: "rejected",
      reason: "mirror_error",
      detail: this.mirrorError,
    };
  }

  private leaseRefusal(): CheckpointPreparation | undefined {
    if (this.lease === undefined) return undefined;
    return {
      status: "rejected",
      reason: "checkpoint_lease_held",
      detail: "Another checkpoint holds the lease",
    };
  }

  private readyOrBackground(): CheckpointPreparation {
    if (this.backgroundTasks.length > 0) {
      return {
        status: "rejected",
        reason: "background_writer",
        detail: `Background task(s) still running: ${this.backgroundTasks.map((task) => task.id).join(", ")}`,
      };
    }
    return this.ready();
  }

  private ready(): CheckpointPreparation {
    if (this.sessionId === undefined) {
      return {
        status: "rejected",
        reason: "no_engine_session",
        detail: "No SDK session has started",
      };
    }
    return {
      status: "ready",
      checkpoint: {
        engine: "claude",
        resume: this.sessionId,
        sdkVersion: CLAUDE_AGENT_SDK_VERSION,
      },
    };
  }

  /**
   * Judges the run and, when it is quiescent, takes the lease in the same
   * synchronous step: no hook answer can land between the two.
   */
  leaseCheckpoint(point: CheckpointPoint = "turn_end"): CheckpointLeaseGrant {
    const preparation = this.prepareCheckpoint(point);
    if (preparation.status === "rejected") return { lease: null, preparation };
    const held = {};
    this.lease = held;
    return {
      preparation,
      lease: {
        release: () => {
          if (this.lease === held) this.lease = undefined;
          if (this.cutInto === held) this.cutInto = undefined;
        },
      },
    };
  }
}

type RunsBeside =
  | { calls: number; background?: undefined }
  | { calls?: undefined; background: true };

export type ToolAdmission =
  | { allowed: true }
  | { allowed: false; message: string };

const leasedAdmission: ToolAdmission = {
  allowed: false,
  message: agentErrorJson(
    agentError("CALL_NOT_STARTED", {
      fill: { why: "The session is being saved, and no tool starts meanwhile" },
    }),
  ),
};

function mirrorErrorDetail(message: NativeSdkMessage): string {
  const error =
    typeof message.error === "string" && message.error.length > 0
      ? message.error
      : "unspecified error";
  const key = message.key as { subpath?: unknown } | undefined;
  const target =
    typeof key?.subpath === "string" ? `subagent ${key.subpath}` : "root";
  return `Transcript mirror dropped a ${target} batch: ${error}`;
}

/** As the wire has it: the `background` of a result between turns. */
export type LeftInBackground = {
  running: boolean;
  failed: boolean;
  ended_meanwhile: boolean;
};

/**
 * A task's notification the engine answers to. An ambient task's (one kept
 * out of the transcript, a live-update watcher) is not put to the model, nor
 * is that of a task the engine was asked to stop.
 */
const isPutToModel = (message: NativeSdkMessage) =>
  message.type === "system" &&
  message.subtype === "task_notification" &&
  message.status !== "stopped" &&
  message.ambient !== true &&
  message.skip_transcript !== true;

/** Replace semantics: the level signal names every live task after a change. */
type LiveTask = { id: string; description: string; shell: boolean };

function liveTasks(message: NativeSdkMessage): LiveTask[] {
  if (!Array.isArray(message.tasks)) return [];
  return message.tasks.flatMap((task: unknown) => {
    const fields = task as {
      task_id?: unknown;
      task_type?: unknown;
      description?: unknown;
    } | null;
    const id = fields?.task_id;
    if (typeof id !== "string") return [];
    const description =
      typeof fields?.description === "string" ? fields.description : "";
    return [{ id, description, shell: fields?.task_type === "local_bash" }];
  });
}

function toolResultIds(message: NativeSdkMessage): string[] {
  const content = (message.message as { content?: unknown } | undefined)
    ?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) => {
    const part = block as { tool_use_id?: unknown; type?: unknown } | null;
    return part?.type === "tool_result" && typeof part.tool_use_id === "string"
      ? [part.tool_use_id]
      : [];
  });
}

function consumedUuids(message: NativeSdkMessage): string[] {
  if (Array.isArray(message.user_message_uuids)) {
    return message.user_message_uuids.filter(
      (value): value is string => typeof value === "string",
    );
  }
  if (typeof message.user_message_uuid === "string") {
    return [message.user_message_uuid];
  }
  return [];
}
