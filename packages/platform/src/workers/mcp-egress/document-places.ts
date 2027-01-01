import { isGoogleDriveMcp } from "@werft-ai/contracts";
import {
  attemptRequesterRefusal,
  type McpConnections,
  type SessionToolsGate,
  type UsedMcpConnection,
} from "../../access-control/index.ts";
import {
  type AbsentDriveReader,
  type DefaultFolderNow,
  type DocumentAccount,
  type DocumentAsk,
  type DocumentPlaceReader,
  documentPlaceOf,
  type WorkspaceMcpSubject,
} from "../../extensions/index.ts";
import type {
  SessionMcpServersReader,
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import { callableOn } from "./workspace-mcp-egress.ts";

/**
 * Reads where a session's documents go from the connection its calls to
 * Google Drive would use now, chosen as each call's is (`chosen`).
 */
export function createDocumentPlaces(
  deps: Pick<McpConnections<WorkspaceMcpSessionState>, "chosen"> & {
    store: Pick<WorkspaceMcpEgressStore, "sessionState"> &
      SessionMcpServersReader;
    tools: SessionToolsGate;
    absent: AbsentDriveReader;
    folderOf(
      workspaceId: string,
      serverId: string,
      subject: WorkspaceMcpSubject,
    ): Promise<DefaultFolderNow | null>;
  },
): DocumentPlaceReader {
  const serverOf = async (sessionId: string) =>
    (await deps.store.sessionServers(sessionId)).find(({ url }) =>
      isGoogleDriveMcp(url),
    )?.name ?? null;

  /** The account, and the connection its folder is kept with. */
  async function accountOf(
    server: string,
    state: WorkspaceMcpSessionState,
    shared: boolean,
  ): Promise<[DocumentAccount, UsedMcpConnection | null]> {
    if (
      !state.available ||
      attemptRequesterRefusal(state, { connecting: false }) !== null
    ) {
      return [{ state: "none" }, null];
    }
    // Another account would do for a call; a document is to be the person's.
    if (!shared && state.ownAccountUnused?.reason === "sign_in_again") {
      return [{ state: "sign_in_again", owner: "person" }, null];
    }
    const used = await deps.chosen(state, shared);
    if (used === null) return [{ state: "none" }, null];
    const owner = used.owner === "user" ? "person" : used.owner;
    return [
      used.state === "needs_reauth"
        ? { state: "sign_in_again", owner }
        : {
            state: "ready",
            owner,
            makes: callableOn(state, used).tools.includes(
              `mcp__${server}__create_file`,
            ),
          },
      used,
    ];
  }

  /** For a session that carries no Drive: a file, and what Drive lacks. */
  async function absentPlace(
    call: { sessionId: string; attemptId: string },
    asked: DocumentAsk,
  ) {
    const found = await deps.absent.absentDrive(call);
    if (found === null) return null;
    const { refused } = await deps.tools(call);
    return {
      server: found.server,
      named: false,
      place: documentPlaceOf({
        asked,
        everyoneReads: false,
        unattended: false,
        uploads: !found.ofAssistant,
        account: refused === null ? found.account : { state: "off_here" },
        folder: null,
      }),
    };
  }

  return {
    serverOf,
    driveOn: deps.absent.driveOn,

    async placeOf({ sessionId, attemptId }, asked) {
      const server = await serverOf(sessionId);
      if (server === null) return absentPlace({ sessionId, attemptId }, asked);
      const tools = await deps.tools({ sessionId });
      const state = await deps.store.sessionState({
        sessionId,
        attemptId,
        server,
      });
      if (state === null) return null;
      const shared = tools.refused !== null || tools.shared;
      const everyoneReads =
        !shared &&
        state.answersIn.length > 0 &&
        state.answersIn.every((kind) => kind === "public_channel");
      const [account, used] =
        tools.refused === null
          ? await accountOf(server, state, shared)
          : [{ state: "off_here" } as const, null];
      const folder =
        used === null ||
        used.owner === "user" ||
        state.ofAssistant === true ||
        asked === "file" ||
        asked === "folder" ||
        (asked === "not_said" && !everyoneReads)
          ? null
          : await deps.folderOf(
              state.workspaceId,
              state.serverId,
              used.subject,
            );
      return {
        server,
        named: !shared,
        place: documentPlaceOf({
          asked,
          everyoneReads,
          unattended: state.routine !== null,
          uploads: state.ofAssistant !== true,
          account,
          folder,
        }),
      };
    },
  };
}
