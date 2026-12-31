import {
  isGoogleDriveMcp,
  type McpAccountFolders,
  type McpConnectionImpact,
  mcpBrandOf,
  type PutMcpServiceAccountRequest,
} from "@werft-ai/contracts";
import {
  type Caller,
  NOT_FOUND,
  SessionServiceError,
} from "../../access-control/index.ts";
import type {
  ListedWorkspaceMcpTool,
  ManagerCheck,
  WorkspaceMcpCredential,
  WorkspaceMcpImpactStore,
  WorkspaceMcpListedTools,
  WorkspaceMcpOAuthPin,
  WorkspaceMcpRecordNetwork,
  WorkspaceMcpRevocation,
  WorkspaceMcpServerRecord,
  WorkspaceMcpStore,
  WorkspaceMcpSubject,
} from "../ports/workspace-mcp-store.ts";
import { googleDriveAccount, googleDriveFolders } from "./google-drive.ts";
import {
  CONNECTION_CHANGED,
  LAYER_OFF,
  notDone,
  refused,
  remoteCall,
} from "./refusals.ts";
import { listTools, type WorkspaceMcpRemoteDeps } from "./remote.ts";
import { serverIcon } from "./server-icon.ts";
import {
  serviceAccountKeyOf,
  serviceAccountTokens,
} from "./service-account.ts";

type Address = { url: string; network: WorkspaceMcpRecordNetwork };

/** What a call goes with; null for a server that takes no credential. */
export const tokenOf = (credential: WorkspaceMcpCredential): string | null =>
  credential.kind === "none"
    ? null
    : credential.kind === "bearer"
      ? credential.token
      : credential.accessToken;

/** The tools last read for the connection `record` was read with. */
const listedBefore = ({
  connection,
  tools,
  toolsReadOnly,
}: WorkspaceMcpServerRecord): readonly ListedWorkspaceMcpTool[] =>
  // The workspace's own names no kind of sign-in, and its list is the row's.
  connection.authKind === null
    ? tools.map((tool) => ({
        ...tool,
        readOnly: toolsReadOnly.includes(tool.name),
      }))
    : (connection.toolList?.tools ?? []);

/**
 * The steps that ask a server as the account a connection stands for. Who may
 * take them is the caller's to judge first.
 */
export function createMcpAccountSteps(deps: {
  store: WorkspaceMcpStore;
  impact: WorkspaceMcpImpactStore | undefined;
  remoteFor: (server: Address) => WorkspaceMcpRemoteDeps;
  credentialFor: (
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ) => Promise<WorkspaceMcpCredential | null>;
  /** The server, refused while it is not checked in this installation. */
  existingChecked: (
    caller: Caller,
    serverId: string,
    subject?: WorkspaceMcpSubject,
  ) => Promise<WorkspaceMcpServerRecord>;
  oauthOf: (record: WorkspaceMcpServerRecord) => WorkspaceMcpOAuthPin;
  revokeDropped: (
    revocations: readonly (WorkspaceMcpRevocation | null)[],
    server: WorkspaceMcpServerRecord,
  ) => Promise<void>;
  now: () => Date;
}) {
  const { store, remoteFor, existingChecked, now } = deps;

  /** The access token of a connection that stands, for a request of its own. */
  async function connectedToken(
    record: WorkspaceMcpServerRecord,
    subject: WorkspaceMcpSubject,
  ): Promise<string | null> {
    const credential = await remoteCall(() =>
      deps.credentialFor(record.workspaceId, record.id, subject),
    );
    if (credential === null) {
      throw new SessionServiceError(
        "BAD_REQUEST",
        "The server is not connected",
        undefined,
        { reason_code: "not_connected" },
      );
    }
    return tokenOf(credential);
  }

  return {
    connectedToken,

    /**
     * The server's tools as it lists them now, `at` the address and network
     * judged for it. The icon it names is kept on the way; one that cannot be
     * had leaves the read as it is.
     */
    async listedNow(
      record: WorkspaceMcpServerRecord,
      { token, at = record }: { token: string | null; at?: Address },
    ): Promise<Omit<WorkspaceMcpListedTools, "readAt">> {
      const remote = remoteFor(at);
      const { icons = [], ...list } = await listTools(remote, {
        url: at.url,
        serverName: record.name,
        before: listedBefore(record),
        token,
        now,
      });
      if (mcpBrandOf(at.url) === null) {
        const icon = await serverIcon(remote, { url: at.url, icons });
        if (icon || (icon === null && record.iconVersion !== null)) {
          await store.saveIcon(record.workspaceId, record.id, icon);
        }
      }
      return list;
    },

    /**
     * Connects with a service account's key: only to the server whose sign-in
     * takes one, and only once a call with it was carried out.
     */
    async saveServiceAccount(
      caller: Caller,
      serverId: string,
      body: PutMcpServiceAccountRequest,
      { check, subject }: { check: ManagerCheck; subject: WorkspaceMcpSubject },
    ): Promise<WorkspaceMcpServerRecord> {
      const server = await existingChecked(caller, serverId);
      const pin = deps.oauthOf(server);
      const { url } = server;
      if (!isGoogleDriveMcp(url)) {
        throw refused(
          "service_account_unsupported",
          "This server does not take a service account's key",
        );
      }
      if (!server.connectionLayers.includes(subject.kind)) {
        throw LAYER_OFF(subject);
      }
      const key = serviceAccountKeyOf(body.key);
      if (key === null) {
        throw refused(
          "service_account_key_invalid",
          "The file is not a service account's JSON key",
        );
      }
      const remote = remoteFor(server);
      const tokens = await remoteCall(async () => {
        const got = await serviceAccountTokens(remote, {
          pin,
          key,
          now: now(),
        });
        const { accessToken: token } = got;
        await googleDriveAccount(remote, { url, token });
        return got;
      });
      const result = await store.setServiceAccount({
        ...check,
        subject,
        workspaceId: caller.ownerId,
        serverId,
        key,
        tokens,
      });
      if (result.outcome === "layer_off") throw LAYER_OFF(subject);
      if (result.outcome === "not_oauth") throw CONNECTION_CHANGED();
      if (result.outcome !== "saved") throw notDone(result.outcome);
      // The sign-in it replaced, after the commit.
      await deps.revokeDropped([result.revocation], result.record);
      return result.record;
    },

    /** The folders the connected account sees now. */
    async foldersOf(
      caller: Caller,
      serverId: string,
      subject: WorkspaceMcpSubject,
    ): Promise<McpAccountFolders> {
      const record = await existingChecked(caller, serverId, subject);
      const token = await connectedToken(record, subject);
      const { url } = record;
      if (token === null || !isGoogleDriveMcp(url)) {
        throw refused("folders_unsupported", "This server has no folders");
      }
      return remoteCall(() =>
        googleDriveFolders(remoteFor(record), { url, token }),
      );
    },

    async impactOf(
      caller: Caller,
      serverId: string,
      subject: Parameters<WorkspaceMcpImpactStore["impactOf"]>[2],
    ): Promise<McpConnectionImpact> {
      const impact = await deps.impact?.impactOf(
        caller.ownerId,
        serverId,
        subject,
      );
      if (!impact) throw NOT_FOUND();
      return impact;
    },
  };
}
