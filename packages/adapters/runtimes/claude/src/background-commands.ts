import type { NativeSdkMessage } from "./contract.ts";

/**
 * The command each background shell task was started with, read from the
 * call that started it. A task nobody saw a Bash call for has none.
 */
export class BackgroundCommands {
  private readonly calls = new Map<string, string>();
  private readonly tasks = new Map<string, string>();

  observe(message: NativeSdkMessage): void {
    if (message.type === "assistant") {
      for (const [id, command] of backgroundCalls(message)) {
        this.calls.set(id, command);
      }
      return;
    }
    if (message.type !== "system" || message.subtype !== "task_started") return;
    const { task_id: task, tool_use_id: call } = message;
    if (typeof task !== "string" || typeof call !== "string") return;
    const command = this.calls.get(call);
    if (command !== undefined) this.tasks.set(task, command);
  }

  of(taskId: string): string | null {
    return this.tasks.get(taskId) ?? null;
  }
}

function backgroundCalls(message: NativeSdkMessage): [string, string][] {
  const content = (message.message as { content?: unknown } | undefined)
    ?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown): [string, string][] => {
    const part = block as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      input?: { command?: unknown; run_in_background?: unknown } | null;
    } | null;
    if (part?.type !== "tool_use" || part.name !== "Bash") return [];
    const command = part.input?.command;
    if (part.input?.run_in_background !== true) return [];
    return typeof part.id === "string" && typeof command === "string"
      ? [[part.id, command]]
      : [];
  });
}
