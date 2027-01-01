import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type { PersonalMcpConnection } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  formatTimestamp,
  KeyValueList,
  RowAction,
  Text,
} from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { ChoiceWindow } from "../components/choice-window.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../components/mcp-server-mark.tsx";
import {
  McpToolChangesNotice,
  mcpToolsReadOutcome,
} from "../components/mcp-tool-changes.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import {
  errorKey,
  isMessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import { FormDialog } from "./settings-entries.tsx";
import { TokenInput } from "./workspace-mcp-servers.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server the OAuth callback page just connected the person to. */
    readonly personalMcpConnected?: string;
  }
}

const CONSENT = [
  "personalMcp.consent.use",
  "personalMcp.consent.audit",
  "personalMcp.consent.results",
  "personalMcp.consent.leave",
] as const;

const UNUSABLE_NOTE = {
  layer_off: "personalMcp.unusable.layer_off",
  no_agent: "personalMcp.unusable.no_agent",
} as const;

export const personalMcpKey = (client: ApiClient) =>
  scopedKey(client, "personal-mcp");

/** The person's own account on each workspace MCP server they can connect one to. */
export const personalMcpQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: personalMcpKey(client),
    queryFn: () => unwrap(client.GET("/v1/linked-accounts/mcp-servers")),
  });

/** The server's reason first, its own words here before the workspace's. */
export function personalMcpRefusal(t: Translate, error: ApiError): string {
  const reason = String(reasonCode(error));
  for (const key of [
    `personalMcp.error.${reason}`,
    `workspaceMcp.error.${reason}`,
  ]) {
    if (isMessageKey(key)) return t(key);
  }
  return t(errorKey(error.code));
}

/** Tells once of the connection the OAuth callback page just made. */
export function usePersonalMcpConnected(
  onOutcome: (outcome: Outcome | null) => void,
) {
  const { t } = useI18n();
  const navigate = useNavigate();
  // Read from the history entry, as the workspace's list does: on its way in
  // from the callback the tab may mount twice.
  const connected = useLocation({
    select: (location) => location.state.personalMcpConnected,
  });
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (connected === undefined || told.current === connected) return;
    told.current = connected;
    onOutcome({
      kind: "notice",
      text: t("personalMcp.connected", { name: connected }),
    });
    void navigate({
      to: ".",
      hash: true,
      replace: true,
      state: ({ personalMcpConnected: _, ...rest }) => rest,
    });
  }, [connected, navigate, onOutcome, t]);
}

type Way = "signIn" | "paste";

/** The ways in the person can take now: none while an owner's part is missing. */
export function waysInto({
  accepted_auth_kinds: accepted,
  sign_in_ready,
}: PersonalMcpConnection): readonly Way[] {
  return [
    ...(accepted.includes("oauth") && sign_in_ready !== false
      ? (["signIn"] as const)
      : []),
    ...(accepted.includes("bearer") ? (["paste"] as const) : []),
  ];
}

/** What connecting takes, under a server's name in the list of those left. */
export function connectingText(
  t: Translate,
  server: PersonalMcpConnection,
): string {
  const ways = waysInto(server);
  if (ways.length === 0) return t("linked.mcp.blocked");
  if (isGoogleDrive(server)) return t("drive.kinds");
  return t(
    ways.length === 2
      ? "linked.mcp.either"
      : ways[0] === "paste"
        ? "linked.mcp.paste"
        : "linked.mcp.signIn",
  );
}

/** How the person is connected: the account when the service told it. */
export function connectedText(
  t: Translate,
  { connection: { account, auth_kind }, ...server }: PersonalMcpConnection,
): string {
  if (account) return account.email;
  return [
    auth_kind === "oauth"
      ? t("personalMcp.by.oauth")
      : auth_kind === "bearer"
        ? t("personalMcp.by.bearer")
        : null,
    server.tool_count == null
      ? null
      : t("workspaceMcp.tools", { count: String(server.tool_count) }),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** Whether the person has to sign in or paste again before it works. */
export const connectsAgain = ({
  connection,
  unusable,
}: PersonalMcpConnection): boolean =>
  connection.state === "needs_reauth" && unusable === undefined;

/**
 * The window that connects the person's own account: what it will be used
 * for, which they agree to by going on.
 */
export function ConnectMcpAccount({
  server,
  onClose,
  onOutcome,
  opener,
}: {
  /** Null while closed. */
  readonly server: PersonalMcpConnection | null;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [held, leaveFor] = useLeave();
  const [picked, setPicked] = useState<Way | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ways = server === null ? [] : waysInto(server);
  const way = picked ?? ways[0] ?? "signIn";
  const other = ways.find((one) => one !== way);
  const name = server === null ? "" : mcpServerTitle(server);
  const close = () => {
    setPicked(null);
    setError(null);
    onClose();
  };
  const refused = (refusal: ApiError) =>
    setError(personalMcpRefusal(t, refusal));

  const start = useMutation<void, ApiError, string>({
    mutationFn: (id) =>
      leaveFor(async () => {
        const answer = await unwrap(
          client.POST("/v1/linked-accounts/mcp-servers/{id}/oauth/start", {
            params: { path: { id } },
          }),
        );
        markMcpSignIn(id, { kind: "person" });
        return answer.authorization_url;
      }),
    onError: refused,
  });
  const save = useMutation<unknown, ApiError, { id: string; token: string }>({
    // The variables hold the token; keep them nowhere once the write ends.
    gcTime: 0,
    mutationFn: ({ id, token }) =>
      unwrap(
        client.PUT("/v1/linked-accounts/mcp-servers/{id}/token", {
          params: { path: { id } },
          body: { token },
        }),
      ),
    onSuccess: async () => {
      onOutcome({ kind: "notice", text: t("personalMcp.connected", { name }) });
      await queryClient.invalidateQueries({ queryKey: personalMcpKey(client) });
      close();
    },
    onError: refused,
  });
  // `held`: another start is on its way out; a second would replace its flow.
  const pending = held || start.isPending || save.isPending;

  return (
    <FormDialog
      open={server !== null}
      onOpenChange={(next) => (next ? null : close())}
      pending={pending}
      opener={opener}
      title={t("personalMcp.connectTitle", { name })}
      description={t("personalMcp.connectIntro")}
      error={error}
      submitLabel={t(
        way === "paste" ? "personalMcp.agreePaste" : "personalMcp.agreeSignIn",
      )}
      pendingLabel={t(
        way === "paste" ? "settings.saving" : "personalMcp.leaving",
      )}
      lead={
        other === undefined ? null : (
          <RowAction
            disabled={pending}
            onClick={() => {
              setError(null);
              setPicked(other);
            }}
          >
            {t(other === "paste" ? "personalMcp.paste" : "personalMcp.signIn")}
          </RowAction>
        )
      }
      onSubmit={(form) => {
        if (server === null) return;
        setError(null);
        if (way !== "paste") {
          start.mutate(server.server_id);
          return;
        }
        save.mutate(
          { id: server.server_id, token: String(form.get("token")) },
          // Detach the observer so the settled write and its token go now.
          { onSettled: () => save.reset() },
        );
      }}
    >
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
        {CONSENT.map((line) => (
          <li key={line}>{t(line)}</li>
        ))}
      </ul>
      {way === "paste" ? (
        <TokenInput
          label={t("personalMcp.pasteLabel")}
          name="token"
          hint={t("personalMcp.pasteHint")}
        />
      ) : null}
    </FormDialog>
  );
}

/** What a connected server's row opens. */
export function McpAccountWindow({
  server,
  onClose,
  onConnect,
  onDisconnect,
  opener,
}: {
  readonly server: PersonalMcpConnection;
  readonly onClose: () => void;
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly opener: HTMLElement | null;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const params = { path: { id: server.server_id } };
  const write = {
    onMutate: () => {
      setError(null);
      setOutcome(null);
    },
    onError: (refusal: ApiError) => setError(personalMcpRefusal(t, refusal)),
    // The list on screen may be old when a write is refused, too.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: personalMcpKey(client) }),
  };
  const refresh = useMutation<PersonalMcpConnection, ApiError>({
    ...write,
    mutationFn: () =>
      unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/tools/refresh", {
          params,
        }),
      ),
    onSuccess: ({ tool_changes, tool_count }) => {
      const name = mcpServerTitle(server);
      setOutcome(
        mcpToolsReadOutcome(
          t,
          name,
          tool_changes,
          t("personalMcp.refreshed", { name }),
          tool_count !== null,
        ),
      );
    },
  });
  const turnOn = useMutation<
    PersonalMcpConnection,
    ApiError,
    readonly string[]
  >({
    ...write,
    mutationFn: (tools) =>
      unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/tools/turn-on", {
          params,
          body: { tools: [...tools] },
        }),
      ),
  });
  const waiting = refresh.isPending || turnOn.isPending;
  const { connection, unusable, bearer_last4, tool_count } = server;
  const { state, auth_kind, account, connected_at } = connection;
  const again = connectsAgain(server);
  const canRead = state === "active" && unusable === undefined;
  const note =
    unusable !== undefined
      ? t(UNUSABLE_NOTE[unusable])
      : again
        ? t("personalMcp.reauth")
        : state === "active" && tool_count === null
          ? t("personalMcp.toolsUnread")
          : null;
  const kind = `personalMcp.by.${String(auth_kind)}`;
  const items = [
    account ? [t("drive.details.email"), account.email] : null,
    isMessageKey(kind) ? [t("drive.details.kind"), t(kind)] : null,
    bearer_last4 === null ? null : [t("workspaceMcp.lastFour"), bearer_last4],
    tool_count == null
      ? null
      : [t("workspaceMcp.column.tools"), String(tool_count)],
    connected_at === null
      ? null
      : [t("workspaceMcp.connectedAt"), formatTimestamp(connected_at, locale)],
  ].flatMap((item) =>
    item === null
      ? []
      : [
          {
            label: item[0],
            value: <span className="wrap-anywhere">{item[1]}</span>,
          },
        ],
  );
  return (
    <ChoiceWindow
      open
      onClose={onClose}
      opener={opener}
      title={mcpServerTitle(server)}
      error={error}
      busy={waiting}
      actions={
        <>
          {again && waysInto(server).length > 0 ? (
            <Button
              type="button"
              variant="outline"
              disabled={waiting}
              onClick={onConnect}
            >
              {t(
                waysInto(server)[0] === "paste"
                  ? "personalMcp.paste"
                  : "personalMcp.signInAgain",
              )}
            </Button>
          ) : null}
          {canRead ? (
            <Button
              type="button"
              variant="outline"
              disabled={waiting}
              onClick={() => refresh.mutate()}
            >
              {t("personalMcp.refresh")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="danger"
            disabled={waiting}
            onClick={onDisconnect}
          >
            {t("personalMcp.disconnect")}
          </Button>
        </>
      }
    >
      <OutcomeLine outcome={outcome} live />
      <McpToolChangesNotice
        unread={server.tools_unread}
        changes={refresh.data?.tool_changes}
        off={(server.tools_off ?? []).map(({ name, reason, can_turn_on }) => ({
          name,
          reason,
          turnsOn: can_turn_on,
        }))}
        busy={waiting}
        onRead={canRead ? () => refresh.mutate() : undefined}
        onTurnOn={(tools) => turnOn.mutate(tools)}
        note={t("mcpToolChanges.ownerAllows")}
      />
      {note === null ? null : <Text as="p">{note}</Text>}
      {again && waysInto(server).length === 0 ? (
        <Text as="p">{connectingText(t, server)}</Text>
      ) : null}
      <KeyValueList variant="grid" stack="sm" items={items} />
    </ChoiceWindow>
  );
}
