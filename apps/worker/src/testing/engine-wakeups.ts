import type { AgentRun } from "@werft-ai/runtime-core";
import type {
  EngineMessage,
  ScriptedStep,
} from "@werft-ai/runtime-core/testing";

/** The run's own record of the wakeup the engine's main thread has pending. */
type EngineWakeups = {
  record(response: unknown): boolean;
  answerBegan(now: number): void;
};

function wakeupsOf(run: AgentRun): EngineWakeups {
  const wakeups = (run as unknown as { wakeups?: EngineWakeups }).wakeups;
  if (wakeups === undefined) throw new Error("the run keeps no wakeups");
  return wakeups;
}

/**
 * Sets the given wakeup as each input is sent, in order, as the engine's
 * ScheduleWakeup result would; none past them. The scripted engine does not
 * tell the run when it begins an answer of its own, so the first event of
 * each such answer, an `init` (`TurnLedger.onUnpromptedStart`), tells it
 * here.
 */
export function settingOnSend(...times: number[]) {
  return (run: AgentRun): AgentRun =>
    new Proxy(run, {
      get(target, key, receiver) {
        if (key === "send") {
          return async (...args: Parameters<AgentRun["send"]>) => {
            const at = times.shift();
            if (at !== undefined)
              wakeupsOf(target).record({ scheduledFor: at });
            return target.send(...args);
          };
        }
        if (key === "events") {
          return async function* () {
            for await (const event of target.events()) {
              if (
                event.type === "public" &&
                event.event.event === "system" &&
                event.event.data.subtype === "init"
              ) {
                wakeupsOf(target).answerBegan(Date.now());
              }
              yield event;
            }
          };
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
}

const reply = (text: string): EngineMessage => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "text", text }] },
  parent_tool_use_id: null,
});

/** The end of an answer to no input. */
const namelessResult: EngineMessage = {
  type: "result",
  subtype: "success",
  session_id: "fake-session",
  is_error: false,
  usage: { input_tokens: 3 },
  user_message_uuid: null,
};

/** The engine wakes with no input sent and answers `text`. */
export function wokenAnswer(text: string): ScriptedStep[] {
  return [
    { type: "emit", message: { type: "system", subtype: "init" } },
    { type: "emit", message: reply(text) },
    { type: "emit", message: namelessResult },
  ];
}
