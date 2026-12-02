import type { TurnPhasesReport } from "@werft-ai/contracts";
import type { RuntimeEvent } from "@werft-ai/runtime-core";

type Phase = Exclude<keyof TurnPhasesReport, "run">;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Splits one turn's time in the worker into parts that never overlap, from
 * what the engine emits: awaiting a person's answer outranks a tool call
 * being open, which outranks the model. From the engine's result (or the
 * terminal this worker decided) the rest is wrap-up.
 */
export class TurnPhases {
  private readonly spent: Record<Phase, number> = {
    model: 0,
    tool: 0,
    approval_wait: 0,
    wrap_up: 0,
  };
  private readonly tools = new Set<string>();
  private readonly waits = new Set<string>();
  private ended = false;
  private at: number;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.at = now();
  }

  onEvent(event: RuntimeEvent): void {
    switch (event.type) {
      case "tool.called":
        this.move(() => this.tools.add(event.toolCallId));
        return;
      case "approval.requested":
        this.move(() => this.waits.add(event.request.localId));
        return;
      case "approval.resolved":
        this.waitEnded(event.localId);
        return;
      case "turn.ended":
        this.ending();
        return;
      case "public": {
        if (event.event.event !== "tool_result") return;
        const data = asRecord(event.event.data);
        const neutral = asRecord(data?.tool_result)?.tool_call_id;
        const id = typeof neutral === "string" ? neutral : data?.tool_use_id;
        if (typeof id === "string") this.move(() => this.tools.delete(id));
        return;
      }
      default:
        return;
    }
  }

  /** A permission request or question was answered, granted or withdrawn. */
  waitEnded(localId: string): void {
    this.move(() => this.waits.delete(localId));
  }

  /** The engine's part is over; what follows is wrap-up. */
  ending(): void {
    this.move(() => {
      this.ended = true;
    });
  }

  /** The parts so far; `run` is their sum, so they always add up. */
  report(): TurnPhasesReport {
    this.move(() => {});
    const model = Math.round(this.spent.model);
    const tool = Math.round(this.spent.tool);
    const approval_wait = Math.round(this.spent.approval_wait);
    const wrap_up = Math.round(this.spent.wrap_up);
    return {
      run: model + tool + approval_wait + wrap_up,
      model,
      tool,
      approval_wait,
      wrap_up,
    };
  }

  private move(change: () => void): void {
    const now = this.now();
    this.spent[this.phase()] += Math.max(0, now - this.at);
    this.at = now;
    change();
  }

  private phase(): Phase {
    if (this.ended) return "wrap_up";
    if (this.waits.size > 0) return "approval_wait";
    if (this.tools.size > 0) return "tool";
    return "model";
  }
}
