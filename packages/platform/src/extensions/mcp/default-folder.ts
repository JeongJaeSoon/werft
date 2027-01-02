import {
  isGoogleDriveMcp,
  type McpAccountFolders,
  type McpDefaultFolder,
  type McpFolderList,
  type PutMcpDefaultFolderRequest,
  type PutMcpDefaultFolderResponse,
} from "@werft-ai/contracts";
import type { Caller } from "../../access-control/index.ts";
import type {
  ManagerCheck,
  WorkspaceMcpServerRecord,
  WorkspaceMcpSubject,
} from "../ports/workspace-mcp-store.ts";
import { type createMcpAccountSteps, tokenOf } from "./account-steps.ts";
import type { DefaultFolderNow } from "./document-place.ts";
import { googleFolder, googleFolderChoices } from "./google-drive.ts";
import {
  CONNECTION_CHANGED,
  notDone,
  refused,
  remoteCall,
  SAVED_SINCE,
} from "./refusals.ts";
import { WorkspaceMcpRemoteError } from "./remote.ts";

type Writer = { check: ManagerCheck; subject: WorkspaceMcpSubject };
type Deps = Pick<
  Parameters<typeof createMcpAccountSteps>[0],
  "store" | "remoteFor" | "credentialFor" | "existingChecked" | "now"
> &
  Pick<
    ReturnType<typeof createMcpAccountSteps>,
    "connectedToken" | "foldersOf"
  > & {
    /** Whoever manages the workspace's account, and the agent's. */
    workspaceWriter: (caller: Caller) => Promise<Writer>;
    agentWriter: (caller: Caller, agentId: string) => Promise<Writer>;
  };

/** The folder an account keeps, while Google says nothing of it. */
const unread = ({
  id,
  name,
}: {
  id: string;
  name: string;
}): DefaultFolderNow => ({
  folder: { id, name, shared_drive: null, writable: null, readers: null },
  outside: null,
});

/** Its person's address; a service account's tells nothing of the company. */
const emailOf = ({ connection: { account } }: WorkspaceMcpServerRecord) =>
  account === null || account.service ? null : account.email;

/**
 * The folders of a connected Google Drive account, and the one its new files
 * go to. Each is read and set by whoever manages that account, and by no one
 * else.
 */
export function createFolderMethods(deps: Deps) {
  const { store, existingChecked, connectedToken, now } = deps;
  const { workspaceWriter, agentWriter, foldersOf } = deps;

  async function connected(
    caller: Caller,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ) {
    const record = await existingChecked(caller, serverId, subject);
    const token = await connectedToken(record, subject);
    if (token === null || !isGoogleDriveMcp(record.url)) {
      throw refused("folders_unsupported", "This server has no folders");
    }
    return { record, asked: { url: record.url, token, now: now() } };
  }

  /** The folder `record`'s connection keeps, as Google describes it now. */
  async function described(
    record: WorkspaceMcpServerRecord,
    subject: WorkspaceMcpSubject,
  ): Promise<DefaultFolderNow | null> {
    const kept = record.connection.defaultFolder;
    if (kept === null || !isGoogleDriveMcp(record.url)) return null;
    let token: string | null = null;
    try {
      const credential = await deps.credentialFor(
        record.workspaceId,
        record.id,
        subject,
      );
      token = credential === null ? null : tokenOf(credential);
    } catch (error) {
      if (!(error instanceof WorkspaceMcpRemoteError)) throw error;
    }
    const found =
      token === null
        ? null
        : await googleFolder(deps.remoteFor(record), {
            url: record.url,
            token,
            id: kept.id,
            email: emailOf(record),
            now: now(),
          });
    return found ?? unread(kept);
  }

  async function choices(
    caller: Caller,
    serverId: string,
    { subject }: Writer,
    named = "",
  ): Promise<McpFolderList> {
    const { record, asked } = await connected(caller, serverId, subject);
    return remoteCall(() =>
      googleFolderChoices(deps.remoteFor(record), { ...asked, named }),
    );
  }

  async function current(
    caller: Caller,
    serverId: string,
    { subject }: Writer,
  ): Promise<McpDefaultFolder> {
    const record = await existingChecked(caller, serverId, subject);
    return { folder: (await described(record, subject))?.folder ?? null };
  }

  async function put(
    caller: Caller,
    serverId: string,
    { check, subject }: Writer,
    {
      folder_id: id,
      expected_folder_id: expectedId,
    }: PutMcpDefaultFolderRequest,
  ): Promise<PutMcpDefaultFolderResponse> {
    const { record, asked } = await connected(caller, serverId, subject);
    const found =
      id === null
        ? null
        : await googleFolder(deps.remoteFor(record), {
            ...asked,
            id,
            email: emailOf(record),
          });
    const folder = found?.folder ?? null;
    if (id !== null && folder === null) {
      throw refused(
        "folder_unread",
        "Google did not say what this folder is, so it was not set",
      );
    }
    if (folder?.writable === false) {
      throw refused(
        "folder_unusable",
        "The connected account cannot make a file in this folder",
      );
    }
    const saved = await store.setDefaultFolder({
      ...check,
      subject,
      workspaceId: caller.ownerId,
      serverId,
      generation: record.connection.generation,
      folder: folder && { id: folder.id, name: folder.name },
      expectedId,
    });
    if (saved.outcome === "stale") throw SAVED_SINCE();
    if (saved.outcome === "reconnected") throw CONNECTION_CHANGED();
    if (saved.outcome !== "saved") throw notDone(saved.outcome);
    return { folder, receipt_id: saved.receiptId };
  }

  return {
    listFolders: async (
      caller: Caller,
      serverId: string,
    ): Promise<McpAccountFolders> =>
      foldersOf(caller, serverId, (await workspaceWriter(caller)).subject),

    listAgentFolders: async (
      caller: Caller,
      agentId: string,
      serverId: string,
    ): Promise<McpAccountFolders> =>
      foldersOf(caller, serverId, (await agentWriter(caller, agentId)).subject),

    folderChoices: async (caller: Caller, serverId: string, named?: string) =>
      choices(caller, serverId, await workspaceWriter(caller), named),

    agentFolderChoices: async (
      caller: Caller,
      agentId: string,
      serverId: string,
      named?: string,
    ) => choices(caller, serverId, await agentWriter(caller, agentId), named),

    getDefaultFolder: async (caller: Caller, serverId: string) =>
      current(caller, serverId, await workspaceWriter(caller)),

    getAgentDefaultFolder: async (
      caller: Caller,
      agentId: string,
      serverId: string,
    ) => current(caller, serverId, await agentWriter(caller, agentId)),

    putDefaultFolder: async (
      caller: Caller,
      serverId: string,
      body: PutMcpDefaultFolderRequest,
    ) => put(caller, serverId, await workspaceWriter(caller), body),

    putAgentDefaultFolder: async (
      caller: Caller,
      agentId: string,
      serverId: string,
      body: PutMcpDefaultFolderRequest,
    ) => put(caller, serverId, await agentWriter(caller, agentId), body),

    /** The folder of the connection a session's calls use; null for none. */
    async folderOf(
      workspaceId: string,
      serverId: string,
      subject: WorkspaceMcpSubject,
    ): Promise<DefaultFolderNow | null> {
      const record = await store.get(workspaceId, serverId, subject);
      return record === null ? null : described(record, subject);
    },

    /** The same as it is kept, with Google asked nothing. */
    async keptFolderOf(
      workspaceId: string,
      serverId: string,
      subject: WorkspaceMcpSubject,
    ): Promise<DefaultFolderNow | null> {
      const record = await store.get(workspaceId, serverId, subject);
      const kept = record?.connection.defaultFolder ?? null;
      return kept && unread(kept);
    },
  };
}
