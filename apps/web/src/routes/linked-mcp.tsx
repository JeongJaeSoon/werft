import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type { PersonalMcpConnection } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Code,
  ConfirmDialog,
  EmptyState,
  formatTimestamp,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Section,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { FormError } from "../components/auth-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import {
  errorKey,
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import { FormDialog } from "./settings-entries.tsx";
import { MCP_STATE_BADGE, TokenInput } from "./workspace-mcp-servers.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server a person's own sign-in just connected, announced once. */
    readonly personalMcpConnected?: string;
  }
}

const CONSENT = [
  "personalMcp.consent.use",
  "personalMcp.consent.share",
  "personalMcp.consent.screen",
  "personalMcp.consent.undo",
  "personalMcp.consent.visible",
  "personalMcp.consent.admin",
  "personalMcp.consent.leave",
] as const satisfies readonly MessageKey[];

const personalMcpKey = (client: ApiClient) =>
  scopedKey(client, "personal-mcp-connections");

function personalMcpQuery(client: ApiClient) {
  return queryOptions({
    queryKey: personalMcpKey(client),
    queryFn: () => unwrap(client.GET("/v1/linked-accounts/mcp-servers")),
    retry: false,
  });
}

/** The server's reason first, then its code; no permission to name here. */
function personalMcpRefusal(t: Translate, error: ApiError): string {
  for (const name of [reasonCode(error), error.code]) {
    const key = `workspaceMcp.error.${String(name)}`;
    if (typeof name === "string" && isMessageKey(key)) return t(key);
  }
  return t(errorKey(error.code));
}

/**
 * The person's own account on each workspace MCP server that takes one; its
 * news goes to the page's one status line.
 */
export function LinkedMcpServers({
  onOutcome,
}: {
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery(personalMcpQuery(client));
  const navigate = useNavigate();
  // From the history entry, as the workspace list reads its own.
  const connected = useLocation({
    select: (location) => location.state.personalMcpConnected,
  });
  useEffect(() => {
    if (connected !== undefined)
      onOutcome({
        kind: "notice",
        text: t("personalMcp.connected", { name: connected }),
      });
  }, [connected, t, onOutcome]);
  const report = (next: Outcome | null) => {
    onOutcome(next);
    if (next === null && connected !== undefined)
      void navigate({
        to: ".",
        replace: true,
        state: ({ personalMcpConnected: _, ...rest }) => rest,
      });
  };

  return (
    <Section
      title={t("personalMcp.title")}
      description={t("personalMcp.intro")}
    >
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        {servers.isPending ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : servers.isError ? (
          isApiError(servers.error, "FORBIDDEN") ? (
            <FormError>{personalMcpRefusal(t, servers.error)}</FormError>
          ) : (
            <LoadFailure
              error={servers.error}
              onRetry={() => void servers.refetch()}
            />
          )
        ) : servers.data.items.length === 0 ? (
          <EmptyState framed title={t("personalMcp.empty")} />
        ) : (
          <RowList
            // The settings layout zeroes the row inset; a framed list needs it.
            className="[--werft-row-padding-x:var(--werft-space-4)]"
            aria-label={t("personalMcp.title")}
          >
            {servers.data.items.map((server) => (
              <ServerRow
                key={server.server_id}
                server={server}
                onOutcome={report}
              />
            ))}
          </RowList>
        )}
      </div>
    </Section>
  );
}

function ServerRow({
  server,
  onOutcome,
}: {
  readonly server: PersonalMcpConnection;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [dialog, setDialog] = useState<"none" | "consent" | "disconnect">(
    "none",
  );
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setDialog("none");
    setError(null);
  };
  const { name, connection } = server;
  const oauth = server.auth_kind === "oauth";
  const path = { params: { path: { id: server.server_id } } };
  const rules = {
    refusal: personalMcpRefusal,
    reread: (client: ApiClient) => [personalMcpKey(client)],
    after: "done" as const,
    // The token write must not wait in the mutation cache once settled.
    gcTime: 0,
  };

  const [held, leaveFor] = useLeave();
  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/linked-accounts/mcp-servers/{id}/oauth/start", path),
        );
        markMcpSignIn("user", server.server_id);
        return authorization_url;
      }),
    onError: (refusal) => setError(personalMcpRefusal(t, refusal)),
  });
  const save = useScreenWrite(
    (client, token: string) =>
      unwrap(
        client.PUT("/v1/linked-accounts/mcp-servers/{id}/token", {
          ...path,
          body: { token },
        }),
      ),
    rules,
    {
      onDone: () => {
        close();
        onOutcome({
          kind: "notice",
          text: t("personalMcp.bearerSaved", { name }),
        });
      },
      onRefused: setError,
    },
  );
  const disconnect = useScreenWrite(
    (client) =>
      unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/disconnect", path),
      ),
    rules,
    {
      onDone: (answer) => {
        close();
        onOutcome({
          kind: "notice",
          text: t(
            answer.revoked === false
              ? "personalMcp.disconnectedNotRevoked"
              : "personalMcp.disconnected",
            { name },
          ),
        });
      },
      onRefused: (text) => {
        close();
        onOutcome({ kind: "error", text });
      },
    },
  );
  // `held`: a start is on its way out; a second would replace its flow.
  const busy =
    held || start.isPending || save.isPending || disconnect.isPending;
  const fresh = connection.state === "none";
  const details = [
    connection.connected_at
      ? t("workspaceMcp.connectedAt") +
        ` ${formatTimestamp(connection.connected_at, locale)}`
      : null,
    oauth && connection.granted_scope
      ? `${t("workspaceMcp.grantedScope")} ${connection.granted_scope}`
      : null,
    server.bearer_last4
      ? `${t("workspaceMcp.lastFour")} ${server.bearer_last4}`
      : null,
  ].filter((line) => line !== null);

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
              {t(
                oauth ? "workspaceMcp.auth.oauth" : "workspaceMcp.auth.bearer",
              )}
            </Badge>
          </div>
          <Text as="span" variant="meta" className="wrap-anywhere">
            <Code>{server.url}</Code>
          </Text>
          {details.length > 0 ? (
            <Text as="span" variant="meta" className="wrap-anywhere">
              {details.join(" · ")}
            </Text>
          ) : null}
        </RowLines>
        {connection.state === "needs_reauth" &&
        connection.reauth_reason !== null ? (
          <Alert variant="amber">
            <AlertDescription>
              {t(`workspaceMcp.reauth.${connection.reauth_reason}`)}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1">
        <RowAction
          disabled={busy}
          aria-label={t(
            oauth
              ? fresh
                ? "personalMcp.connectFor"
                : "personalMcp.reconnectFor"
              : "personalMcp.bearerFor",
            { name },
          )}
          onClick={(event) => {
            onOutcome(null);
            setOpener(event.currentTarget);
            setDialog("consent");
          }}
        >
          {t(
            oauth
              ? fresh
                ? "personalMcp.connect"
                : "personalMcp.reconnect"
              : "personalMcp.bearer",
          )}
        </RowAction>
        {fresh ? null : (
          <RowAction
            variant="danger"
            disabled={busy}
            aria-label={t("personalMcp.disconnectFor", { name })}
            onClick={() => setDialog("disconnect")}
          >
            {t("personalMcp.disconnect")}
          </RowAction>
        )}
      </div>
      <FormDialog
        open={dialog === "consent"}
        onOpenChange={(open) => (open ? null : close())}
        pending={oauth ? held || start.isPending : save.isPending}
        opener={opener}
        title={t("personalMcp.consent.title", { name })}
        description={t("personalMcp.consent.intro")}
        error={error}
        submitLabel={t("personalMcp.consent.agree")}
        pendingLabel={t(oauth ? "personalMcp.connecting" : "settings.saving")}
        onSubmit={(form) => {
          setError(null);
          if (oauth) start.mutate();
          else
            save.mutate(
              String(form.get("token")),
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
        {oauth ? null : (
          <TokenInput
            label={t("personalMcp.bearerLabel")}
            name="token"
            hint={t("personalMcp.bearerHint")}
          />
        )}
      </FormDialog>
      <ConfirmDialog
        open={dialog === "disconnect"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("personalMcp.disconnectTitle", { name })}
        consequence={t("personalMcp.disconnectConsequence")}
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("personalMcp.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          disconnect.mutate(undefined);
        }}
      />
    </RowListItem>
  );
}
