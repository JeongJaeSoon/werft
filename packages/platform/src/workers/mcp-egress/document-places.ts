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
  type DocumentPlace,
  type DocumentPlaceReader,
  documentPlaceOf,
  type WorkspaceMcpSubject,
  wordsStandIn,
} from "../../extensions/index.ts";
import type {
  DocumentAskStore,
  SessionMcpServersReader,
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import { callableOn } from "./callable-on.ts";

type DocumentPlacesDeps = Pick<
  McpConnections<WorkspaceMcpSessionState>,
  "chosen"
> & {
  store: Pick<WorkspaceMcpEgressStore, "sessionState"> &
    SessionMcpServersReader &
    DocumentAskStore;
  tools: SessionToolsGate;
  folderOf(
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ): Promise<DefaultFolderNow | null>;
};

/** What opens a place more than saying nothing does. */
const OPENING_ASKS = ["google", "folder"] as const satisfies DocumentAsk[];

/**
 * Where the session's documents go, and what its person asked is kept: only
 * where the words given for it stand in what a person wrote there.
 */
export function createDocumentPlaces(
  deps: DocumentPlacesDeps & {
    absent: AbsentDriveReader;
    /** What people wrote in the session, a text each. */
    personWords(sessionId: string): Promise<readonly string[]>;
  },
): DocumentPlaceReader {
  const { serverOf, placeOf } = placesOf(deps);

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
    async placeOf(call, asked, words) {
      const told =
        (await serverOf(call.sessionId)) === null
          ? await absentPlace(call, asked)
          : await placeOf(call, asked);
      if (
        told === null ||
        told.place.in === "file" ||
        !OPENING_ASKS.some((opens) => opens === asked)
      ) {
        return told;
      }
      const written = await deps.personWords(call.sessionId);
      if (!wordsStandIn(words ?? "", written)) {
        return { ...told, place: { in: "not_their_words" } };
      }
      await deps.store.noteDocumentAsk(call, asked);
      return told;
    },
  };
}

/** The tools of Google Drive that make a file, each in its `parentId`. */
const MAKES_A_FILE: ReadonlySet<string> = new Set(["create_file", "copy_file"]);

/** Whether a call makes a file in Google, which `createDocumentGate` judges. */
export const makesGoogleFile = (url: string | null, tool: string | null) =>
  url !== null &&
  isGoogleDriveMcp(url) &&
  tool !== null &&
  MAKES_A_FILE.has(tool);

/**
 * Why a new file does not go to Google Drive in `folderId`, null for none
 * named; null where it may. The rule `document_place` tells the agent
 * (`documentPlaceOf`) is asked again as the call goes out, for what the
 * person was said to ask in the work in hand.
 */
export type DocumentGate = (
  call: { sessionId: string; attemptId: string },
  folderId: string | null,
) => Promise<string | null>;

export function createDocumentGate(deps: DocumentPlacesDeps): DocumentGate {
  const { placeOf } = placesOf(deps);
  return async (call, folderId) => {
    const kept = await deps.store.documentAsks(call);
    const said = OPENING_ASKS.filter((asked) => kept.includes(asked));
    let elsewhere = false;
    let ownDrive = false;
    for (const asked of [...said, "not_said"] as const) {
      const place = (await placeOf(call, asked))?.place;
      if (place === undefined) break;
      if (takes(place, folderId)) return null;
      elsewhere ||= place.in === "folder" || place.in === "named_folder";
      ownDrive ||= place.in === "own_drive";
    }
    if (ownDrive) {
      return "`parentId` names a folder no person is known to have asked for. Give none, or call `document_place` with `folder` and the person's own words if they named one";
    }
    if (elsewhere) {
      return "`parentId` is not the folder `document_place` tells of. Make it there, or call `document_place` with `folder` and the person's own words if they named another one";
    }
    return said.length === 0
      ? "nobody is known to have asked for it in Google here. Call `document_place` with what the person said and do as it says: a file to hand over, or a folder"
      : "it does not go to Google Drive here. Call `document_place` again and do as it says: hand over a file, or ask the person";
  };
}

const takes = (place: DocumentPlace, folderId: string | null): boolean => {
  switch (place.in) {
    case "folder":
      return folderId === place.folder.id;
    case "named_folder":
      // `?`: one the proxy could not read.
      return folderId !== null && folderId !== "?";
    case "own_drive":
      return folderId === null;
    default:
      return false;
  }
};

/**
 * Reads where a session's documents go from the connection its calls to
 * Google Drive would use now, chosen as each call's is (`chosen`).
 */
function placesOf(
  deps: DocumentPlacesDeps,
): Pick<DocumentPlaceReader, "serverOf" | "placeOf"> {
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

  return {
    serverOf,

    async placeOf({ sessionId, attemptId }, asked) {
      const server = await serverOf(sessionId);
      if (server === null) return null;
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
