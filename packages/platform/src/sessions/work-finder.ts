import { continuesText, type SseEvent } from "@werft-ai/contracts";
import { breathe, checkedAside } from "@werft-ai/system";
import type { FoundWork, WorkFinder } from "../extensions/index.ts";
import { maskSecrets } from "../text-checks.ts";
import { withoutBudgetAmounts } from "./budget-amounts.ts";
import { sessionUrlOf } from "./git-attribution.ts";
import type { SessionReader } from "./ports/session-unit-of-work.ts";
import {
  type StoredWork,
  WORK_TEXT_CHARS,
  type WorkPlace,
  type WorkStore,
} from "./ports/work-store.ts";

/** The newest events of a work that are read for its last steps. */
export const WORK_EVENT_COUNT = 30;
// One read of a work's events holds no more than this in memory at a time.
const WORK_EVENT_PAGE_BYTES = 1_048_576;
/** The most characters of one step's text. */
const STEP_TEXT_CHARS = 500;

// Masked before the cut, which could leave a piece of a secret too short to
// be known as one.
const cut = (text: string, chars: number) => maskSecrets(text).slice(0, chars);

const textOf = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : null;
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

/**
 * One step of a work, in the engine-neutral fields alone. A tool's input and
 * output are not shown, and an engine's own system events not at all; a step
 * of a turn whose Slack instruction was deleted says only that it is withheld.
 */
function stepOf(item: SseEvent): Record<string, unknown> | null {
  const at = item.data.occurred_at;
  if (item.event === "system") return null;
  if (item.data.source_deleted_at !== undefined) {
    return { at, kind: item.event, withheld: true };
  }
  // Each kind's fields as the contract names them; anything else is absent.
  const data = (item.data.data ?? {}) as Record<string, unknown>;
  switch (item.event) {
    case "assistant": {
      const text = textOf(data.text);
      return text === null
        ? null
        : { at, kind: "said", text: cut(text, STEP_TEXT_CHARS) };
    }
    case "tool_use": {
      const name = textOf(fieldOf(data.tool_call, "name"));
      return name === null ? null : { at, kind: "tool", name };
    }
    case "tool_result": {
      const failed = fieldOf(data.tool_result, "is_error");
      return {
        at,
        kind: "tool_result",
        is_error: typeof failed === "boolean" ? failed : null,
      };
    }
    case "question":
      return { at, kind: "question", ask: textOf(data.kind) };
    case "result":
      return {
        at,
        kind: "turn_end",
        outcome: textOf(fieldOf(data.turn, "outcome")),
      };
    case "status":
      return { at, kind: "status", phase: textOf(data.phase) };
    case "error":
      return {
        at,
        kind: "error",
        message: cut(textOf(data.message) ?? "", STEP_TEXT_CHARS),
      };
  }
}

/** An agent's work, found and read for whoever reads at a `WorkPlace`. */
export function createWorkFinder(deps: {
  store: WorkStore;
  events: Pick<SessionReader, "readEvents">;
  consoleOrigin: string | null;
}): WorkFinder<WorkPlace, StoredWork> {
  // The newest events, oldest first, page by page from their cursor.
  async function newestEvents(
    sessionId: string,
    { ownerId, after: from }: { ownerId: string; after: string | undefined },
  ): Promise<SseEvent[]> {
    const items: SseEvent[] = [];
    let after = from;
    for (;;) {
      const page = await deps.events.readEvents(ownerId, sessionId, {
        ...(after === undefined ? {} : { after }),
        limit: WORK_EVENT_COUNT,
        maxBytes: WORK_EVENT_PAGE_BYTES,
      });
      if (page === null) return [];
      items.push(...page.items);
      const last = page.items.at(-1);
      if (
        !page.more ||
        last === undefined ||
        items.length >= WORK_EVENT_COUNT
      ) {
        return items.slice(-WORK_EVENT_COUNT);
      }
      after = last.id;
    }
  }

  const start = (text: string | null) => {
    if (text === null) return null;
    const shown = cut(text, WORK_TEXT_CHARS + 1);
    return shown.length > WORK_TEXT_CHARS
      ? `${shown.slice(0, WORK_TEXT_CHARS)}…`
      : shown;
  };
  const linked = <Work extends FoundWork>(work: Work): Work => ({
    ...work,
    title: start(work.title),
    request: start(work.request),
    firstAnswer: start(work.firstAnswer),
    answer: start(work.answer),
    link:
      work.link ??
      (work.kind === "task" ? sessionUrlOf(deps.consoleOrigin, work.id) : null),
  });

  return {
    async search(place, query) {
      const { works, more } = await deps.store.search(place, query);
      return { works: await checkedAside(() => works.map(linked)), more };
    },
    async read(place, id) {
      const work = await deps.store.read(place, id, WORK_EVENT_COUNT);
      if (work === null) return null;
      const items =
        work.events === null ? [] : await newestEvents(work.id, work.events);
      const turnIds = [
        ...new Set(items.flatMap(({ data }) => data.turn_id ?? [])),
      ];
      const sourcesOf = await deps.store.turnSources({
        workspaceId: place.workspaceId,
        sessionId: work.id,
        turnIds,
      });
      const told = new Set<string>();
      const steps: Record<string, unknown>[] = [];
      for (const item of items) {
        await breathe();
        // Whoever reads this may not all see the agent's budget.
        const step = await checkedAside(() =>
          stepOf(withoutBudgetAmounts(item)),
        );
        if (step === null) continue;
        // The step before shows the start of the same answer.
        if (continuesText(item.data.data) && steps.at(-1)?.kind === "said") {
          continue;
        }
        const turnId = item.data.turn_id ?? null;
        if (!("text" in step || "message" in step)) {
          steps.push(step);
        } else if (
          work.wordless ||
          (turnId !== null && !sourcesOf.has(turnId))
        ) {
          steps.push({ at: step.at, kind: step.kind, withheld: true });
        } else {
          steps.push(step);
          if (turnId !== null) told.add(turnId);
        }
      }
      const { statusOnly, ...shown } = await checkedAside(() => linked(work));
      return {
        ...shown,
        ...(statusOnly && steps.length === 0 && { statusOnly }),
        sources: [
          ...work.sources,
          ...[...told].map((turnId) => sourcesOf.get(turnId)),
        ],
        steps,
      };
    },
  };
}
