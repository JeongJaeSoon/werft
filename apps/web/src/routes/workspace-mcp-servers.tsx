import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  DiscoverWorkspaceMcpServerResponse,
  PutWorkspaceMcpToolsRequest,
  WorkspaceMcpLeftOutReason,
  WorkspaceMcpServer,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Code,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  formatTimestamp,
  Input,
  KeyValueList,
  NativeSelect,
  NativeSelectOption,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Section,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { WORKSPACE_MCP_RESERVED_NAMES } from "../auth/limits.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import {
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { FormDialog } from "./settings-entries.tsx";
import { WorkspaceMcpTools } from "./workspace-mcp-tools.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server the OAuth callback page just connected, announced once. */
    readonly workspaceMcpConnected?: string;
  }
}

export const workspaceMcpServersKey = (client: ApiClient) =>
  scopedKey(client, "workspace-mcp-servers");

/**
 * Whose sign-in the browser left for, when not the workspace's. Every
 * subject's sign-in comes back to the one callback page, the address the
 * server's client is registered for; this tab's mark tells it where to post.
 */
export type McpSignInSubject = { readonly kind: "agent"; readonly id: string };

const signInMarkKey = (serverId: string) =>
  `werft.mcpSignIn.${serverId.toLowerCase()}`;

export function markMcpSignIn(
  serverId: string,
  subject: McpSignInSubject | null,
): void {
  try {
    if (subject === null) sessionStorage.removeItem(signInMarkKey(serverId));
    else
      sessionStorage.setItem(signInMarkKey(serverId), JSON.stringify(subject));
  } catch {
    // Storage refused: the callback treats the sign-in as the workspace's.
  }
}

/** The mark `markMcpSignIn` left for this server, or null. */
export function mcpSignInOf(serverId: string): McpSignInSubject | null {
  try {
    const raw = sessionStorage.getItem(signInMarkKey(serverId));
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === "object" &&
      value !== null &&
      "kind" in value &&
      value.kind === "agent" &&
      "id" in value &&
      typeof value.id === "string" &&
      /^[0-9a-f-]{36}$/i.test(value.id)
    ) {
      return { kind: "agent", id: value.id };
    }
  } catch {
    // Unreadable: the workspace's.
  }
  return null;
}

export function workspaceMcpServersQuery(client: ApiClient) {
  return queryOptions({
    queryKey: workspaceMcpServersKey(client),
    queryFn: () => unwrap(client.GET("/v1/workspace/mcp-servers")),
    retry: false,
  });
}

/** The words for a refused write: the server's reason first, then its code. */
export function workspaceMcpRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): string {
  for (const name of [reasonCode(error), error.code]) {
    const key = `workspaceMcp.error.${String(name)}`;
    if (typeof name === "string" && isMessageKey(key)) return t(key);
  }
  return refusalText(t, error, "workspace.manage", role);
}

/** A connection's state as a badge color; the agent's MCP tab uses it too. */
export const MCP_STATE_BADGE = {
  none: "gray",
  active: "green",
  needs_reauth: "amber",
} as const;

/** Why a server is not in a session, as its message; the agent's MCP tab uses it too. */
export const MCP_LEFT_OUT_MESSAGE = {
  server_too_large: "workspaceMcp.leftOut.server_too_large",
  tools_unfinished: "workspaceMcp.leftOut.tools_unfinished",
  session_full: "workspaceMcp.leftOut.session_full",
} as const satisfies Record<WorkspaceMcpLeftOutReason, MessageKey>;

type Dialogs =
  | {
      readonly kind:
        | "disconnect"
        | "delete"
        | "token"
        | "client"
        | "accepted"
        | "layers";
    }
  | { readonly kind: "none" };

export function WorkspaceMcpServers() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const servers = useQuery(workspaceMcpServersQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [registering, setRegistering] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const navigate = useNavigate();
  // Read from the history entry, not a mark taken once: on its way in from
  // the callback the screen mounts twice and the second would find it spent.
  const connected = useLocation({
    select: (location) => location.state.workspaceMcpConnected,
  });
  useEffect(() => {
    if (connected !== undefined)
      setOutcome({
        kind: "notice",
        text: t("workspaceMcp.connected", { name: connected }),
      });
  }, [connected, t]);
  // The entry stops saying it at the next thing the person does here, so a
  // reload or Back after that does not bring it over newer news.
  const report = (next: Outcome | null) => {
    setOutcome(next);
    if (next === null && connected !== undefined)
      void navigate({
        to: ".",
        replace: true,
        state: ({ workspaceMcpConnected: _, ...rest }) => rest,
      });
  };

  return (
    <Section
      title={t("workspaceMcp.title")}
      description={t("workspaceMcp.description")}
      actions={
        manages ? (
          <Button
            type="button"
            variant="outline"
            onClick={(event) => {
              report(null);
              setOpener(event.currentTarget);
              setRegistering(true);
            }}
          >
            <Plus aria-hidden="true" />
            {t("workspaceMcp.add")}
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        {manages ? null : (
          <Text variant="sub">{t("workspaceMcp.readOnly")}</Text>
        )}
        <OutcomeLine outcome={outcome} live />
        {servers.isPending ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : servers.isError ? (
          <LoadFailure
            error={servers.error}
            onRetry={() => void servers.refetch()}
          />
        ) : servers.data.items.length === 0 ? (
          <EmptyState framed title={t("workspaceMcp.empty")} />
        ) : (
          <RowList
            // The settings layout zeroes the row inset; a framed list needs it.
            className="[--werft-row-padding-x:var(--werft-space-4)]"
            aria-label={t("workspaceMcp.title")}
          >
            {servers.data.items.map((server) => (
              <ServerRow
                key={server.id}
                server={server}
                manages={manages}
                onOutcome={report}
              />
            ))}
          </RowList>
        )}
      </div>
      <RegisterServer
        open={registering}
        onOpenChange={setRegistering}
        onOutcome={report}
        opener={opener}
      />
    </Section>
  );
}

/** A write on one server, then the list read again. */
export function useServerWrite<V, R>(
  write: (client: ApiClient, variables: V) => Promise<R>,
  handlers: {
    readonly onDone: (answer: R, variables: V) => void;
    readonly onRefused: (text: string, error: ApiError) => void;
  },
) {
  return useScreenWrite(
    write,
    {
      refusal: workspaceMcpRefusal,
      reread: (client) => [workspaceMcpServersKey(client)],
      after: "done",
      // Some writes carry a credential; a settled one must not wait in the
      // mutation cache for its five-minute collection.
      gcTime: 0,
    },
    handlers,
  );
}

function ServerRow({
  server,
  manages,
  onOutcome,
}: {
  readonly server: WorkspaceMcpServer;
  readonly manages: boolean;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const [dialog, setDialog] = useState<Dialogs>({ kind: "none" });
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const close = () => setDialog({ kind: "none" });
  const refused = (text: string) => onOutcome({ kind: "error", text });
  const name = server.name;
  const { connection } = server;
  const supported =
    server.auth_kind === "oauth" ||
    server.auth_kind === "bearer" ||
    server.auth_kind === "none";
  const oauth = server.auth_kind === "oauth";
  const noCredential = server.auth_kind === "none";
  // An API from before the field: the server takes its own kind alone.
  const accepted = server.accepted_auth_kinds ?? [server.auth_kind];
  const takesOauth = accepted.includes("oauth");
  const takesBearer = accepted.includes("bearer");
  const manualClient = server.oauth?.client_registration === "manual";
  // An API from before the field sends none, and takes the workspace's.
  const layers = server.connection_layers;
  const workspaceOn = layers?.includes("workspace") ?? true;
  const needsClient =
    takesOauth &&
    server.oauth?.dcr_supported === false &&
    !server.oauth.client_id;

  const { client } = useWerft();
  const role = useRole();
  const [held, leaveFor] = useLeave();
  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(
        async () =>
          (
            await unwrap(
              client.POST("/v1/workspace/mcp-servers/{id}/oauth/start", {
                params: { path: { id: server.id } },
              }),
            )
          ).authorization_url,
      ),
    onError: (error) => refused(workspaceMcpRefusal(t, error, role)),
  });
  const refresh = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/tools/refresh", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      onDone: (answer) =>
        onOutcome({
          kind: "notice",
          text: t("workspaceMcp.refreshed", {
            name,
            count: String(answer.tools.length),
          }),
        }),
      onRefused: refused,
    },
  );
  const disconnect = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/disconnect", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      onDone: (answer) => {
        close();
        onOutcome({
          kind: "notice",
          text: t(
            answer.revoked === false
              ? "workspaceMcp.disconnectedNotRevoked"
              : "workspaceMcp.disconnected",
            { name },
          ),
        });
      },
      onRefused: (text) => {
        close();
        refused(text);
      },
    },
  );
  const remove = useServerWrite(
    (client) =>
      unwrap(
        client.DELETE("/v1/workspace/mcp-servers/{id}", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      onDone: () => {
        close();
        onOutcome({
          kind: "notice",
          text: t("workspaceMcp.deleted", { name }),
        });
      },
      onRefused: (text) => {
        close();
        refused(text);
      },
    },
  );
  const rules = useServerWrite(
    (client, body: PutWorkspaceMcpToolsRequest) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/tools", {
          params: { path: { id: server.id } },
          body,
        }),
      ),
    {
      onDone: (answer) =>
        onOutcome({
          kind: "notice",
          text: t(
            answer.receipt_id === null
              ? "workspaceMcp.toolRules.unchanged"
              : "workspaceMcp.toolRules.saved",
            { name },
          ),
        }),
      onRefused: refused,
    },
  );
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held ||
    start.isPending ||
    refresh.isPending ||
    rules.isPending ||
    disconnect.isPending ||
    remove.isPending;

  const person =
    connection.connected_by?.display_name ?? t("workspaceMcp.actingAs.unknown");
  const reauth =
    connection.state === "needs_reauth" && connection.reauth_reason !== null
      ? connection.reauth_reason === "invalid_client" && manualClient
        ? t("workspaceMcp.reauth.invalid_client_manual")
        : t(`workspaceMcp.reauth.${connection.reauth_reason}`)
      : null;

  return (
    <RowListItem className="items-start">
      <div className="flex min-w-[min(100%,20rem)] flex-1 flex-col gap-3">
        <RowLines>
          <div className="flex flex-wrap items-center gap-2">
            <Text as="span" weight="medium" className="wrap-anywhere">
              <Code size="inherit">{name}</Code>
            </Text>
            <Badge variant={MCP_STATE_BADGE[connection.state]}>
              {t(`workspaceMcp.state.${connection.state}`)}
            </Badge>
            <Badge>
              {server.auth_kind === "oauth"
                ? t("workspaceMcp.auth.oauth")
                : server.auth_kind === "bearer"
                  ? t("workspaceMcp.auth.bearer")
                  : server.auth_kind === "none"
                    ? t("workspaceMcp.auth.none")
                    : t("workspaceMcp.auth.unsupported")}
            </Badge>
          </div>
          <Text as="span" variant="meta" className="wrap-anywhere">
            <Code>{server.url}</Code>
          </Text>
          <Text as="span" variant="meta" className="wrap-anywhere">
            {t("workspaceMcp.tools", { count: String(server.tools.length) })}
            {server.tools_skipped > 0
              ? ` · ${t("workspaceMcp.toolsSkipped", {
                  count: String(server.tools_skipped),
                })}`
              : ""}
            {server.tools_read_at
              ? ` · ${t("workspaceMcp.toolsReadAt", {
                  at: formatTimestamp(server.tools_read_at, locale),
                })}`
              : ""}
            {" · "}
            {t("workspaceMcp.namespace", { namespace: "" })}
            <Code>{`mcp__${name}__*`}</Code>
          </Text>
        </RowLines>
        {server.session_left_out ? (
          <Alert variant="amber">
            <AlertDescription>
              {t(MCP_LEFT_OUT_MESSAGE[server.session_left_out])}
            </AlertDescription>
          </Alert>
        ) : null}
        {reauth ? (
          <Alert variant="amber">
            <AlertDescription>{reauth}</AlertDescription>
          </Alert>
        ) : null}
        {workspaceOn ? null : (
          <Text variant="sub">{t("workspaceMcp.error.layer_off")}</Text>
        )}
        {needsClient ? (
          <Alert variant="blue">
            <AlertDescription>
              {t("workspaceMcp.register.foundManual")}
            </AlertDescription>
          </Alert>
        ) : null}
        {supported ? null : (
          <Alert variant="amber">
            <AlertDescription>
              {t("workspaceMcp.auth.unsupportedNotice", {
                kind: server.auth_kind,
              })}
            </AlertDescription>
          </Alert>
        )}
        {supported &&
        workspaceOn &&
        oauth &&
        manages &&
        connection.state === "none" ? (
          <Alert variant="blue" className="max-w-3xl">
            <AlertDescription>
              {t("workspaceMcp.identityNotice")}
            </AlertDescription>
          </Alert>
        ) : null}
        {supported && connection.state !== "none" ? (
          <Alert
            role="region"
            aria-label={t(
              noCredential
                ? "workspaceMcp.actingAs.noneTitle"
                : "workspaceMcp.actingAs.title",
            )}
            className="max-w-3xl"
          >
            <AlertTitle>
              {t(
                noCredential
                  ? "workspaceMcp.actingAs.noneTitle"
                  : "workspaceMcp.actingAs.title",
              )}
            </AlertTitle>
            <AlertDescription>
              <div className="flex flex-col gap-2">
                <Text as="span" variant="sub">
                  {t(
                    oauth
                      ? "workspaceMcp.actingAs.oauth"
                      : noCredential
                        ? "workspaceMcp.actingAs.none"
                        : "workspaceMcp.actingAs.bearer",
                    { name: person },
                  )}
                </Text>
                <KeyValueList
                  variant="grid"
                  stack="sm"
                  items={[
                    ...(noCredential
                      ? []
                      : [
                          {
                            label: t("workspaceMcp.connectedBy"),
                            value: person,
                          },
                        ]),
                    ...(connection.connected_at
                      ? [
                          {
                            label: t("workspaceMcp.connectedAt"),
                            value: formatTimestamp(
                              connection.connected_at,
                              locale,
                            ),
                          },
                        ]
                      : []),
                    ...(noCredential
                      ? []
                      : [
                          oauth
                            ? {
                                label: t("workspaceMcp.grantedScope"),
                                value: connection.granted_scope ? (
                                  <Code className="wrap-anywhere">
                                    {connection.granted_scope}
                                  </Code>
                                ) : (
                                  t("workspaceMcp.grantedScopeNone")
                                ),
                              }
                            : {
                                label: t("workspaceMcp.lastFour"),
                                value: (
                                  <Code>{server.bearer?.last4 ?? "—"}</Code>
                                ),
                              },
                        ]),
                  ]}
                />
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
        {supported ? (
          <WorkspaceMcpTools
            server={server}
            manages={manages}
            busy={busy}
            onSave={(body, saved) => {
              onOutcome(null);
              rules.mutate(body, { onSuccess: saved });
            }}
          />
        ) : null}
      </div>
      {manages ? (
        <div className="flex flex-wrap gap-1">
          {supported ? (
            <>
              {!workspaceOn ? null : oauth ? (
                <RowAction
                  disabled={busy || needsClient}
                  aria-label={t(
                    connection.state === "none"
                      ? "workspaceMcp.connectFor"
                      : "workspaceMcp.reconnectFor",
                    { name },
                  )}
                  onClick={() => {
                    onOutcome(null);
                    markMcpSignIn(server.id, null);
                    start.mutate(undefined);
                  }}
                >
                  {start.isPending
                    ? t("workspaceMcp.connecting")
                    : t(
                        connection.state === "none"
                          ? "workspaceMcp.connect"
                          : "workspaceMcp.reconnect",
                      )}
                </RowAction>
              ) : noCredential ? null : (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.replaceTokenFor", { name })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setDialog({ kind: "token" });
                  }}
                >
                  {t("workspaceMcp.replaceToken")}
                </RowAction>
              )}
              {workspaceOn && oauth && takesBearer ? (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.useTokenFor", { name })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setDialog({ kind: "token" });
                  }}
                >
                  {t("workspaceMcp.useToken")}
                </RowAction>
              ) : null}
              {workspaceOn && !oauth && takesOauth ? (
                <RowAction
                  disabled={busy || needsClient}
                  aria-label={t("workspaceMcp.useOauthFor", { name })}
                  onClick={() => {
                    onOutcome(null);
                    start.mutate(undefined);
                  }}
                >
                  {start.isPending
                    ? t("workspaceMcp.connecting")
                    : t("workspaceMcp.useOauth")}
                </RowAction>
              ) : null}
              {takesOauth &&
              (manualClient || server.oauth?.dcr_supported === false) ? (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.clientFor", { name })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setDialog({ kind: "client" });
                  }}
                >
                  {t("workspaceMcp.client")}
                </RowAction>
              ) : null}
              {noCredential ? null : (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.acceptedFor", { name })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setDialog({ kind: "accepted" });
                  }}
                >
                  {t("workspaceMcp.accepted")}
                </RowAction>
              )}
              {noCredential || !layers ? null : (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.layersFor", { name })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setDialog({ kind: "layers" });
                  }}
                >
                  {t("workspaceMcp.layers")}
                </RowAction>
              )}
              {connection.state === "active" ? (
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.refreshFor", { name })}
                  onClick={() => {
                    onOutcome(null);
                    refresh.mutate(undefined);
                  }}
                >
                  {t("workspaceMcp.refresh")}
                </RowAction>
              ) : null}
              {connection.state !== "none" && !noCredential ? (
                <RowAction
                  variant="danger"
                  disabled={busy}
                  aria-label={t("workspaceMcp.disconnectFor", { name })}
                  onClick={() => setDialog({ kind: "disconnect" })}
                >
                  {t("workspaceMcp.disconnect")}
                </RowAction>
              ) : null}
            </>
          ) : null}
          <RowAction
            variant="danger"
            disabled={busy}
            aria-label={t("workspaceMcp.deleteFor", { name })}
            onClick={() => setDialog({ kind: "delete" })}
          >
            {t("workspaceMcp.delete")}
          </RowAction>
        </div>
      ) : null}
      <ConfirmDialog
        open={dialog.kind === "disconnect"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("workspaceMcp.disconnectTitle", { name })}
        consequence={t("workspaceMcp.disconnectConsequence")}
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("workspaceMcp.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          disconnect.mutate(undefined);
        }}
      />
      <ConfirmDialog
        open={dialog.kind === "delete"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("workspaceMcp.deleteTitle", { name })}
        consequence={t("workspaceMcp.deleteConsequence")}
        tone="danger"
        busy={remove.isPending}
        confirmLabel={t("workspaceMcp.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          remove.mutate(undefined);
        }}
      />
      <ReplaceToken
        server={dialog.kind === "token" ? server : null}
        onClose={close}
        onOutcome={onOutcome}
        opener={opener}
      />
      <SetClient
        server={dialog.kind === "client" ? server : null}
        onClose={close}
        onOutcome={onOutcome}
        opener={opener}
      />
      <TakenBoxes
        of="accepted"
        open={dialog.kind === "accepted"}
        name={name}
        values={CONNECTION_KINDS}
        taken={accepted}
        label={(kind) => t(`workspaceMcp.auth.${kind}`)}
        put={(client, chosen, acknowledge) =>
          unwrap(
            client.PUT("/v1/workspace/mcp-servers/{id}/accepted-auth-kinds", {
              params: { path: { id: server.id } },
              body: { accepted_auth_kinds: chosen, ...acknowledge },
            }),
          )
        }
        onClose={close}
        onOutcome={onOutcome}
        opener={opener}
      />
      {layers ? (
        <TakenBoxes
          of="layers"
          open={dialog.kind === "layers"}
          name={name}
          values={CONNECTION_LAYERS}
          taken={layers}
          label={(layer) => t(LAYER_NAMES[layer])}
          put={(client, chosen, acknowledge) =>
            unwrap(
              client.PUT("/v1/workspace/mcp-servers/{id}/connection-layers", {
                params: { path: { id: server.id } },
                body: { connection_layers: chosen, ...acknowledge },
              }),
            )
          }
          onClose={close}
          onOutcome={onOutcome}
          opener={opener}
        />
      ) : null}
    </RowListItem>
  );
}

const CONNECTION_KINDS = ["bearer", "oauth"] as const;
const CONNECTION_LAYERS = ["workspace", "agent", "user"] as const;
const LAYER_NAMES = {
  workspace: "workspaceMcp.layer.workspace",
  agent: "workspaceMcp.layer.agent",
  user: "workspaceMcp.layer.user",
} as const;
const TAKEN_WORDS = {
  accepted: {
    title: "workspaceMcp.accepted.title",
    body: "workspaceMcp.accepted.body",
    saved: "workspaceMcp.accepted.saved",
    unchanged: "workspaceMcp.accepted.unchanged",
  },
  layers: {
    title: "workspaceMcp.layers.title",
    body: "workspaceMcp.layers.body",
    saved: "workspaceMcp.layers.saved",
    unchanged: "workspaceMcp.layers.unchanged",
  },
} as const;

/**
 * What a server takes, a box each: kinds of sign-in, or whose connections.
 * Taking one out asks first.
 */
function TakenBoxes<T extends string>({
  of,
  open,
  name,
  values,
  taken,
  label,
  put,
  onClose,
  onOutcome,
  opener,
}: {
  readonly of: "accepted" | "layers";
  readonly open: boolean;
  readonly name: string;
  readonly values: readonly T[];
  readonly taken: readonly string[];
  readonly label: (value: T) => string;
  readonly put: (
    client: ApiClient,
    chosen: T[],
    acknowledge: { acknowledge_disconnects?: true },
  ) => Promise<{ receipt_id: string | null }>;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState<readonly T[] | null>(null);
  // How many connections the save disconnects, once the API has said so.
  const [disconnects, setDisconnects] = useState<number | null>(null);
  const chosen = values.filter((value) => (edited ?? taken).includes(value));
  const reset = () => {
    setError(null);
    setEdited(null);
    setDisconnects(null);
  };
  const save = useServerWrite(
    (client, input: { chosen: T[]; acknowledge: boolean }) =>
      put(
        client,
        input.chosen,
        input.acknowledge ? { acknowledge_disconnects: true } : {},
      ),
    {
      onDone: (answer) => {
        reset();
        onClose();
        onOutcome({
          kind: "notice",
          text: t(
            answer.receipt_id === null
              ? TAKEN_WORDS[of].unchanged
              : TAKEN_WORDS[of].saved,
            { name },
          ),
        });
      },
      onRefused: (text, failure) => {
        const count = (failure.details as { connections?: unknown } | null)
          ?.connections;
        if (
          reasonCode(failure) === "connections_would_disconnect" &&
          typeof count === "number"
        ) {
          setError(null);
          setDisconnects(count);
        } else {
          setError(text);
        }
      },
    },
  );
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        reset();
        onClose();
      }}
      pending={save.isPending}
      opener={opener}
      title={t(TAKEN_WORDS[of].title, { name })}
      description={t(TAKEN_WORDS[of].body)}
      error={error}
      submitLabel={t(
        disconnects === null
          ? "settings.save"
          : "workspaceMcp.accepted.confirm",
      )}
      pendingLabel={t("settings.saving")}
      blocked={chosen.length === 0}
      onSubmit={() => {
        setError(null);
        save.mutate({ chosen, acknowledge: disconnects !== null });
      }}
    >
      {values.map((value) => (
        <Field key={value} orientation="horizontal">
          <Checkbox
            id={`${fieldId}-${value}`}
            checked={chosen.includes(value)}
            disabled={save.isPending}
            onCheckedChange={(on) => {
              setEdited(
                values.filter((other) =>
                  other === value ? on === true : chosen.includes(other),
                ),
              );
              // The number was for the boxes as they were.
              setDisconnects(null);
            }}
          />
          <FieldLabel htmlFor={`${fieldId}-${value}`} className="font-normal">
            {label(value)}
          </FieldLabel>
        </Field>
      ))}
      {disconnects === null ? null : (
        <Alert variant="amber">
          <AlertDescription>
            {t("workspaceMcp.accepted.wouldDisconnect", {
              count: String(disconnects),
            })}
          </AlertDescription>
        </Alert>
      )}
    </FormDialog>
  );
}

export function TokenInput({
  label,
  name,
  hint,
  required = true,
}: {
  readonly label: string;
  readonly name: string;
  readonly hint: string;
  readonly required?: boolean;
}) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        name={name}
        type="password"
        required={required}
        minLength={8}
        maxLength={16 * 1024}
        autoComplete="off"
        spellCheck={false}
      />
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}

function ReplaceToken({
  server,
  onClose,
  onOutcome,
  opener,
}: {
  readonly server: WorkspaceMcpServer | null;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const save = useServerWrite(
    (client, input: { id: string; token: string }) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/token", {
          params: { path: { id: input.id } },
          body: { token: input.token },
        }),
      ),
    {
      onDone: (answer) => {
        onClose();
        onOutcome({
          kind: "notice",
          text: t("workspaceMcp.tokenReplaced", { name: answer.name }),
        });
      },
      onRefused: setError,
    },
  );
  const name = server?.name ?? "";
  return (
    <FormDialog
      open={server !== null}
      onOpenChange={(open) => {
        setError(null);
        if (!open) onClose();
      }}
      pending={save.isPending}
      opener={opener}
      title={t("workspaceMcp.replaceTokenTitle", { name })}
      description={t(
        // A token put in where the workspace signed in replaces that sign-in.
        server?.auth_kind === "oauth"
          ? "workspaceMcp.useTokenBody"
          : "workspaceMcp.replaceTokenBody",
      )}
      error={error}
      submitLabel={t("settings.save")}
      pendingLabel={t("settings.saving")}
      onSubmit={(form) => {
        if (server === null) return;
        setError(null);
        save.mutate(
          { id: server.id, token: String(form.get("token")) },
          // Detach the observer so the settled write and its token go now.
          { onSettled: () => save.reset() },
        );
      }}
    >
      <TokenInput
        label={t("workspaceMcp.register.token")}
        name="token"
        hint={t("workspaceMcp.register.tokenHint")}
      />
    </FormDialog>
  );
}

function SetClient({
  server,
  onClose,
  onOutcome,
  opener,
}: {
  readonly server: WorkspaceMcpServer | null;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const save = useServerWrite(
    (client, input: { id: string; client_id: string; client_secret: string }) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/oauth-client", {
          params: { path: { id: input.id } },
          body: {
            client_id: input.client_id,
            ...(input.client_secret === ""
              ? {}
              : { client_secret: input.client_secret }),
          },
        }),
      ),
    {
      onDone: (answer) => {
        onClose();
        onOutcome({
          kind: "notice",
          text: t("workspaceMcp.clientSaved", { name: answer.name }),
        });
      },
      onRefused: setError,
    },
  );
  const name = server?.name ?? "";
  return (
    <FormDialog
      open={server !== null}
      onOpenChange={(open) => {
        setError(null);
        if (!open) onClose();
      }}
      pending={save.isPending}
      opener={opener}
      title={t("workspaceMcp.clientTitle", { name })}
      description={t("workspaceMcp.clientBody")}
      error={error}
      submitLabel={t("settings.save")}
      pendingLabel={t("settings.saving")}
      onSubmit={(form) => {
        if (server === null) return;
        setError(null);
        save.mutate(
          {
            id: server.id,
            client_id: String(form.get("client_id")).trim(),
            client_secret: String(form.get("client_secret")),
          },
          { onSettled: () => save.reset() },
        );
      }}
    >
      <Field>
        <FieldLabel>{t("workspaceMcp.redirectUri")}</FieldLabel>
        <Input
          readOnly
          value={server?.redirect_uri ?? ""}
          className="font-mono"
        />
      </Field>
      <Field>
        <FieldLabel>{t("workspaceMcp.clientId")}</FieldLabel>
        <Input
          name="client_id"
          required
          maxLength={512}
          autoComplete="off"
          spellCheck={false}
          defaultValue={server?.oauth?.client_id ?? ""}
        />
      </Field>
      <TokenInput
        label={t("workspaceMcp.clientSecret")}
        name="client_secret"
        hint={t("workspaceMcp.clientSecretHint")}
        required={false}
      />
    </FormDialog>
  );
}

function RegisterServer({
  open,
  onOpenChange,
  onOutcome,
  opener,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [url, setUrl] = useState("");
  const [found, setFound] = useState<DiscoverWorkspaceMcpServerResponse | null>(
    null,
  );
  const [kind, setKind] = useState<"oauth" | "bearer" | "none">("oauth");
  const fieldId = useId();
  // The other kind the server takes beside the workspace's own: a sign-in
  // beside a token is offered on, a token beside a sign-in off.
  const [alsoOauth, setAlsoOauth] = useState(true);
  const [alsoBearer, setAlsoBearer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setUrl("");
    setFound(null);
    setError(null);
    setAlsoOauth(true);
    setAlsoBearer(false);
  };
  const discover = useMutation<
    DiscoverWorkspaceMcpServerResponse,
    ApiError,
    string
  >({
    mutationFn: (target) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/discover", {
          body: { url: target },
        }),
      ),
    onSuccess: (answer) => {
      setFound(answer);
      setUrl(answer.url);
      setKind(answer.oauth === null ? "bearer" : "oauth");
    },
    onError: (failure) => setError(workspaceMcpRefusal(t, failure, role)),
  });
  const create = useServerWrite(
    (
      api,
      body:
        | {
            name: string;
            url: string;
            auth_kind: "bearer";
            token: string;
            accepted_auth_kinds?: (typeof CONNECTION_KINDS)[number][];
          }
        | {
            name: string;
            url: string;
            auth_kind: "oauth";
            scope?: string;
            accepted_auth_kinds?: (typeof CONNECTION_KINDS)[number][];
          }
        | { name: string; url: string; auth_kind: "none" },
    ) => unwrap(api.POST("/v1/workspace/mcp-servers", { body })),
    {
      onDone: (server) => {
        reset();
        onOpenChange(false);
        onOutcome({
          kind: "notice",
          text: t(
            server.auth_kind === "none"
              ? "workspaceMcp.registered.none"
              : server.auth_kind === "bearer"
                ? "workspaceMcp.registered.bearer"
                : server.oauth?.dcr_supported === false
                  ? "workspaceMcp.registered.manual"
                  : "workspaceMcp.registered.oauth",
            { name: server.name },
          ),
        });
      },
      onRefused: setError,
    },
  );
  const oauth = found?.oauth ?? null;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      opener={opener}
      pending={discover.isPending || create.isPending}
      title={t("workspaceMcp.register.title")}
      description={t("workspaceMcp.register.description")}
      error={error}
      submitLabel={t(
        found === null
          ? "workspaceMcp.register.discover"
          : "workspaceMcp.register.submit",
      )}
      pendingLabel={t(
        found === null
          ? "workspaceMcp.register.discovering"
          : "workspaceMcp.register.submitting",
      )}
      onSubmit={(form) => {
        setError(null);
        if (found === null) {
          discover.mutate(url.trim());
          return;
        }
        const name = String(form.get("name")).trim();
        if (WORKSPACE_MCP_RESERVED_NAMES.includes(name)) {
          setError(t("workspaceMcp.error.name_reserved"));
          return;
        }
        if (kind === "none") {
          create.mutate({ name, url: found.url, auth_kind: "none" });
          return;
        }
        if (kind === "bearer") {
          create.mutate(
            {
              name,
              url: found.url,
              auth_kind: "bearer",
              token: String(form.get("token")),
              ...(alsoOauth && found.oauth !== null
                ? { accepted_auth_kinds: [...CONNECTION_KINDS] }
                : {}),
            },
            { onSettled: () => create.reset() },
          );
          return;
        }
        const scope = String(form.get("scope") ?? "").trim();
        create.mutate({
          name,
          url: found.url,
          auth_kind: "oauth",
          ...(scope === "" ? {} : { scope }),
          ...(alsoBearer ? { accepted_auth_kinds: [...CONNECTION_KINDS] } : {}),
        });
      }}
    >
      <Alert variant="blue">
        <AlertDescription>{t("workspaceMcp.identityNotice")}</AlertDescription>
      </Alert>
      <Field>
        <FieldLabel>{t("workspaceMcp.register.url")}</FieldLabel>
        <Input
          name="url"
          type="url"
          required
          maxLength={2048}
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            // A changed URL has not been discovered.
            setFound(null);
          }}
        />
        <FieldDescription>
          {t("workspaceMcp.register.urlHint")}
        </FieldDescription>
      </Field>
      {found === null ? null : (
        <>
          <Alert
            variant="blue"
            role="region"
            aria-label={t("workspaceMcp.register.found")}
          >
            <AlertTitle>{t("workspaceMcp.register.found")}</AlertTitle>
            <AlertDescription>
              {oauth === null ? (
                t("workspaceMcp.register.foundNone")
              ) : (
                <div className="flex flex-col gap-1">
                  <Text as="span" variant="sub" className="wrap-anywhere">
                    {t("workspaceMcp.register.foundOauth", {
                      issuer: oauth.issuer,
                    })}
                  </Text>
                  <Text as="span" variant="sub">
                    {t(
                      oauth.dcr_supported
                        ? "workspaceMcp.register.foundDcr"
                        : "workspaceMcp.register.foundManual",
                    )}
                  </Text>
                </div>
              )}
            </AlertDescription>
          </Alert>
          <Field>
            <FieldLabel>{t("workspaceMcp.register.name")}</FieldLabel>
            <Input
              name="name"
              required
              maxLength={32}
              pattern="[a-z0-9]([a-z0-9\-]|_(?!_)){0,31}"
              autoComplete="off"
              spellCheck={false}
            />
            <FieldDescription>
              {t("workspaceMcp.register.nameHint")}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t("workspaceMcp.register.authKind")}</FieldLabel>
            <NativeSelect
              value={kind}
              onChange={(event) =>
                setKind(
                  event.target.value === "bearer"
                    ? "bearer"
                    : event.target.value === "none"
                      ? "none"
                      : "oauth",
                )
              }
            >
              {oauth === null ? null : (
                <NativeSelectOption value="oauth">
                  {t("workspaceMcp.auth.oauth")}
                </NativeSelectOption>
              )}
              <NativeSelectOption value="bearer">
                {t("workspaceMcp.auth.bearer")}
              </NativeSelectOption>
              <NativeSelectOption value="none">
                {t("workspaceMcp.auth.none")}
              </NativeSelectOption>
            </NativeSelect>
            {kind === "none" ? (
              <FieldDescription>
                {t("workspaceMcp.register.noneHint")}
              </FieldDescription>
            ) : null}
          </Field>
          {kind === "bearer" && found.oauth !== null ? (
            <Field orientation="horizontal">
              <Checkbox
                id={`${fieldId}-oauth`}
                checked={alsoOauth}
                onCheckedChange={(on) => setAlsoOauth(on === true)}
              />
              <FieldLabel htmlFor={`${fieldId}-oauth`} className="font-normal">
                {t("workspaceMcp.register.alsoOauth")}
              </FieldLabel>
            </Field>
          ) : kind === "oauth" ? (
            <Field orientation="horizontal">
              <Checkbox
                id={`${fieldId}-bearer`}
                checked={alsoBearer}
                onCheckedChange={(on) => setAlsoBearer(on === true)}
              />
              <FieldLabel htmlFor={`${fieldId}-bearer`} className="font-normal">
                {t("workspaceMcp.register.alsoBearer")}
              </FieldLabel>
            </Field>
          ) : null}
          {kind === "oauth" && oauth !== null ? (
            <Field>
              <FieldLabel>{t("workspaceMcp.register.scope")}</FieldLabel>
              <Input
                name="scope"
                maxLength={1024}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                defaultValue={oauth.default_scope ?? ""}
              />
              <FieldDescription>
                {t("workspaceMcp.register.scopeHint")}
              </FieldDescription>
            </Field>
          ) : kind === "bearer" ? (
            <TokenInput
              label={t("workspaceMcp.register.token")}
              name="token"
              hint={t("workspaceMcp.register.tokenHint")}
            />
          ) : null}
        </>
      )}
    </FormDialog>
  );
}
