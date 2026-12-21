import type {
  LaunchRecord,
  ListLaunchRecordsQuery,
  ListLaunchRecordsResponse,
  SecurityLevel,
  WorkerRuntime,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  wouldAllow,
} from "../access-control/index.ts";
import { imageIdentity } from "../scheduler/worker-images.ts";
import { egressRecordsOf } from "./egress-denial-read.ts";

/** A launch a worker took up, as stored. */
export type StoredLaunchRecord = Omit<
  LaunchRecord,
  "level" | "image_digest"
> & {
  runtime: WorkerRuntime;
  image: string;
};

export interface LaunchRecordReadStore {
  /** The agent of the session's release; null for a session without one. */
  sessionAgent(sessionId: string): Promise<string | null>;
  /** Newest first. */
  listOfSession(input: {
    sessionId: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: StoredLaunchRecord[]; nextCursor: string | null }>;
}

/** The level a worker in this runtime runs at, whatever its agent asked for. */
export const levelOfRuntime = (runtime: WorkerRuntime): SecurityLevel =>
  runtime === "default" ? "reduced" : runtime;

/**
 * How a session's workers were launched. Only whoever may read the session at
 * all, and of them only the workspace's admins and the agent's admins.
 */
export function createLaunchRecordReadService(deps: {
  authorization: AuthorizationPolicy;
  store: LaunchRecordReadStore;
}) {
  const { authorization, store } = deps;
  return {
    async listSessionLaunchRecords(
      caller: Caller,
      sessionId: string,
      query: ListLaunchRecordsQuery,
    ): Promise<ListLaunchRecordsResponse> {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      await requirePermitted(
        authorization,
        caller,
        "launch_record.read",
        egressRecordsOf(caller, await store.sessionAgent(sessionId)),
      );
      const page = await store.listOfSession({
        sessionId,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      return {
        items: page.items.map(({ runtime, image, ...item }) => ({
          ...item,
          level: levelOfRuntime(runtime),
          image_digest: imageIdentity(image),
        })),
        next_cursor: page.nextCursor,
      };
    },
  };
}

/**
 * For a session's detail: whether its reader may read the launch records.
 * Asked without a record, as the screen asks with every read of the detail.
 */
export async function launchRecordsAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  session: { readonly agent?: { readonly id: string } | null },
) {
  return {
    launch_records_readable: await wouldAllow(
      authorization,
      caller,
      "launch_record.read",
      egressRecordsOf(caller, session.agent?.id ?? null),
    ),
  };
}

export type LaunchRecordReadService = ReturnType<
  typeof createLaunchRecordReadService
>;
