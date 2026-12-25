import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  DisconnectPersonalMcpConnectionResponse,
  PersonalMcpConnection,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  ConfirmDialog,
  Heading,
  IconTile,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Text,
} from "@werft-ai/ui";
import { Plug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import {
  errorKey,
  isMessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import { FormDialog } from "./settings-entries.tsx";
import { MCP_STATE_BADGE, TokenInput } from "./workspace-mcp-servers.tsx";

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

const STATE_LABEL = {
  none: "personalMcp.state.none",
  active: "personalMcp.state.active",
  needs_reauth: "personalMcp.state.needs_reauth",
} as const;

const UNUSABLE_NOTE = {
  layer_off: "personalMcp.unusable.layer_off",
  no_agent: "personalMcp.unusable.no_agent",
} as const;

const personalMcpKey = (client: ApiClient) => scopedKey(client, "personal-mcp");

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

/**
 * The person's own account on each workspace MCP server they can connect one
 * to. `rowClass` and `itemClass` are the section's own row and inset.
 */
export function LinkedMcpServers({
  rowClass,
  itemClass,
  detailClass,
  onOutcome,
}: {
  readonly rowClass: string;
  readonly itemClass: string;
  readonly detailClass: string;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const servers = useQuery({
    queryKey: personalMcpKey(client),
    queryFn: () => unwrap(client.GET("/v1/linked-accounts/mcp-servers")),
  });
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

  const items = servers.data?.items ?? [];
  return (
    <li>
      <div className={rowClass}>
        <IconTile icon={Plug} size="two-line" />
        <RowLines>
          <Heading level={3}>{t("personalMcp.title")}</Heading>
          <Text as="span" variant="meta" className="block wrap-anywhere">
            {t(
              servers.isSuccess && items.length === 0
                ? "personalMcp.empty"
                : "personalMcp.use",
            )}
          </Text>
        </RowLines>
      </div>
      {servers.isPending ? (
        <div className={detailClass}>
          <StatusScreen kind="loading" />
        </div>
      ) : servers.isError ? (
        <div className={detailClass}>
          <LoadFailure
            error={servers.error}
            onRetry={() => void servers.refetch()}
          />
        </div>
      ) : items.length > 0 ? (
        <RowList
          variant="joined"
          framed={false}
          className="border-t"
          aria-label={t("personalMcp.title")}
        >
          {items.map((server) => (
            <ServerRow
              key={server.server_id}
              server={server}
              className={itemClass}
              onOutcome={onOutcome}
            />
          ))}
        </RowList>
      ) : null}
    </li>
  );
}

function ServerRow({
  server,
  className,
  onOutcome,
}: {
  readonly server: PersonalMcpConnection;
  readonly className: string;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [held, leaveFor] = useLeave();
  const [dialog, setDialog] = useState<
    "none" | "signIn" | "paste" | "disconnect"
  >("none");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { name, connection, unusable } = server;
  const path = { params: { path: { id: server.server_id } } };
  const open = (next: typeof dialog, from: HTMLElement) => {
    onOutcome(null);
    setFormError(null);
    setOpener(from);
    setDialog(next);
  };
  const close = () => setDialog("none");
  const reread = () =>
    queryClient.invalidateQueries({ queryKey: personalMcpKey(client) });
  const done = async (text: string) => {
    onOutcome({ kind: "notice", text });
    await reread();
    close();
  };
  // The list on screen may be old when a write is refused.
  const refused = (error: ApiError) => {
    close();
    onOutcome({ kind: "error", text: personalMcpRefusal(t, error) });
    void reread();
  };

  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const answer = await unwrap(
          client.POST("/v1/linked-accounts/mcp-servers/{id}/oauth/start", path),
        );
        markMcpSignIn(server.server_id, { kind: "person" });
        return answer.authorization_url;
      }),
    onError: (error) => setFormError(personalMcpRefusal(t, error)),
  });
  const save = useMutation<unknown, ApiError, string>({
    // The variables hold the token; keep them nowhere once the write ends.
    gcTime: 0,
    mutationFn: (token) =>
      unwrap(
        client.PUT("/v1/linked-accounts/mcp-servers/{id}/token", {
          ...path,
          body: { token },
        }),
      ),
    onSuccess: () => done(t("personalMcp.connected", { name })),
    onError: (error) => setFormError(personalMcpRefusal(t, error)),
  });
  const refresh = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/tools/refresh", path),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: () => done(t("personalMcp.refreshed", { name })),
    onError: refused,
  });
  const disconnect = useMutation<
    DisconnectPersonalMcpConnectionResponse,
    ApiError
  >({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/disconnect", path),
      ),
    onSuccess: (answer) =>
      done(
        t(
          answer.revoked === false
            ? "personalMcp.disconnectedNotRevoked"
            : "personalMcp.disconnected",
          { name },
        ),
      ),
    onError: refused,
  });
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held ||
    start.isPending ||
    save.isPending ||
    refresh.isPending ||
    disconnect.isPending;

  const { state, auth_kind: kind } = connection;
  const linked = state !== "none";
  // Linked rows offer no other way in, as Slack's: connecting again starts
  // from a disconnect, or from a sign-in that no longer works.
  const connects = unusable === undefined && state !== "active";
  const again = state === "needs_reauth";
  const details = [
    kind === "oauth"
      ? t("personalMcp.by.oauth")
      : kind === "bearer"
        ? t("personalMcp.by.bearer")
        : null,
    server.bearer_last4 === null
      ? null
      : t("personalMcp.lastFour", { last4: server.bearer_last4 }),
    server.tool_count == null
      ? null
      : t("workspaceMcp.tools", { count: String(server.tool_count) }),
  ].filter((line) => line !== null);
  const note =
    unusable !== undefined
      ? t(UNUSABLE_NOTE[unusable])
      : again
        ? t("personalMcp.reauth")
        : state === "active" && server.tool_count === null
          ? t("personalMcp.toolsUnread")
          : null;
  const consent = (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
      {CONSENT.map((line) => (
        <li key={line}>{t(line)}</li>
      ))}
    </ul>
  );

  return (
    <RowListItem className={className}>
      <RowLines>
        <span className="flex flex-wrap items-center gap-2">
          <Text as="span" weight="medium" className="wrap-anywhere">
            {name}
          </Text>
          <Badge
            variant={unusable === undefined ? MCP_STATE_BADGE[state] : "gray"}
          >
            {t(
              unusable === undefined
                ? STATE_LABEL[state]
                : "personalMcp.state.unusable",
            )}
          </Badge>
        </span>
        {details.length > 0 ? (
          <Text as="span" variant="meta" className="block wrap-anywhere">
            {details.join(" · ")}
          </Text>
        ) : null}
        {note === null ? null : (
          <Text as="span" variant="meta" className="block">
            {note}
          </Text>
        )}
      </RowLines>
      <div className="flex flex-wrap gap-1">
        {connects && server.accepted_auth_kinds.includes("oauth") ? (
          <RowAction
            disabled={busy}
            aria-label={t(
              again ? "personalMcp.signInAgainFor" : "personalMcp.signInFor",
              { name },
            )}
            onClick={(event) => open("signIn", event.currentTarget)}
          >
            {t(again ? "personalMcp.signInAgain" : "personalMcp.signIn")}
          </RowAction>
        ) : null}
        {connects && server.accepted_auth_kinds.includes("bearer") ? (
          <RowAction
            disabled={busy}
            aria-label={t("personalMcp.pasteFor", { name })}
            onClick={(event) => open("paste", event.currentTarget)}
          >
            {t("personalMcp.paste")}
          </RowAction>
        ) : null}
        {state === "active" && unusable === undefined ? (
          <RowAction
            disabled={busy}
            aria-label={t("personalMcp.refreshFor", { name })}
            onClick={() => refresh.mutate()}
          >
            {t("personalMcp.refresh")}
          </RowAction>
        ) : null}
        {linked ? (
          <RowAction
            variant="danger"
            disabled={busy}
            aria-label={t("personalMcp.disconnectFor", { name })}
            onClick={(event) => open("disconnect", event.currentTarget)}
          >
            {t("personalMcp.disconnect")}
          </RowAction>
        ) : null}
      </div>
      <FormDialog
        open={dialog === "signIn" || dialog === "paste"}
        onOpenChange={(next) => (next ? null : close())}
        pending={dialog === "paste" ? save.isPending : start.isPending || held}
        opener={opener}
        title={t("personalMcp.connectTitle", { name })}
        description={t("personalMcp.connectIntro")}
        error={formError}
        submitLabel={t(
          dialog === "paste"
            ? "personalMcp.agreePaste"
            : "personalMcp.agreeSignIn",
        )}
        pendingLabel={t(
          dialog === "paste" ? "settings.saving" : "personalMcp.leaving",
        )}
        onSubmit={(form) => {
          setFormError(null);
          if (dialog !== "paste") {
            start.mutate();
            return;
          }
          save.mutate(
            String(form.get("token")),
            // Detach the observer so the settled write and its token go now.
            { onSettled: () => save.reset() },
          );
        }}
      >
        {consent}
        {dialog === "paste" ? (
          <TokenInput
            label={t("personalMcp.pasteLabel")}
            name="token"
            hint={t("personalMcp.pasteHint")}
          />
        ) : null}
      </FormDialog>
      <ConfirmDialog
        open={dialog === "disconnect"}
        onOpenChange={(next) => (next ? null : close())}
        title={t("personalMcp.disconnectTitle", { name })}
        consequence={t(
          kind === "bearer"
            ? "personalMcp.disconnectPasted"
            : "personalMcp.disconnectSignIn",
        )}
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("personalMcp.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => disconnect.mutate()}
      />
    </RowListItem>
  );
}
