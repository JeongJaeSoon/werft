import type {
  AgentId,
  McpToolsUnread,
  UserId,
  UsingAgent,
  WorkspaceMcpConnectionLayer,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { Photo } from "../../access-control/ports/profile-store.ts";
import type { McpToolListChanges, McpToolsOff } from "../mcp/tool-changes.ts";
import type { InstallationHostsCause } from "./installation-hosts.ts";

/** Whose connection to a server: the workspace's, one agent's or one person's. */
export type WorkspaceMcpSubject =
  | { kind: "workspace" }
  | { kind: "agent"; agentId: AgentId }
  | { kind: "user"; userId: UserId };

export const WORKSPACE_MCP_WORKSPACE: WorkspaceMcpSubject = {
  kind: "workspace",
};

/**
 * Whose connection a write or read is about; absent, the workspace's. A
 * write to the workspace's needs a manager, to a person's that person.
 */
export type WorkspaceMcpSubjectInput = { subject?: WorkspaceMcpSubject };

/** The workspace's own subject, as `workspaceMcpSubjectRef` writes it. */
export const WORKSPACE_MCP_WORKSPACE_REF = "workspace";

/**
 * The subject as `workspace_mcp_connections.subject` and secret owners hold
 * it. A kind this release does not know throws: it names no one's connection,
 * least of all the workspace's.
 */
export function workspaceMcpSubjectRef(subject: WorkspaceMcpSubject): string {
  switch (subject.kind) {
    case "workspace":
      return WORKSPACE_MCP_WORKSPACE_REF;
    case "agent":
      return `agent:${subject.agentId.toLowerCase()}`;
    case "user":
      return `user:${subject.userId.toLowerCase()}`;
    default: {
      const unknown: never = subject;
      throw new Error(
        `not a workspace MCP subject kind: ${String((unknown as { kind?: unknown }).kind)}`,
      );
    }
  }
}

export type WorkspaceMcpAuthKind = "oauth" | "bearer" | "none";
/** How one connection signs in; a server may take either or both. */
export type WorkspaceMcpConnectionAuthKind = "oauth" | "bearer";

const isConnectionAuthKind = (
  kind: string,
): kind is WorkspaceMcpConnectionAuthKind =>
  kind === "oauth" || kind === "bearer";

/**
 * The kinds a server row takes connections with: as stored, else its own
 * kind alone. A kind this release does not know is left out, and a server
 * whose own kind is one takes none here: it is a later release's to change.
 */
export function workspaceMcpAcceptedAuthKinds(
  authKind: string,
  stored: readonly string[] | null,
): WorkspaceMcpConnectionAuthKind[] {
  if (!isConnectionAuthKind(authKind)) return [];
  return (stored ?? [authKind]).filter(isConnectionAuthKind);
}

/**
 * Whether the list last read is the server's whole one, over a connection
 * that still stands: only then is a tool missing from it gone, and not unread.
 */
export const toolListIsWhole = (
  list: {
    toolsReadAt: Date | null;
    toolsIncomplete: WorkspaceMcpToolsIncomplete | null;
  },
  connection: { state: WorkspaceMcpConnectionState },
): boolean =>
  connection.state === "active" &&
  list.toolsReadAt !== null &&
  list.toolsIncomplete === null;

/**
 * The tools whose stored allow the next save of tool words drops, in order:
 * those a `whole` list no longer holds. The one rule for the save and for
 * what a person is told before it.
 */
export function droppedToolAllows(input: {
  listed: ReadonlySet<string>;
  whole: boolean;
  stored: Readonly<Record<string, string>>;
}): string[] {
  if (!input.whole) return [];
  return Object.entries(input.stored)
    .filter(([name, word]) => word === "allow" && !input.listed.has(name))
    .map(([name]) => name)
    .sort();
}

/**
 * What a save of tool words makes of the ones stored. A client is shown the
 * words of listed tools only, so `stale` asks of those and of the ones it
 * says it read. Of the stored words for tools not listed, a block stays and
 * the allows of `droppedToolAllows` go: an allow left there would open the
 * tool if the server listed it again.
 */
export function savedToolWords(input: {
  listed: ReadonlySet<string>;
  whole: boolean;
  stored: Readonly<Record<string, string>>;
  expected: Readonly<Record<string, string>>;
  next: Readonly<Record<string, string>>;
}): { stale: boolean; words: Record<string, string>; dropped: string[] } {
  const { listed, stored, expected, next } = input;
  const wordOf = (words: Readonly<Record<string, string>>, name: string) =>
    Object.hasOwn(words, name) ? words[name] : undefined;
  const dropped = droppedToolAllows(input);
  return {
    dropped,
    stale: [...listed, ...Object.keys(expected)].some(
      (name) => wordOf(stored, name) !== wordOf(expected, name),
    ),
    words: Object.fromEntries(
      [
        ...Object.entries(stored).filter(
          ([name]) => !listed.has(name) && !dropped.includes(name),
        ),
        ...Object.entries(next),
      ].sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  };
}

export type WorkspaceMcpNetwork = "public" | "private";
/**
 * A server's stored judgement: null on a row from before it, `unchecked` on
 * an imported one nothing may use until a manager connects it.
 */
export type WorkspaceMcpRecordNetwork =
  | WorkspaceMcpNetwork
  | "unchecked"
  | null;
/** What a server URL's name resolved to, judged as a model endpoint is. */
export type WorkspaceMcpServerNetwork =
  | { network: WorkspaceMcpNetwork }
  | {
      problem:
        | "address_not_allowed"
        | "unreachable"
        /** A private URL, and the installation's own hosts are not known. */
        | "installation_hosts_unavailable"
        /** A public URL, and the installation's own hosts are not known. */
        | "installation_hosts_pending";
      /** Why they are not known, where something says. */
      cause?: InstallationHostsCause;
    };
export type WorkspaceMcpConnectionState = "none" | "active" | "needs_reauth";
export type WorkspaceMcpReauthReason =
  | "invalid_grant"
  | "invalid_client"
  | "scope_widened"
  | "expired";
export type ClientAuthMethod =
  | "none"
  | "client_secret_post"
  | "client_secret_basic";

export type WorkspaceMcpClient = {
  registration: "dcr" | "manual";
  clientId: string;
  authMethod: ClientAuthMethod;
};

/**
 * What discovery found, pinned at registration: the server's
 * metadata is not followed again, so a server that later turns hostile
 * cannot move the token endpoint.
 */
export type WorkspaceMcpOAuthPin = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  registrationEndpoint: string | null;
  resource: string;
  scope: string | null;
  issParameterSupported: boolean;
  tokenEndpointAuthMethods: string[];
  client: WorkspaceMcpClient | null;
  /**
   * Only on an `unchecked` server: how its address was judged when a manager
   * asked to connect it, until the sign-in finishes.
   */
  checked?: { network: WorkspaceMcpNetwork };
};

export type WorkspaceMcpTool = { name: string; description: string | null };
/** A tool as the server listed it: `readOnly` when it set `readOnlyHint: true`. */
export type ListedWorkspaceMcpTool = WorkspaceMcpTool & { readOnly: boolean };
/** A listed tool with a hint that is not a boolean: sessions read none of the list. */
export type WorkspaceMcpUnlistableTool = {
  tool: string;
  hint: string;
  /** The value as JSON. */
  value: string;
};
/**
 * Why a tool list read stopped before the list's end: `too_large`, what it
 * read passed what a session carries; `unfinished`, it ran out of time.
 */
export type WorkspaceMcpToolsIncomplete = "too_large" | "unfinished";

/** A tool list as one read found it. */
export type WorkspaceMcpListedTools = {
  tools: ListedWorkspaceMcpTool[];
  skipped: number;
  unlistable: WorkspaceMcpUnlistableTool | null;
  incomplete: WorkspaceMcpToolsIncomplete | null;
  readAt: Date;
};

/** An agent's or a person's list, with the connection it was read with. */
export type WorkspaceMcpHeldToolList = Omit<
  WorkspaceMcpListedTools,
  "readAt"
> & {
  /** A person's own that are off, beside the server's; absent for none. */
  off?: McpToolsOff;
  /**
   * The tools on for this account though the server's `toolsOff` names them:
   * they already were when another account was first listed them, or changed.
   */
  on?: readonly string[];
  /**
   * The connection's generation up to which the list is of those who have it
   * now, past a disconnect or another credential. It stays behind where the
   * agent went to another managing team, whose own the account never was.
   */
  kept?: number;
  generation: number;
  /** ISO 8601. */
  readAt: string;
};

/** The account a connection is known by at the server. */
export type WorkspaceMcpAccount = {
  email: string;
  /** Renewed with the account's own key, by no person's sign-in. */
  service: boolean;
};
/** The same as stored, with the connection it was read with. */
export type WorkspaceMcpHeldAccount = WorkspaceMcpAccount & {
  generation: number;
};

export type WorkspaceMcpPerson = { userId: string; displayName: string };

export type WorkspaceMcpConnectionRecord = {
  state: WorkspaceMcpConnectionState;
  /**
   * How an agent's or a person's connection signs in. Null on the
   * workspace's, which signs in with the server's `authKind`, and where
   * there is no connection.
   */
  authKind: WorkspaceMcpConnectionAuthKind | null;
  reauthReason: WorkspaceMcpReauthReason | null;
  generation: number;
  connectedBy: WorkspaceMcpPerson | null;
  connectedAt: Date | null;
  accessExpiresAt: Date | null;
  grantedScope: string | null;
  refreshFailedAt: Date | null;
  /**
   * What the server lists to this connection; null for the workspace's, whose
   * list is the server's, and while it has not been read since connecting.
   */
  toolList: WorkspaceMcpHeldToolList | null;
  /** How the list a session was last given differs from the one read; null for the same. */
  toolsUnread: McpToolsUnread | null;
  /** Null where the server was not asked, or did not say. */
  account: WorkspaceMcpAccount | null;
  /** Where the account's new files go; null for none chosen. */
  defaultFolder: WorkspaceMcpFolder | null;
};

/** A folder as it was named when it was chosen. */
export type WorkspaceMcpFolder = { id: string; name: string };

export type WorkspaceMcpServerRecord = {
  id: string;
  workspaceId: string;
  name: string;
  url: string;
  /**
   * The kinds a connection to it may sign in with, `authKind` among them;
   * empty when it takes no credential or its kind is a later release's.
   */
  acceptedAuthKinds: WorkspaceMcpConnectionAuthKind[];
  /** Whose connections it takes. */
  connectionLayers: WorkspaceMcpConnectionLayer[];
  /**
   * How the workspace's own connection signs in: it moves when that
   * connection is made again with the other kind the server takes. A kind a
   * later release stored reads as itself; nothing here sends with it.
   */
  authKind: WorkspaceMcpAuthKind | (string & {});
  oauth: WorkspaceMcpOAuthPin | null;
  /**
   * What the URL resolved to at registration; null on a row from before,
   * which is judged as a public one.
   */
  network: WorkspaceMcpRecordNetwork;
  tools: WorkspaceMcpTool[];
  /**
   * The tools only agents' own connections are listed, for whoever manages
   * the workspace; empty on a record read for an agent or a person.
   */
  agentTools: ListedWorkspaceMcpTool[];
  /** The tools an agent's own connection is listed now, `agentTools` or not. */
  agentToolsNow: ReadonlySet<string>;
  /**
   * Whether every agent's own connection stands and was read whole: without
   * it a tool in neither list may be unread, and not gone.
   */
  agentToolsWhole: boolean;
  toolsSkipped: number;
  /** Set when the last read stopped before the list's end: no session carries it. */
  toolsIncomplete: WorkspaceMcpToolsIncomplete | null;
  toolsReadAt: Date | null;
  /** From the list last read; null when sessions can read it. */
  toolsUnlistable: WorkspaceMcpUnlistableTool | null;
  /**
   * What a tool no owner chose for gets: `read_only` (the read tools only)
   * or `allow_all`; a value a later release stored reads as itself.
   */
  toolDefault: string;
  /**
   * The tools the server marked read-only when its list was last read;
   * empty when a release that kept no marks read that list.
   */
  toolsReadOnly: string[];
  /** An owner's `allow` or `block` by tool name. */
  toolChoices: Record<string, string>;
  /**
   * The tools found new or changed in the workspace's or an agent's list, off
   * until an owner gives a word for them, whichever list has them by now.
   * None has one in `toolChoices`.
   */
  toolsOff: McpToolsOff;
  /** Whether an agent created from now on starts with the server on. */
  defaultInstall: boolean;
  createdBy: WorkspaceMcpPerson | null;
  createdAt: Date;
  connection: WorkspaceMcpConnectionRecord;
  /** Last four characters of a static token; null when none is stored. */
  bearerLast4: string | null;
  hasClientSecret: boolean;
  /** Which icon of the server's own is stored; null when none is. */
  iconVersion: string | null;
};

/** Tokens as received, already checked. */
export type WorkspaceMcpTokens = {
  accessToken: string;
  /** Null: the server sent none; on a refresh the old one stays. */
  refreshToken: string | null;
  expiresAt: Date | null;
  scope: string | null;
};

/** What a disconnect or a delete took out, to revoke after commit. */
export type WorkspaceMcpRevocation = {
  oauth: WorkspaceMcpOAuthPin;
  token: string;
  hint: "refresh_token" | "access_token";
  clientSecret: string | null;
};

/** What control-host sends a server's calls with, read under no lock. */
export type WorkspaceMcpCredential =
  /** Its calls go with no credential at all. */
  | { kind: "none" }
  | { kind: "bearer"; token: string }
  | {
      kind: "oauth";
      accessToken: string;
      expiresAt: Date | null;
      hasRefreshToken: boolean;
    };

export type WorkspaceMcpFlow = {
  flowId: string;
  stateSha256: Buffer;
  startedByUserId: string;
  expiresAt: Date;
  verifier: string;
  oauth: WorkspaceMcpOAuthPin;
  clientSecret: string | null;
};

/** Under the connection's row lock: the stored refresh material. */
export type WorkspaceMcpRefreshInput = {
  server: WorkspaceMcpServerRecord;
  oauth: WorkspaceMcpOAuthPin;
  refreshToken: string | null;
  accessToken: string | null;
  clientSecret: string | null;
  /** Set where the connection is a service account's. */
  serviceAccountKey: ServiceAccountKey | null;
};

/** What a service account signs its own token requests with. */
export type ServiceAccountKey = {
  email: string;
  keyId: string;
  /** PKCS #8 PEM. */
  privateKey: string;
};

/** What a refresh decided, stored in the same transaction. */
export type WorkspaceMcpRefreshDecision =
  | { kind: "keep" }
  | { kind: "store"; tokens: WorkspaceMcpTokens; grantedScope: string | null }
  | { kind: "reauth"; reason: WorkspaceMcpReauthReason; dropClient: boolean }
  | { kind: "backoff" };

export type ManagerCheck = { principal: Principal; actorUserId: string };

export type CreateWorkspaceMcpServerResult =
  | { outcome: "created"; record: WorkspaceMcpServerRecord }
  | { outcome: "name_taken" | "actor_inactive" };

export interface WorkspaceMcpServerStore {
  /** The servers with `subject`'s connection (absent, the workspace's). */
  list(
    workspaceId: string,
    subject?: WorkspaceMcpSubject,
  ): Promise<WorkspaceMcpServerRecord[]>;
  /**
   * By server id, the agents it is on for and whose names `userId` may see.
   */
  agentsUsing(
    workspaceId: string,
    userId: string,
  ): Promise<ReadonlyMap<string, UsingAgent[]>>;
  get(
    workspaceId: string,
    serverId: string,
    subject?: WorkspaceMcpSubject,
  ): Promise<WorkspaceMcpServerRecord | null>;
  create(
    input: ManagerCheck & {
      workspaceId: string;
      id: string;
      name: string;
      url: string;
      authKind: WorkspaceMcpAuthKind;
      /** Left out or null: `authKind` alone. Else it names `authKind` too. */
      acceptedAuthKinds?: readonly WorkspaceMcpConnectionAuthKind[] | null;
      /** Left out: all three. */
      connectionLayers?: readonly WorkspaceMcpConnectionLayer[] | undefined;
      /** `private` only once the manager acknowledged it. */
      network: WorkspaceMcpNetwork;
      oauth: WorkspaceMcpOAuthPin | null;
      bearerToken: string | null;
    },
  ): Promise<CreateWorkspaceMcpServerResult>;
  /** Drops the row, its connection and every secret of it. */
  delete(
    input: ManagerCheck & { workspaceId: string; serverId: string },
  ): Promise<
    | { outcome: "deleted"; revocation: WorkspaceMcpRevocation | null }
    | { outcome: "not_found" | "actor_inactive" }
  >;
  setBearerToken(
    input: ManagerCheck &
      WorkspaceMcpSubjectInput & {
        workspaceId: string;
        serverId: string;
        token: string;
      },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        /** What an OAuth sign-in it replaced held, to revoke after commit. */
        revocation: WorkspaceMcpRevocation | null;
      }
    | {
        outcome:
          | "not_found"
          | "actor_inactive"
          | "not_bearer"
          | "no_credential"
          | "layer_off";
      }
  >;
  /**
   * Stores the tool list `subject`'s connection was given at `generation`,
   * if the actor may still write that connection and it is still that one
   * and active (`stale` otherwise). The workspace's is the server's list,
   * another subject's its own. With `check` null, a list the installation
   * read by itself: for an agent's connection only.
   *
   * `changes` is how it differs from the list before, with a receipt when it
   * does; null on a first read. A list before of the team an agent had then is
   * not named: everything is `added`. What the change turns off is
   * `mcpToolsOffAfter`'s to say. One not read to its end leaves a whole one
   * before it as it was (`unfinished`).
   */
  saveTools(
    input: WorkspaceMcpListedTools & {
      check: ManagerCheck | null;
      subject: WorkspaceMcpSubject;
      workspaceId: string;
      serverId: string;
      generation: number;
    },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        changes: McpToolListChanges | "unfinished" | null;
      }
    | { outcome: "not_found" | "actor_inactive" | "stale" }
  >;
  /**
   * Turns on tools that are off in a person's own list, by that person, with
   * a receipt of how many. One that is not off there is `tool_unknown`; one
   * the workspace's rules would block still is `tool_blocked`.
   */
  turnOnOwnTools(
    input: ManagerCheck & {
      subject: Extract<WorkspaceMcpSubject, { kind: "user" }>;
      workspaceId: string;
      serverId: string;
      tools: readonly string[];
    },
  ): Promise<
    | { outcome: "saved"; record: WorkspaceMcpServerRecord }
    | { outcome: "tool_unknown" | "tool_blocked"; tool: string }
    | { outcome: "not_found" | "actor_inactive" }
  >;
  /** The ids of the servers that some agent the person may use has on. */
  serversOnForPerson(
    workspaceId: string,
    userId: string,
  ): Promise<ReadonlySet<string>>;
  /**
   * The active agents' connections whose tools were not read since they were
   * made. A person's is never among them: theirs is read when they ask.
   */
  agentListsUnread(): Promise<
    ReadonlyArray<{ workspaceId: string; serverId: string; agentId: AgentId }>
  >;
  /**
   * Keeps the OAuth metadata of an `unchecked` server a manager asked to
   * connect, with the judgement of its address. The server stays unchecked.
   */
  pinCheck(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      /** The address asked, whole: an imported one may lack its query. */
      url: string;
      oauth: WorkspaceMcpOAuthPin;
    },
  ): Promise<
    | { outcome: "pinned"; record: WorkspaceMcpServerRecord }
    | { outcome: "not_found" | "actor_inactive" | "already_checked" }
  >;
  /**
   * Ends an `unchecked` server's check without a sign-in, with a receipt:
   * its network and, when `listed`, the tools read and the workspace's
   * connection that read them.
   */
  finishCheck(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      url: string;
      network: WorkspaceMcpNetwork;
      oauth: WorkspaceMcpOAuthPin | null;
      /** The token the tools were read with; null when none goes with calls. */
      bearerToken: string | null;
      /** Null when the server takes no workspace connection. */
      listed: WorkspaceMcpListedTools | null;
    },
  ): Promise<
    | { outcome: "checked"; record: WorkspaceMcpServerRecord }
    | { outcome: "not_found" | "actor_inactive" | "already_checked" }
  >;
  /**
   * A word for a tool that is off settles it: allowed, it is on. Replaces the
   * server's default and every owner word for a listed tool, as
   * `savedToolWords` says, with a receipt of both before and after and of the
   * allows it dropped; `receiptId` is null when nothing changed. `expected` is what the caller last read: `stale`, and nothing
   * changed, when they are others by now.
   */
  setToolRules(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      toolDefault: "allow_all" | "read_only";
      choices: Record<string, "allow" | "block">;
      expected: {
        toolDefault: "allow_all" | "read_only";
        choices: Record<string, "allow" | "block">;
      };
    },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        receiptId: string | null;
      }
    | { outcome: "tool_unknown"; tool: string }
    | { outcome: "not_found" | "actor_inactive" | "stale" }
  >;
  /**
   * Sets whether an agent created from now on starts with the server on,
   * with a receipt of before and after; `receiptId` is null when nothing
   * changed. Agents that exist are not touched.
   */
  setDefaultInstall(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      defaultInstall: boolean;
    },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        receiptId: string | null;
      }
    | { outcome: "not_found" | "actor_inactive" }
  >;
  /**
   * Sets the kinds the server takes connections with, with a receipt of
   * before and after; `receiptId` is null when nothing changed. A kind taken
   * out disconnects every subject's connection made with it, and only with
   * `acknowledgeDisconnects`: without it nothing changes (`would_disconnect`).
   * Where that was the workspace's own, the server's `authKind` moves to the
   * kind that stays. `oauth` is the metadata to pin when the server starts
   * to take OAuth and holds none (`oauth_unknown` without it).
   *
   * `layers` sets whose connections it takes the same way: those of a layer
   * turned off go, once acknowledged. Either left out stays as it is.
   *
   * `expectedAccepted` and `expectedLayers` are what the caller last read:
   * `stale`, and nothing changed, when they are others by now.
   */
  setAcceptedAuthKinds(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      accepted?: readonly WorkspaceMcpConnectionAuthKind[];
      layers?: readonly WorkspaceMcpConnectionLayer[];
      expectedAccepted?: readonly WorkspaceMcpConnectionAuthKind[];
      expectedLayers?: readonly WorkspaceMcpConnectionLayer[];
      oauth: WorkspaceMcpOAuthPin | null;
      acknowledgeDisconnects: boolean;
    },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        receiptId: string | null;
        disconnected: number;
        /** What the OAuth connections it disconnected held, to revoke after commit. */
        revocations: WorkspaceMcpRevocation[];
      }
    | { outcome: "would_disconnect"; connections: number }
    | {
        outcome:
          | "not_found"
          | "actor_inactive"
          | "stale"
          | "unsupported_kind"
          | "oauth_unknown";
      }
  >;
}

export interface WorkspaceMcpOAuthStore {
  /**
   * Replaces the server's client. The person's tokens were issued to the
   * old one, so they go too and the connection needs a new sign-in.
   */
  setOAuthClient(
    input: ManagerCheck & {
      workspaceId: string;
      serverId: string;
      client: WorkspaceMcpClient;
      clientSecret: string | null;
    },
  ): Promise<
    | { outcome: "saved"; record: WorkspaceMcpServerRecord }
    | { outcome: "not_found" | "actor_inactive" | "not_oauth" }
  >;
  /**
   * Writes the pending flow (and a client DCR just registered), unless the
   * server's client is no longer `expectedClientId`, the one the sign-in
   * was built for: another owner's registration or a hand-made client
   * landed meanwhile (`client_changed`).
   */
  beginFlow(
    input: ManagerCheck &
      WorkspaceMcpSubjectInput & {
        workspaceId: string;
        serverId: string;
        flowId: string;
        stateSha256: Uint8Array;
        expiresAt: Date;
        verifier: string;
        expectedClientId: string | null;
        registered: {
          client: WorkspaceMcpClient;
          clientSecret: string | null;
        } | null;
      },
  ): Promise<
    | { outcome: "started" }
    | {
        outcome:
          | "not_found"
          | "actor_inactive"
          | "client_changed"
          | "not_oauth"
          | "layer_off";
      }
  >;
  readFlow(
    workspaceId: string,
    serverId: string,
    subject?: WorkspaceMcpSubject,
  ): Promise<WorkspaceMcpFlow | null>;
  /**
   * Stores the tokens only if, under the connection's lock, the flow is
   * still this one and unexpired and its starter may still write the
   * subject's connection.
   */
  completeFlow(
    input: ManagerCheck &
      WorkspaceMcpSubjectInput & {
        workspaceId: string;
        serverId: string;
        flowId: string;
        tokens: WorkspaceMcpTokens;
        /** The account the server said the tokens are of, where it was asked. */
        email?: string | null;
        now: Date;
        /** An `unchecked` server's, read with these tokens: ends its check. */
        checked?: {
          network: WorkspaceMcpNetwork;
          listed: WorkspaceMcpListedTools;
        };
      },
  ): Promise<
    | { outcome: "connected"; record: WorkspaceMcpServerRecord }
    | { outcome: "flow_gone" | "actor_inactive" }
  >;
  disconnect(
    input: ManagerCheck &
      WorkspaceMcpSubjectInput & { workspaceId: string; serverId: string },
  ): Promise<
    | {
        outcome: "disconnected";
        record: WorkspaceMcpServerRecord;
        /** The token set aside to be revoked (`McpTokenRevocationStore`). */
        revocationId: string | null;
      }
    | {
        outcome:
          | "not_found"
          | "actor_inactive"
          | "no_credential"
          | "unsupported_kind";
      }
  >;
}

export interface WorkspaceMcpCredentialStore {
  /** Only `subject`'s connection: another subject's is never read for it. */
  credentialOf(
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ): Promise<WorkspaceMcpCredential | null>;
  /**
   * Runs `decide` under the connection's row lock, with what is stored now,
   * and stores its decision in the same transaction. Null when the server
   * is gone or not an OAuth connection that is active.
   */
  refresh(
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
    decide: (
      input: WorkspaceMcpRefreshInput,
    ) => Promise<WorkspaceMcpRefreshDecision>,
  ): Promise<WorkspaceMcpServerRecord | null>;
}

export interface WorkspaceMcpServiceAccountStore {
  /**
   * Connects `subject` with a service account's key and the first token it
   * was given, in place of whatever the subject signed in with. Never a
   * person's: `layer_off` for one.
   */
  setServiceAccount(
    input: ManagerCheck &
      WorkspaceMcpSubjectInput & {
        workspaceId: string;
        serverId: string;
        key: ServiceAccountKey;
        tokens: WorkspaceMcpTokens;
      },
  ): Promise<
    | {
        outcome: "saved";
        record: WorkspaceMcpServerRecord;
        /** What a sign-in it replaced held, to revoke after commit. */
        revocation: WorkspaceMcpRevocation | null;
      }
    | { outcome: "not_found" | "actor_inactive" | "not_oauth" | "layer_off" }
  >;
}

export interface WorkspaceMcpDefaultFolderStore {
  /**
   * Sets the folder of `subject`'s connection, with a receipt; none for a
   * folder that is already the one kept. `stale` when the kept one is no
   * longer `expectedId`, `reconnected` when the connection is no longer the
   * one the folder was read with.
   */
  setDefaultFolder(
    input: ManagerCheck & {
      subject: WorkspaceMcpSubject;
      workspaceId: string;
      serverId: string;
      generation: number;
      folder: WorkspaceMcpFolder | null;
      expectedId: string | null;
    },
  ): Promise<
    | { outcome: "saved"; receiptId: string | null }
    | { outcome: "stale" | "reconnected" | "not_found" | "actor_inactive" }
  >;
}

export interface WorkspaceMcpIconStore {
  /** Keeps the server's own icon; null when it no longer names a good one. */
  saveIcon(
    workspaceId: string,
    serverId: string,
    icon: Photo | null,
  ): Promise<void>;
  readIcon(
    workspaceId: string,
    serverId: string,
  ): Promise<(Photo & { version: string }) | null>;
}

/** What stops working when a connection ends. */
export type WorkspaceMcpImpact = {
  agents: number;
  channels: number;
  routines: number;
};

/** Read from the agents' channels and routines, so not by the servers' store. */
export interface WorkspaceMcpImpactStore {
  /** Null when the workspace has no such server. */
  impactOf(
    workspaceId: string,
    serverId: string,
    subject: Exclude<WorkspaceMcpSubject, { kind: "user" }>,
  ): Promise<WorkspaceMcpImpact | null>;
}

export interface WorkspaceMcpNetworkStore {
  /** Every server with no network yet, in every workspace. */
  unjudged(): Promise<
    ReadonlyArray<{ workspaceId: string; serverId: string; url: string }>
  >;
  /**
   * Marks a server with no network yet as `private`, with a system receipt
   * (`by: "env_import"`); `unchanged` when it has one already, or is gone.
   */
  carryOperatorPrivate(
    workspaceId: string,
    serverId: string,
  ): Promise<{ outcome: "carried" | "unchanged" }>;
}

export type WorkspaceMcpStore = WorkspaceMcpServerStore &
  WorkspaceMcpOAuthStore &
  WorkspaceMcpCredentialStore &
  WorkspaceMcpServiceAccountStore &
  WorkspaceMcpDefaultFolderStore &
  WorkspaceMcpIconStore &
  WorkspaceMcpNetworkStore;

export {
  type OutboundHttp,
  OutboundRefusedError,
  type OutboundRequest,
  type OutboundResponse,
} from "../../ports/outbound-http.ts";
