import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import type { RecalledSubagent } from "@werft-ai/runtime-core";
import type { NativeSdkMessage } from "./driver.ts";

/** The engine's call that gives a subagent more to do, ended ones included. */
export const SUBAGENT_MESSAGE_TOOL = "SendMessage";

/**
 * How long the call above waits for the subagent it woke to ask for what
 * people allowed it. An ask that came is waited out however long it takes.
 */
export const SUBAGENT_ASK_MS = 2 * 60 * 1000;

/** A subagent's own transcript, beside its session's. */
const TRANSCRIPT = /^subagents\/agent-([^/]+)$/;

/** What an id of the engine's is made of: nothing that leads elsewhere. */
const ID = /^[\w-]+$/;

const NOT_A_SUBAGENT = agentErrorJson(
  agentError("CALL_NOT_TAKEN", {
    fill: {
      why: "SendMessage reaches only a subagent whose own conversation this session has, by the id its Agent call returned",
    },
  }),
);

const TOO_LONG = agentErrorJson(
  agentError("CALL_NOT_TAKEN", {
    fill: {
      why: "This session's conversation is too long to also hold that subagent's from its beginning, so it cannot go on. Start a new one with the Agent tool and tell it what it needs to know",
    },
  }),
);

const NOT_READ = agentErrorJson(
  agentError("CALL_NOT_STARTED", {
    fill: {
      why: "That subagent's conversation could not be brought back from the storage it is kept in",
    },
  }),
);

const NOT_WRITTEN = agentErrorJson(
  agentError("CALL_NOT_STARTED", {
    fill: {
      why: "That subagent's conversation was read from storage but could not be written to this worker's disk",
    },
  }),
);

/**
 * What a subagent an earlier process left waiting is told as it goes on. The
 * engine writes the cut of its call as the user's rejection, which a message
 * the main thread passes on cannot take back. Auto mode's check reads this
 * too: it says nothing of what was allowed.
 */
const CUT_NOT_REFUSED =
  "From Werft, the platform you run on: this session was paused while a person was still being asked about a tool call, which cut that call off. If a rejection by the user stands as the result of your last call, the engine wrote it for the cut; it is not that person's answer. Their answer came later, and the message that wakes you now passes it on. You need not take that message's word for it: Werft keeps the person's own answer and goes by it when you make the same call again.";

type Started = {
  /** The main thread's call that ends with it, unless it runs beside them. */
  call: string | undefined;
  /** A subagent started it, so the main thread cannot wake it. */
  nested: boolean;
  /** Its latest run asked a person and was answered. */
  answered: boolean;
};

type Wait = { asked(): void; over(): void };

/** The subagents of one engine session, as the engine names them. */
export class Subagents {
  private readonly ids = new Set<string>();
  /** Those an earlier process started and this one has not woken. */
  private readonly inherited = new Set<string>();
  private readonly started = new Map<string, Started>();
  private readonly waits = new Map<string, Set<Wait>>();
  private allowsCarried = false;
  private recall: (subpath: string) => Promise<RecalledSubagent> = async () =>
    "unknown";

  observe(message: NativeSdkMessage): void {
    if (message.type !== "system" || typeof message.task_id !== "string") {
      return;
    }
    const id = message.task_id;
    if (
      message.subtype === "task_started" &&
      message.task_type === "local_agent"
    ) {
      this.ids.add(id);
      this.started.set(id, {
        call:
          typeof message.tool_use_id === "string"
            ? message.tool_use_id
            : undefined,
        nested: message.spawn_depth !== 1,
        answered: false,
      });
    }
    if (message.subtype === "task_notification") this.release(id);
  }

  /** A transcript a resumed session has: one an earlier process started. */
  transcript(subpath: string): void {
    const id = TRANSCRIPT.exec(subpath)?.[1];
    if (id === undefined) return;
    this.ids.add(id);
    this.inherited.add(id);
  }

  /**
   * What the subagent starting now is told, once: one an earlier process left
   * that a turn bringing allows wakes.
   */
  noteFor(id: string): string | undefined {
    return this.allowsCarried && this.inherited.delete(id)
      ? CUT_NOT_REFUSED
      : undefined;
  }

  /** Undefined for one this process did not start, or one inside another. */
  ofMainThread(id: string): { call: string | undefined } | undefined {
    const known = this.started.get(id);
    return known === undefined || known.nested ? undefined : known;
  }

  /** How a transcript the session's checkpoints left out is had back. */
  recallThrough(recall: (subpath: string) => Promise<RecalledSubagent>): void {
    this.recall = recall;
  }

  /**
   * Why a SendMessage call may not go out; undefined when it may. One that may
   * wakes a subagent that has its whole conversation.
   */
  async refusalOf(
    { to }: Record<string, unknown>,
    from: string | undefined,
  ): Promise<string | undefined> {
    if (from !== undefined || typeof to !== "string" || !ID.test(to)) {
      return NOT_A_SUBAGENT;
    }
    const subpath = `subagents/agent-${to}`;
    let recalled: RecalledSubagent;
    try {
      recalled = await this.recall(subpath);
    } catch {
      return NOT_READ;
    }
    if (recalled === "unwritten") return NOT_WRITTEN;
    if (recalled === "too_long") return TOO_LONG;
    if (this.ids.has(to)) return undefined;
    if (recalled === "unknown") return NOT_A_SUBAGENT;
    this.transcript(subpath);
    return undefined;
  }

  asked(id: string): void {
    for (const wait of this.waits.get(id) ?? []) wait.asked();
  }

  answered(id: string): void {
    const known = this.started.get(id);
    if (known !== undefined) known.answered = true;
    this.release(id);
  }

  /** The input sent now brings allows that its own turn alone may use. */
  carryAllows(): void {
    this.allowsCarried = true;
  }

  /**
   * Nothing waits on a subagent past the turn that woke it. `unprompted`: an
   * input sent meanwhile has its turn, and what it brought, still to come.
   */
  turnEnded({ unprompted }: { unprompted: boolean }): void {
    if (!unprompted) this.allowsCarried = false;
    for (const id of [...this.waits.keys()]) this.release(id);
  }

  /**
   * In a turn that brought allows, settles once the first ask of the subagent
   * is answered, it ends, `signal` aborts, or it has asked nothing for `ms`.
   * A woken subagent runs in the background: with nothing held, the turn and
   * its allows would be over before it asked.
   */
  async firstAnswer(
    id: string,
    signal: AbortSignal,
    ms = SUBAGENT_ASK_MS,
  ): Promise<void> {
    if (
      !this.allowsCarried ||
      signal.aborted ||
      this.started.get(id)?.answered === true
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      const waits = this.waits.get(id) ?? new Set<Wait>();
      this.waits.set(id, waits);
      const over = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", over);
        waits.delete(wait);
        if (waits.size === 0) this.waits.delete(id);
        resolve();
      };
      const timer = setTimeout(over, ms);
      const wait = { asked: () => clearTimeout(timer), over };
      waits.add(wait);
      signal.addEventListener("abort", over, { once: true });
    });
  }

  private release(id: string): void {
    for (const wait of [...(this.waits.get(id) ?? [])]) wait.over();
  }
}
