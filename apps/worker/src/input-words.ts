import type { MemoryDropped } from "@werft-ai/contracts";
import type { AgentInput } from "@werft-ai/runtime-core";
import { agentsMdPreface } from "./instruction-files.ts";
import { droppedInputLine } from "./memory-folder.ts";

/**
 * What the engine is handed for an input: the message with the lines ahead of
 * it, and the notices that go apart from it. A repository names what a restore
 * left behind, and its commands can write the memory folder: no such name goes
 * in the person's message.
 */
export function inputWords(
  input: {
    message: string;
    clock_note?: string | undefined;
    memory_access?: string | undefined;
    memory_unsaved?: string | undefined;
    preface?: Parameters<typeof agentsMdPreface>[0];
  },
  told: {
    lines: readonly (string | undefined)[];
    files: string | undefined;
    restored: readonly string[];
    unmerged: string | undefined;
    unsaid: MemoryDropped;
    folder: string | undefined;
  },
): Pick<AgentInput, "message" | "note" | "notices"> {
  const lines = [...told.lines, agentsMdPreface(input.preface), told.files];
  // A turn without memory is told nothing of its files, their names
  // included: the lines wait for one that may read them.
  const off = input.memory_access === "off";
  const notices = [
    ...told.restored,
    off ? undefined : input.memory_unsaved,
    off ? undefined : told.unmerged,
    off ? undefined : droppedInputLine(told.unsaid.paths, told.unsaid.more),
    told.folder,
  ].filter((line) => line !== undefined);
  return {
    message: [...lines, input.message]
      .filter((line) => line !== undefined)
      .join("\n\n"),
    note: input.clock_note,
    ...(notices.length === 0 ? {} : { notices }),
  };
}
