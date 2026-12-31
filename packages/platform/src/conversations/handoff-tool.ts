import type {
  ConversationHandoffToolResponse,
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
} from "@werft-ai/contracts";
import { checkedAside } from "@werft-ai/system";
import type { EveryTurnToolName, WerftMcpTool } from "../extensions/index.ts";
import {
  ASKED_IN_TASK,
  type GivingDeps,
  type GivingToolName,
  givingTools,
  type HandingTurn,
  type ShownHandoff,
  showsOthersWork,
  toldCovers,
} from "../handoffs/index.ts";
import type {
  GivingTurn,
  HandoffCallStore,
} from "../handoffs/ports/handoff-calls.ts";
import type { HandoffConfirmationStore } from "../handoffs/ports/handoff-confirmations.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import type { ToldChannels } from "../sessions/ports/session-unit-of-work.ts";
import { maskSecrets } from "../text-checks.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import type { TurnChannelSharingNow } from "./conversation-repository-reads.ts";
import type { ConversationHandingStore } from "./ports/conversation-handing-store.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import { sourceSetOf, TURN_READ_TOO_MUCH } from "./source-sets.ts";
import type { CarriedAuthors } from "./text-authors.ts";

export type ConversationHandoffToolOutcome =
  | ConversationHandoffToolResponse
  | { outcome: "unknown_turn" | "not_holder" | "lease_expired" };

type Call = { turn: ConversationToolTurn; requestId: string };

/**
 * The tools a conversation's turn hands work to other agents with, and the
 * `others` a session has too, as the control host answers them: the turn is
 * the one its lease names, and all it is judged by is the server's.
 */
export function createConversationHandoffTools(deps: {
  turns: Pick<
    ConversationReadToolStore,
    "admit" | "addDirectSources" | "readTooMuch"
  >;
  others?: readonly WerftMcpTool<Call>[];
  handing: ConversationHandingStore;
  handoffs: GivingDeps["store"] &
    Pick<HandoffCallStore, "givenBy" | "toldOf"> &
    Pick<HandoffConfirmationStore, "readOwnAccounts">;
  agents: GivingDeps["agents"];
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  /** What the turn read of other channels, judged as it stands now. */
  channelReads: Pick<ChannelReadGate, "standing">;
  /** What Slack says now of who wrote the posts the turn read. */
  carriedAuthors: CarriedAuthors;
  checked?: GivingDeps["checked"];
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  const toldOf = async (turnId: ConversationTurnId) => {
    const { open, elsewhere, channels } =
      await deps.channelReads.standing(turnId);
    const told: ToldChannels | null = elsewhere ? { channels } : null;
    return { open, told };
  };

  async function readersOf(
    turn: ConversationToolTurn,
  ): Promise<HandingTurn["readers"]> {
    if (turn.place.kind === "dm") return "company";
    const sharing = await deps.sharingOf(turn, "hand_off");
    if (sharing === "internal") return "company";
    return sharing === "external" ? "shared" : "unknown";
  }

  async function givingTurn({ turn }: Call): Promise<GivingTurn | null> {
    const { turnId, workspaceId, agentId, conversationId, topicId } = turn;
    const handing = await deps.handing.handingTurn(turnId);
    if (handing === null) return null;
    const { asker, sources, sourceTs, personWroteAt, shareScope } = handing;
    const reads = await toldOf(turnId);
    const standings = await deps
      .carriedAuthors({ workspaceId, agentId }, sources)
      .catch(() => []);
    return {
      workspaceId,
      agentId,
      giver: {
        at: "conversation",
        conversationId,
        topicId,
        turnId,
        earlierTurnIds: handing.earlierTurnIds,
        // A turn of no such post hands nothing on: only an answer goes out.
        sourceTs: sourceTs ?? "",
        shareScope,
        sources,
        textAuthors: [
          ...(await deps.handing.textAuthors({
            workspaceId,
            sources,
            standings,
          })),
          ...handing.toldAuthors,
        ],
      },
      facts: {
        handed: false,
        assistant: handing.assistant,
        begunByPerson: handing.begunByPerson,
        personLinked: handing.personLinked,
        wokenBy: handing.wokenBy,
        place: handing.place,
        readers: await readersOf(turn),
        readsOpen: reads.open,
      },
      asker,
      personWroteAt,
      toldChannels: reads.told,
    };
  }

  const tools = givingTools<Call>(
    {
      store: deps.handoffs,
      agents: deps.agents,
      ...(deps.checked && { checked: deps.checked }),
    },
    {
      turnOf: givingTurn,
      async givenBy({ turn }, id) {
        const given = await deps.handoffs.givenBy(
          { topicId: turn.topicId },
          id,
        );
        const { open, told } = await toldOf(turn.turnId);
        const wordWithheld =
          showsOthersWork(given, id) && (await readersOf(turn)) !== "company";
        // This turn keeps no read of a channel an earlier one read there.
        const shown = given.map(
          (one): ShownHandoff => ({
            ...one,
            ...(wordWithheld && { wordWithheld }),
            ...(one.toldChannels !== null &&
              !(open && toldCovers(told, one.toldChannels)) && {
                withheld: true,
              }),
          }),
        );
        const read = shown.flatMap((one) =>
          one.withheld
            ? []
            : [
                ...(one.title === null ? [] : [one.titleSources]),
                ...(id !== undefined && !one.wordWithheld && one.word?.told
                  ? [one.word.sources]
                  : []),
              ],
        );
        const keys = read.flatMap((sources) => {
          const { direct, inherited } = sourceSetOf(sources);
          return [...direct, ...inherited];
        });
        const kept = await deps.turns.addDirectSources(turn.turnId, keys, []);
        if (!kept) return null;
        if (!wordWithheld && showsOthersWork(given, id)) {
          await deps.handoffs.toldOf(
            { turnId: turn.turnId },
            shown.flatMap((one) => (one.withheld ? [] : [one.id])),
          );
        }
        return shown;
      },
      requestIdOf: ({ requestId }) => requestId,
      holds: async ({ turn: { place, topicId } }) =>
        place.kind === "dm" && (await deps.handoffs.readOwnAccounts(topicId))
          ? ASKED_IN_TASK
          : null,
    },
  );
  const byName = new Map(
    [...Object.values(tools), ...(deps.others ?? [])].map(
      (tool): [string, WerftMcpTool<Call>] => [tool.name, tool],
    ),
  );

  return {
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        tool: string;
        args: Record<string, unknown>;
        requestId: string;
      } & ConversationRuntimeTokenCaller,
    ): Promise<ConversationHandoffToolOutcome> {
      const { args, requestId, tool: name, ...lease } = request;
      const tool = byName.get(name);
      if (tool === undefined) {
        return { outcome: "refused", reason: "tool_not_allowed" };
      }
      const admitted = await deps.turns.admit({
        ...lease,
        tool: tool.name as GivingToolName | EveryTurnToolName,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
          return { outcome: "refused", reason: "tool_call_limit" };
        case "thread_read_limit":
          throw new Error("A handoff tool is not a thread read");
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      if (turn.introduction || turn.channelReport) {
        return { outcome: "refused", reason: "tool_not_allowed" };
      }
      const answered = await tool.call(args, { turn, requestId });
      const said = answered.content.map(({ text }) => text);
      if (await deps.turns.readTooMuch(turn.turnId)) {
        said.push(TURN_READ_TOO_MUCH);
      }
      return {
        outcome: "answered",
        // The net a session's call passes under in the built-in server.
        text: await checkedAside(() => maskSecrets(said.join("\n"))),
        is_error: answered.isError === true,
      };
    },
  };
}
export type ConversationHandoffTools = ReturnType<
  typeof createConversationHandoffTools
>;
