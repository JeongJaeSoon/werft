import type { AuthorizationPolicy } from "../access-control/index.ts";
import {
  addressReaderOf,
  findWorkTool,
  type WerftMcpCall,
  type WerftMcpPart,
  type WorkFinder,
} from "../extensions/index.ts";
import { type MemoryAudience, UPDATE_NOT_SAVED } from "../memory/index.ts";
import type { SessionPlaceReaders } from "./ports/session-place-readers.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import type {
  StoredWork,
  WorkPlace,
  WorkReadStore,
} from "./ports/work-store.ts";

export type AgentWorkFinder = WorkFinder<WorkPlace, StoredWork>;
export type PrivateChannelReader = Pick<
  AuthorizationPolicy,
  "privateChannelsOf"
>;

/** A person as the console's list of sessions sees for them. */
export async function personViewer(
  authorization: PrivateChannelReader,
  workspaceId: string,
  userId: string,
): Promise<SessionViewer> {
  const found = await authorization.privateChannelsOf?.(
    {
      // The policy reads the person again and holds them to what it finds.
      principal: {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "member",
        scopes: [],
      },
      actor_user_id: userId,
      surface: { kind: "api" },
    },
    workspaceId,
  );
  return {
    userId,
    apiKeyId: null,
    agentIds: found?.agentIds ?? [],
    privateChannels: found?.conversationIds ?? [],
    ...(found?.guest && { guest: found.guest }),
  };
}

/** Whether someone from outside the company reads there, or nobody can tell. */
export const outsidersRead = (audiences: readonly MemoryAudience[]) =>
  audiences.some(({ kind }) => kind === "shared_channel" || kind === "unknown");

/** Who asked, when they alone read what is said there; null otherwise. */
export function aloneThere(
  audiences: readonly MemoryAudience[],
  askers: readonly string[],
): string | null {
  const [asker, ...others] = new Set(askers.map((id) => id.toLowerCase()));
  return asker !== undefined &&
    others.length === 0 &&
    audiences.length > 0 &&
    audiences.every(
      (audience) =>
        audience.kind === "person" && audience.userId.toLowerCase() === asker,
    )
    ? asker
    : null;
}

/**
 * `find_work` in a session: what everyone who reads the session's answers,
 * and whoever asked for its running turn, may see. A run no person asked for
 * is told what all its readers may see, and in a session of one person, none.
 */
export function findWorkPart(deps: {
  finder: AgentWorkFinder;
  reads: Pick<
    WorkReadStore,
    "callingTurn" | "keepForSession" | "updateNotSaved"
  >;
  readers: SessionPlaceReaders;
  authorization: AuthorizationPolicy;
}): WerftMcpPart {
  return {
    tools: [
      findWorkTool<WerftMcpCall, WorkPlace, StoredWork>({
        finder: deps.finder,
        async placeOf(call) {
          await deps.readers.settle({ sessionId: call.sessionId });
          const turn = await deps.reads.callingTurn(call);
          if (turn === null) return null;
          const { workspaceId, agentId, audiences, askers, handed } = turn;
          if (outsidersRead(audiences)) {
            return { readers: "outsiders", here: null };
          }
          return {
            readers: "known",
            place: {
              workspaceId,
              agentId,
              audiences,
              viewers: await Promise.all(
                askers.map((userId) =>
                  personViewer(deps.authorization, workspaceId, userId),
                ),
              ),
              except: call.sessionId,
              handsOnFrom: null,
              addressReader: await addressReaderOf(
                deps.authorization,
                { workspaceId, agentId },
                // The agent that handed the work on reads its answers too.
                handed ? null : aloneThere(audiences, askers),
                call.requestId,
              ),
            },
          };
        },
        keep: (call, _place, works) => deps.reads.keepForSession(call, works),
        memoryNote: async (call) =>
          (await deps.reads.updateNotSaved(call)) ? UPDATE_NOT_SAVED : null,
      }),
    ],
  };
}
