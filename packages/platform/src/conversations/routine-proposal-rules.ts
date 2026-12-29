import type {
  ConversationDecision,
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import { repositoryIdOf } from "../catalog/index.ts";
import {
  nextRunAt,
  readRoutineSchedule,
  routineCounts,
} from "../routines/index.ts";
import type {
  RoutineDraftUnread,
  SurfaceRoutineProposalCard,
} from "../surface/ports/routine-proposal-card.ts";
import type { AgentRepositoriesOf } from "./conversation-tasks.ts";

/**
 * What a propose_routine turn keeps: the model's reading of the routine the
 * person asked for, never the thread's text.
 */
export type ConversationRoutineDraft = {
  name: string;
  instructions: string;
  schedule: RoutineScheduleInput;
  timeZone: string;
  runTokenMax: number | null;
  /** Where its results go, when that was said. */
  resultsIn?: RoutineResultsIn | undefined;
  /** The places a look-around watches; absent, the routine is a task. */
  sources?: RoutineDraftSource[] | undefined;
  /**
   * The channels a look-around was asked to watch, as they were named; null is
   * the one it was asked in. None is among `sources`: a manager of the agent
   * chooses those once the routine is made.
   */
  askedChannels?: (string | null)[] | undefined;
};

/** The thread the draft is in, or a new thread in its channel each run. */
export type RoutineResultsIn = "thread" | "channel";

/**
 * Where a routine's results go: a look-around proposes in the channel
 * wherever it was asked. Any other goes where it was said to; with nothing
 * said, one that repeats and was asked at the top of the channel gets a thread
 * each run there, and the rest answer in the thread.
 */
export function routineResultsIn(
  draft: Pick<ConversationRoutineDraft, "resultsIn"> & {
    schedule: Pick<RoutineScheduleInput, "kind">;
    sources?: readonly unknown[] | undefined;
  },
  askedAtTop: boolean,
): RoutineResultsIn {
  if (draft.sources !== undefined) return "channel";
  if (draft.resultsIn !== undefined) return draft.resultsIn;
  return askedAtTop && draft.schedule.kind !== "once" ? "channel" : "thread";
}

/** A place a look-around draft watches, with the name its card shows. */
export type RoutineDraftSource =
  | {
      kind: "code" | "issues" | "ci";
      repositoryId: string;
      name: string;
      /** Why the agent cannot read it as the draft is made; absent if it can. */
      unread?: RoutineDraftUnread | undefined;
    }
  | { kind: "connector"; serverId: string; name: string }
  | { kind: "past_tasks" };

type NamedPlaces = NonNullable<
  Extract<ConversationDecision, { tool: "propose_routine" }>["sources"]
>;

/**
 * The places the model named, as the agent's own repositories and workspace
 * MCP servers; a place named twice is watched once. A name that is none of
 * them, or more than one, refuses the draft. A place with no repository named
 * is of the agent's only one, and refuses it when there is none or several.
 * Past tasks cannot be read by a run yet, so they are left out: only a worker
 * from before that was said names them, and a draft of nothing else is refused.
 * A channel is left out too, and the card says so (`askedChannelsOf`): with
 * nothing else named, the look-around has no place yet.
 */
export function routineDraftSources(
  named: NamedPlaces,
  usable: {
    repositories: NonNullable<Awaited<ReturnType<AgentRepositoriesOf>>>;
    servers: readonly { serverId: string; name: string }[];
  },
): RoutineDraftSource[] | "unknown_repository" | "unknown_server" {
  const places = new Map<string, RoutineDraftSource>();
  for (const place of named) {
    if (place.kind === "past_tasks" || place.kind === "channel") continue;
    if (place.kind === "connector") {
      const server = serverOf(place.server, usable.servers);
      if (server === undefined) return "unknown_server";
      const { serverId, name } = server;
      places.set(`connector ${serverId}`, {
        kind: place.kind,
        serverId,
        name,
      });
    } else {
      const { repository } = place;
      const [only, ...others] = usable.repositories;
      const id =
        repository === undefined
          ? others.length === 0
            ? only?.id
            : undefined
          : repositoryIdOf(repository, usable.repositories);
      const found = usable.repositories.find((one) => one.id === id);
      if (found === undefined) return "unknown_repository";
      places.set(`${place.kind} ${found.id}`, {
        kind: place.kind,
        repositoryId: found.id,
        name: `${found.repo.owner}/${found.repo.name}`,
      });
    }
  }
  return places.size === 0 && !named.some(({ kind }) => kind === "channel")
    ? "unknown_server"
    : [...places.values()];
}

/** The channels among the places the model named, each once. */
export const askedChannelsOf = (named: NamedPlaces): (string | null)[] => [
  ...new Set(
    named.flatMap((place) =>
      place.kind === "channel" ? [place.channel?.trim() || null] : [],
    ),
  ),
];

// A channel's id, bare or in the link a post carries it in, with its name.
const CHANNEL_LINK = /^(?:<#)?([CG][A-Z0-9]{2,40})(?:\|([^>]*))?>?$/;

/**
 * The same as the draft's card names them, in the channel it goes up in. Only
 * of that one does the card say more than what the person wrote: whether
 * another exists or is private is not for everyone who reads the card.
 */
export function askedChannelsOn(
  asked: readonly (string | null)[],
  here: { channelId: string; isPrivate: boolean },
): NonNullable<SurfaceRoutineProposalCard["asked_channels"]> {
  const names = new Set<string>();
  let isHere = false;
  for (const channel of asked) {
    const [, id, linked] = CHANNEL_LINK.exec(channel ?? "") ?? [];
    if (channel === null || id === here.channelId) isHere = true;
    else
      names.add(
        (id === undefined ? channel : (linked ?? "")).replace(/^#/, ""),
      );
  }
  return [
    ...(isHere
      ? [{ here: here.isPrivate ? "private" : "public" } as const]
      : []),
    ...[...names].map((name) => ({ name })),
  ];
}

// Two servers' names may differ by case alone, so the name as written wins.
function serverOf<S extends { name: string }>(
  named: string,
  servers: readonly S[],
): S | undefined {
  const wanted = named.toLowerCase();
  const found = servers.filter(({ name }) => name.toLowerCase() === wanted);
  return found.length === 1
    ? found[0]
    : found.find(({ name }) => name === named);
}

/**
 * A routine draft as its card shows it, read when the card is written: its
 * schedule, its next run, and the agent's routines on, with their runs
 * within a day, counted with this one on. Null when it has no run left, or
 * can no longer be read as one that runs.
 */
export function routineProposalCard(input: {
  draft: ConversationRoutineDraft;
  routines: readonly {
    state: string;
    schedule: RoutineSchedule;
    timeZone: RoutineTimeZone;
  }[];
  nowMs: number;
}): {
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  nextRunAt: number;
  counts: { on: number; runsWithinDay: number };
} | null {
  const read = readRoutineSchedule(input.draft.schedule, input.draft.timeZone);
  if ("problem" in read) return null;
  const next = nextRunAt(read.schedule, read.timeZone, input.nowMs);
  if (next === null) return null;
  return {
    ...read,
    nextRunAt: next,
    counts: routineCounts(
      [...input.routines, { state: "on", ...read }],
      input.nowMs,
    ),
  };
}
