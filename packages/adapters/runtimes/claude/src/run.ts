import type {
  Query,
  SDKMessage,
  SDKResultError,
  SDKUserMessage,
  TerminalReason,
} from "@anthropic-ai/claude-agent-sdk";
import type { TurnCompactionReport } from "@werft-ai/contracts";
import type {
  AdmissionHold,
  AgentInput,
  CheckpointLeaseGrant,
  CheckpointPoint,
  CheckpointPreparation,
  ParkReadiness,
  RejectedCheckpoint,
  SavedCost,
} from "@werft-ai/runtime-core";

import type { AgentFrame, DriverRun, NativeSdkMessage } from "./driver.ts";
import { InputNotices } from "./input-notices.ts";
import { frameFromNativeMessage, isEngineInit } from "./mapper.ts";
import type { MirrorProgress } from "./mirror-progress.ts";
import {
  type PluginSkills,
  SkillSetMismatchError,
  skillSetDifference,
} from "./plugin-skills.ts";
import type { ResumedHistory } from "./resumed-history.ts";
import { compactionOf } from "./turn-context.ts";
import type { TurnLedger } from "./turn-ledger.ts";

/**
 * How the SDK ends a turn cut short mid-response or with a tool (or its
 * permission prompt) outstanding. `interrupt()` ends a turn this way, but so
 * does any other abort, so a reason from this set proves an interrupt only to
 * a host that knows it sent one.
 */
export const ABORTED_TERMINAL_REASONS: ReadonlySet<TerminalReason> = new Set([
  "aborted_streaming",
  "aborted_tools",
]);

export function endedByAbort(message: NativeSdkMessage): boolean {
  return (
    message.type === "result" &&
    ABORTED_TERMINAL_REASONS.has(message.terminal_reason as TerminalReason)
  );
}

/**
 * How long an approval-wait checkpoint waits for the mirror to hold the waiting
 * calls and the results before them, and for a concurrent call to settle. The
 * engine writes a call to its transcript only when the model's whole answer
 * has ended (3.1s after it asked, with 3s of answer left), so the mirror's
 * time starts there; from then on it was measured at 26-156ms.
 */
export const APPROVAL_BARRIER_MS = 2_000;
const APPROVAL_BARRIER_POLL_MS = 25;
const CONTEXT_USAGE_WAIT_MS = 2_000;

/** The fields of the result an interrupted turn ends with. */
export type InterruptedResult = Pick<
  SDKResultError,
  | "is_error"
  | "session_id"
  | "subtype"
  | "terminal_reason"
  | "type"
  | "user_message_uuid"
  | "user_message_uuids"
>;

export class InputStream implements AsyncIterable<SDKUserMessage> {
  private readonly queued: SDKUserMessage[] = [];
  private readonly waiting: Array<
    (value: IteratorResult<SDKUserMessage>) => void
  > = [];
  private readonly flushing: Array<() => void> = [];
  /**
   * The SDK holds a message it has not asked past yet. It writes each one to
   * the engine before asking for the next, so until then the write may still
   * be to come.
   */
  private handedOut = false;
  private finished = false;
  private abandoned = false;

  /** What goes with an input by a hook and not in its message. */
  readonly notices = new InputNotices();

  /** `prelude` goes ahead of the first input, in the same message. */
  constructor(private prelude?: string) {}

  push(input: AgentInput): void {
    if (this.finished) throw new Error("Input stream is closed");
    this.notices.set(input.notices);
    const ahead = [this.prelude, input.note].filter(
      (text) => text !== undefined,
    );
    this.prelude = undefined;
    const attachments = input.attachments ?? [];
    const message: SDKUserMessage = {
      type: "user",
      message: {
        role: "user",
        // With nothing ahead of it and no attachments the content stays the
        // bare string, as every input was sent before them: its request bytes
        // do not change. The engine looks for a skill's name in the last block
        // only, so what goes ahead is never joined to the message.
        content:
          ahead.length === 0 && attachments.length === 0
            ? input.message
            : [
                ...ahead.map((text) => ({ type: "text" as const, text })),
                { type: "text" as const, text: input.message },
                ...attachments.map(({ title, text }) => ({
                  type: "document" as const,
                  source: {
                    type: "text" as const,
                    media_type: "text/plain" as const,
                    data: text,
                  },
                  title,
                })),
              ],
      },
      parent_tool_use_id: null,
      uuid: input.uuid as NonNullable<SDKUserMessage["uuid"]>,
    };
    const waiter = this.waiting.shift();
    if (waiter === undefined) this.queued.push(message);
    else {
      this.handedOut = true;
      waiter({ done: false, value: message });
    }
  }

  /**
   * Resolves once every message pushed so far is written to the engine. A
   * control request goes out at once, so one sent before that overtakes the
   * input it was meant to follow.
   */
  flushed(): Promise<void> {
    // Not released by finish(): what was queued before it is still written.
    if (this.abandoned || (this.queued.length === 0 && !this.handedOut)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.flushing.push(resolve));
  }

  /** The same, answering whether it was written or never will be. */
  async written(): Promise<boolean> {
    await this.flushed();
    return !this.abandoned;
  }

  /** The SDK reads no further, so what is still unwritten never will be. */
  abandon(): void {
    this.abandoned = true;
    for (const resolve of this.flushing.splice(0)) resolve();
  }

  finish(): void {
    this.finished = true;
    for (const waiter of this.waiting.splice(0))
      waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: async () => {
        this.handedOut = false;
        const value = this.queued.shift();
        if (value !== undefined) {
          this.handedOut = true;
          return { done: false, value };
        }
        for (const resolve of this.flushing.splice(0)) resolve();
        if (this.finished) return { done: true, value: undefined };
        return new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
          this.waiting.push(resolve);
        });
      },
    };
  }
}

const noMirror: RejectedCheckpoint = {
  status: "rejected",
  reason: "turn_in_flight",
  detail: "This run mirrors no transcript to checkpoint while it waits",
};

export class ClaudeSdkRun implements DriverRun {
  constructor(
    private readonly correlationId: string,
    private readonly input: InputStream,
    private readonly sdkQuery: Query,
    private readonly abortController: AbortController,
    private readonly history: ResumedHistory,
    /** Shared with the SDK options' tool gate, which feeds and consults it. */
    private readonly ledger: TurnLedger,
    private readonly toolDescriptions: () => ReadonlyMap<string, string> = () =>
      new Map(),
    private readonly mirror?: MirrorProgress,
    expectedSkills?: PluginSkills,
  ) {
    if (expectedSkills === undefined) return;
    // Started here, not in ready(): a tool the engine asks for first waits
    // on it either way.
    this.skillCheck = this.confirmSkills(expectedSkills);
    ledger.holdToolsUntilConfirmed(
      this.skillCheck.then(
        () => true,
        () => false,
      ),
    );
  }

  private readonly skillCheck: Promise<void> | undefined;
  /** The model's answer on the main thread is still arriving. */
  private answering = false;

  get approvalCheckpoints(): boolean {
    return this.mirror !== undefined;
  }

  holdAdmission(guard: (toolCallId: string) => Promise<void>): AdmissionHold {
    return this.ledger.holdAdmission(guard);
  }

  send(input: AgentInput): void {
    this.ledger.queued(input.uuid);
    try {
      this.input.push(input);
    } catch (error) {
      this.ledger.release(input.uuid);
      throw error;
    }
    this.ledger.carryAnswers?.(input);
    if (input.bringsAllows === true) this.ledger.subagents.carryAllows();
  }

  finishInput(): void {
    this.input.finish();
  }

  inputWritten(): Promise<boolean> {
    return this.input.written();
  }

  async ready(): Promise<void> {
    await this.history.uuids();
    await this.sdkQuery.initializationResult();
    await this.skillCheck;
  }

  /**
   * Two lists, both before the first turn. The initialization reply's
   * commands hold the user-invocable skills. `system/init.skills` was meant
   * for the hidden ones, but engine 2.1.319 leaves `user-invocable: false`
   * out of it too while the model still sees them; the skill reload lists
   * what the model may call, hidden ones included and
   * `disable-model-invocation: true` ones left out.
   */
  private async confirmSkills(expected: PluginSkills): Promise<void> {
    // The registration check refuses these; a version stored before it can
    // still reach a session.
    const unlisted = expected.all.filter(
      (name) =>
        !expected.userInvocable.includes(name) &&
        !expected.modelInvocable.includes(name),
    );
    if (unlisted.length > 0) {
      throw new Error(
        `skill_set_unconfirmable: ${unlisted.join(", ")} may be called by neither a person nor the model, so no engine list shows whether it loaded`,
      );
    }
    const initialized = await this.sdkQuery.initializationResult();
    if (initialized.plugins_applied !== true) {
      throw new Error(
        "The engine did not load the session's extension bundles",
      );
    }
    if (!Array.isArray(initialized.commands)) {
      throw new Error(
        "The engine's initialization reply did not list its commands, so the extension skills cannot be confirmed",
      );
    }
    const shown = skillSetDifference(
      expected.userInvocable,
      initialized.commands.map((command) => command.name),
    );
    if (shown !== null) {
      throw new SkillSetMismatchError("user-invocable commands", shown);
    }
    const reloaded = await this.sdkQuery.reloadSkills();
    if (!Array.isArray(reloaded?.skills)) {
      throw new Error(
        "The engine's skill reload did not list its skills, so the hidden extension skills cannot be confirmed",
      );
    }
    const modelShown = skillSetDifference(
      expected.modelInvocable,
      reloaded.skills.map((skill) => skill.name),
    );
    if (modelShown !== null) {
      throw new SkillSetMismatchError("model-invocable skills", modelShown);
    }
  }

  savedCost(): Promise<SavedCost | undefined> {
    return this.history.savedCost();
  }

  async compaction(): Promise<TurnCompactionReport | null> {
    // Asked as a turn ends: an engine slow to answer costs the turn no more.
    let timer: Parameters<typeof clearTimeout>[0];
    const usage = await Promise.race([
      this.sdkQuery
        .getContextUsage({ detail: "summary" })
        .catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, CONTEXT_USAGE_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    return compactionOf(usage);
  }

  async holdsInput(uuid: string): Promise<boolean> {
    if (this.ledger.wasSent(uuid)) return true;
    return (await this.history.uuids()).has(uuid);
  }

  async stopShellTasks(only?: (command: string) => boolean): Promise<void> {
    await this.stopTasks(this.ledger.backgroundShellTaskIds(only));
  }

  async stopSubagents(): Promise<number> {
    const ids = this.ledger.backgroundSubagentIds();
    await this.stopTasks(ids);
    return ids.length;
  }

  async stopTasks(ids: readonly string[]): Promise<void> {
    // One that ended meanwhile is refused; its answer is on its way.
    await Promise.allSettled(ids.map((id) => this.sdkQuery.stopTask(id)));
  }

  backgroundTasks(): { id: string; command: string | null }[] {
    return this.ledger.liveBackgroundTasks();
  }

  async interrupt(): Promise<{ stillQueued: string[] }> {
    // Sent ahead of its input, the interrupt finds nothing running, is
    // acknowledged, and the input then runs to completion.
    await this.input.flushed();
    this.ledger.interrupting();
    const receipt = await this.sdkQuery.interrupt();
    return { stillQueued: receipt?.still_queued ?? [] };
  }

  abort(): void {
    this.abortController.abort();
    this.input.abandon();
  }

  close(): void {
    this.input.finish();
    this.input.abandon();
    this.sdkQuery.close();
  }

  async leaseCheckpoint(
    point: CheckpointPoint = "turn_end",
  ): Promise<CheckpointLeaseGrant> {
    if (point === "turn_end") return this.ledger.leaseCheckpoint();
    const mirror = this.mirror;
    if (mirror === undefined) {
      return { lease: null, preparation: noMirror };
    }
    let deadline = performance.now() + APPROVAL_BARRIER_MS;
    for (;;) {
      // A macrotask first: an answer handed over just before has run its
      // callback's settlement into the ledger by then.
      await Bun.sleep(0);
      const verdict = this.ledger.prepareCheckpoint("approval_wait");
      // Two calls of one answer wait together, and each takes its checkpoint
      // in turn.
      const held =
        verdict.status === "rejected" &&
        verdict.reason === "checkpoint_lease_held";
      if (
        verdict.status === "rejected" &&
        verdict.reason !== "tool_in_flight" &&
        !held
      ) {
        return { lease: null, preparation: verdict };
      }
      const missing =
        verdict.status === "ready" ? this.unmirrored(mirror) : undefined;
      // The verdict, the barrier and the lease in one synchronous step.
      if (missing !== undefined && missing.length === 0) {
        return this.ledger.leaseCheckpoint("approval_wait");
      }
      if (held || (missing !== undefined && this.answering)) {
        deadline = performance.now() + APPROVAL_BARRIER_MS;
      }
      const left = deadline - performance.now();
      if (left <= 0) {
        return {
          lease: null,
          preparation:
            verdict.status === "rejected"
              ? verdict
              : {
                  status: "rejected",
                  reason: "turn_in_flight",
                  detail: `The transcript mirror does not hold ${(missing ?? []).join(", ")} after ${APPROVAL_BARRIER_MS}ms`,
                },
        };
      }
      await mirror.next(Math.min(left, APPROVAL_BARRIER_POLL_MS));
    }
  }

  async prepareCheckpoint(
    point: CheckpointPoint = "turn_end",
  ): Promise<CheckpointPreparation> {
    if (point === "turn_end") return this.ledger.prepareCheckpoint();
    const mirror = this.mirror;
    if (mirror === undefined) return noMirror;
    const verdict = this.ledger.prepareCheckpoint("approval_wait");
    if (verdict.status === "rejected") return verdict;
    const missing = this.unmirrored(mirror);
    return missing.length === 0
      ? verdict
      : {
          status: "rejected",
          reason: "turn_in_flight",
          detail: `The transcript mirror does not hold ${missing.join(", ")} yet`,
        };
  }

  /** The waiting calls and settled results the mirror has not written. */
  private unmirrored(mirror: MirrorProgress): string[] {
    return [
      ...this.ledger.awaitingIds().filter((id) => !mirror.uses.has(id)),
      ...this.ledger.unmirroredResults(mirror.results),
    ];
  }

  parkable(): ParkReadiness {
    return this.ledger.parkable();
  }

  events(): AsyncIterable<AgentFrame> {
    return this;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AgentFrame> {
    this.ledger.claimConsumer();
    try {
      let cursor = 0;
      // A streamed piece only says the model is still answering, and one
      // comes per few tokens: each is this same frame, never a copy of it.
      const streaming = frameFromNativeMessage(
        { type: "stream_event" },
        this.correlationId,
        "sdk:stream",
      );
      for await (const message of this.sdkQuery) {
        const native = message as SDKMessage as unknown as NativeSdkMessage;
        if (native.type === "stream_event") {
          if (native.parent_tool_use_id == null) {
            const { type } = native.event as { type: string };
            if (type === "message_start") this.answering = true;
            if (type === "message_stop") this.answering = false;
          }
          yield streaming;
          continue;
        }
        if (this.ledger.answersNothing(native)) continue;
        this.ledger.observe(native);
        const frame = frameFromNativeMessage(
          native,
          this.correlationId,
          `sdk:${cursor}`,
          isEngineInit(native) ? this.toolDescriptions() : undefined,
          (toolUseId) => this.ledger.notRun(toolUseId),
        );
        const background =
          native.type === "result" ? this.ledger.leftInBackground() : undefined;
        yield background === undefined
          ? frame
          : {
              ...frame,
              events: frame.events.map((event) =>
                event.event === "result"
                  ? { ...event, data: { ...event.data, background } }
                  : event,
              ),
              unprompted: true,
            };
        cursor += 1;
      }
    } finally {
      this.ledger.streamEnded();
      this.history.abandon();
      this.input.abandon();
    }
  }
}
