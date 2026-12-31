import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  DiscoverWorkspaceMcpServerResponse,
  WorkspaceMcpLeftOutReason,
  WorkspaceMcpServer,
  WorkspaceMcpServerList,
} from "@werft-ai/contracts";
import { GOOGLE_DRIVE_MCP, isGoogleDriveMcp } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  ChoiceList,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  OpenRow,
  PageHeadPart,
  Section,
  ServiceMark,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { WORKSPACE_MCP_RESERVED_NAMES } from "../auth/limits.ts";
import { ChoiceWindow } from "../components/choice-window.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  McpServerMark,
  mcpServerTitle,
} from "../components/mcp-server-mark.tsx";
import {
  mcpToolsUnreadSum,
  mcpToolsUnreadText,
} from "../components/mcp-tool-changes.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { AgentNames } from "../components/using-agents.tsx";
import {
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";
import {
  ConnectImported,
  PrivateAddressDialog,
  uncheckedState,
} from "./workspace-mcp-connect.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server the OAuth callback page just connected, announced once. */
    readonly workspaceMcpConnected?: string;
    /** The server its own page just deleted, announced once. */
    readonly workspaceMcpDeleted?: string;
  }
}

export const workspaceMcpServersKey = (client: ApiClient) =>
  scopedKey(client, "workspace-mcp-servers");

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

/** A kind this version does not know, from a later API, says so. */
export function authName(t: Translate, kind: string): string {
  return kind === "oauth" || kind === "bearer" || kind === "none"
    ? t(`workspaceMcp.auth.${kind}`)
    : t("workspaceMcp.auth.unsupported");
}

/** The levels in one order, whatever order the API keeps them in. */
export function layersText(
  t: Translate,
  layers: readonly (keyof typeof LAYER_NAMES)[],
): string {
  return CONNECTION_LAYERS.filter((layer) => layers.includes(layer))
    .map((layer) => t(LAYER_NAMES[layer]))
    .join(" · ");
}

export function WorkspaceMcpServers() {
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery(workspaceMcpServersQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [registering, setRegistering] = useState<"pick" | "address" | null>(
    null,
  );
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { server: asked } = useSearch({ strict: false });
  const askedId = servers.data?.items.find(({ name }) => name === asked)?.id;
  // Read from the history entry, not a mark taken once: on its way in from
  // the callback the screen mounts twice and the second would find it spent.
  const connected = useLocation({
    select: (location) => location.state.workspaceMcpConnected,
  });
  const deleted = useLocation({
    select: (location) => location.state.workspaceMcpDeleted,
  });
  useEffect(() => {
    if (connected !== undefined)
      setOutcome({
        kind: "notice",
        text: t("workspaceMcp.connected", { name: connected }),
      });
    else if (deleted !== undefined)
      setOutcome({
        kind: "notice",
        text: t("workspaceMcp.deleted", { name: deleted }),
      });
  }, [connected, deleted, t]);
  // The entry stops saying it at the next thing the person does here, so a
  // reload or Back after that does not bring it over newer news.
  const report = (next: Outcome | null) => {
    setOutcome(next);
    if (next === null && (connected ?? deleted) !== undefined)
      void navigate({
        to: ".",
        replace: true,
        state: ({
          workspaceMcpConnected: _,
          workspaceMcpDeleted: __,
          ...rest
        }) => rest,
      });
  };

  if (askedId !== undefined)
    return (
      <Navigate
        to="/settings/workspace/mcp-servers/$serverId"
        params={{ serverId: askedId }}
        replace
      />
    );
  return (
    <Section
      title={t("workspaceMcp.title")}
      description={t("workspaceMcp.description")}
      actions={
        <PageHeadPart at="actions">
          <Button
            type="button"
            onClick={(event) => {
              report(null);
              setOpener(event.currentTarget);
              setRegistering("pick");
            }}
          >
            <Plus aria-hidden="true" />
            {t("workspaceMcp.add")}
          </Button>
        </PageHeadPart>
      }
    >
      <div className="flex flex-col gap-[var(--werft-space-block)]">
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
          <ServersTable servers={servers.data.items} onOutcome={report} />
        )}
      </div>
      <PickServer
        open={registering === "pick"}
        servers={servers.data?.items ?? []}
        onClose={() => setRegistering(null)}
        onAddress={() => setRegistering("address")}
        opener={opener}
      />
      <RegisterServer
        names={servers.data?.items.map((server) => server.name) ?? []}
        open={registering === "address"}
        onOpenChange={(open) => (open ? null : setRegistering(null))}
        onOutcome={report}
        opener={opener}
      />
    </Section>
  );
}

/** A write on one server, then the list read again: a refusal may be over what someone else saved. */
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
      after: "settled",
      // Some writes carry a credential; a settled one must not wait in the
      // mutation cache for its five-minute collection.
      gcTime: 0,
    },
    handlers,
  );
}

/** A server as the list answers it: with the agents it is on for. */
export type ListedMcpServer = WorkspaceMcpServerList["items"][number];

function ServersTable({
  servers,
  onOutcome,
}: {
  readonly servers: readonly ListedMcpServer[];
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  // The column is there only while an imported server waits for someone.
  const connects = servers.some((server) => server.unchecked);
  return (
    <TableContainer label={t("workspaceMcp.title")} framed>
      <Table aria-label={t("workspaceMcp.title")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={4}>
              {t("workspaceMcp.column.server")}
            </TableHead>
            <TableHead scope="col" ratio={2}>
              {t("workspaceMcp.column.state")}
            </TableHead>
            <TableHead scope="col" ratio={1.5}>
              {t("workspaceMcp.column.auth")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="nowrap">
              {t("workspaceMcp.column.tools")}
            </TableHead>
            <TableHead scope="col" ratio={2}>
              {t("usingAgents.title")}
            </TableHead>
            <TableHead scope="col" ratio={2.5}>
              {t("workspaceMcp.layers")}
            </TableHead>
            {connects ? (
              <TableHead scope="col" ratio={0} variant="nowrap">
                <span className="sr-only">{t("workspaceMcp.connect")}</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {servers.map((server) => (
            <ServerRow
              key={server.id}
              server={server}
              connect={connects ? onOutcome : null}
            />
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

const STATE_DOT = {
  none: "idle",
  active: "done",
  needs_reauth: "wait",
} as const satisfies Record<keyof typeof MCP_STATE_BADGE, StatusDotStatus>;

function ServerRow({
  server,
  connect,
}: {
  readonly server: ListedMcpServer;
  readonly connect: ((outcome: Outcome | null) => void) | null;
}) {
  const { t } = useI18n();
  const { state, account } = server.connection;
  const toolsUnread = mcpToolsUnreadText(t, server.tools_unread);
  const changed = mcpToolsUnreadSum(t, server.tools_unread);
  const auth = account?.service_account
    ? t("drive.key")
    : authName(t, server.auth_kind);
  const tools = server.unchecked
    ? t("workspaceMcp.unchecked.toolsUnread")
    : server.tools.length;
  const layers =
    server.auth_kind === "none" || !server.connection_layers
      ? null
      : layersText(t, server.connection_layers);
  return (
    <TableRow>
      <TableCell
        className="whitespace-normal py-2"
        summary={
          <TableFacts
            oneLine
            facts={[
              // First, where the line's end is never cut off it.
              changed && <Badge variant="blue">{changed}</Badge>,
              // Beside [Connect] a phone has no room for it.
              server.unchecked && t(uncheckedState(server)),
              server.session_left_out && t("workspaceMcp.leftOut.short"),
              auth,
              server.unchecked
                ? tools
                : `${t("workspaceMcp.column.tools")} ${tools}`,
              server.agents?.length ? (
                <AgentNames key="agents" agents={server.agents} short />
              ) : null,
            ]}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <McpServerMark id={server.id} server={server} size="cell" />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 as-rows:flex-nowrap">
            <TextLink
              asChild
              variant="table"
              className="wrap-anywhere text-foreground as-rows:truncate"
            >
              <Link
                to="/settings/workspace/mcp-servers/$serverId"
                params={{ serverId: server.id }}
              >
                {mcpServerTitle(server)}
              </Link>
            </TextLink>
            {/* The server's page says it where a row is two lines. */}
            <Text
              as="span"
              variant="meta"
              className="wrap-anywhere as-rows:hidden"
            >
              {new URL(server.url).host}
            </Text>
          </span>
        </span>
      </TableCell>
      <TableCell keepOnPhone={!server.unchecked} className="whitespace-normal">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {server.unchecked ? (
            <StatusText status="wait">{t(uncheckedState(server))}</StatusText>
          ) : (
            <StatusText status={STATE_DOT[state]}>
              {t(`workspaceMcp.state.${state}`)}
            </StatusText>
          )}
          {server.session_left_out ? (
            <Badge variant="amber" className="as-rows:hidden">
              {t("workspaceMcp.leftOut.short")}
            </Badge>
          ) : null}
          {/* On a phone it is with the facts: here it would take the name's room. */}
          {toolsUnread === null ? null : (
            <span className="max-md:hidden">
              <Badge variant="blue">{toolsUnread}</Badge>
            </span>
          )}
        </span>
      </TableCell>
      <TableCell className="whitespace-normal">{auth}</TableCell>
      <TableCell variant="nowrap">{tools}</TableCell>
      <TableCell className="whitespace-normal">
        <AgentNames agents={server.agents} />
      </TableCell>
      <TableCell className="whitespace-normal">{layers ?? "—"}</TableCell>
      {connect === null ? null : (
        <TableCell keepOnPhone={server.unchecked === true} variant="nowrap">
          {server.unchecked ? (
            <ConnectImported server={server} onOutcome={connect} />
          ) : null}
        </TableCell>
      )}
    </TableRow>
  );
}

export const CONNECTION_KINDS = ["bearer", "oauth"] as const;
export const CONNECTION_LAYERS = ["workspace", "agent", "user"] as const;
export const LAYER_NAMES = {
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
export function TakenBoxes<T extends string>({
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
    /** What the server took when the first box changed. */
    read: T[],
    acknowledge: { acknowledge_disconnects?: true },
  ) => Promise<{ receipt_id: string | null }>;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState<{ chosen: T[]; read: T[] } | null>(null);
  // How many connections the save disconnects, once the API has said so.
  const [disconnects, setDisconnects] = useState<number | null>(null);
  const now = values.filter((value) => taken.includes(value));
  const { chosen, read } = edited ?? { chosen: now, read: now };
  const reset = () => {
    setError(null);
    setEdited(null);
    setDisconnects(null);
  };
  const save = useServerWrite(
    (client, input: { chosen: T[]; read: T[]; acknowledge: boolean }) =>
      put(
        client,
        input.chosen,
        input.read,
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
          // The boxes go to what is saved now, to be looked at first.
          if (isApiError(failure, "VERSION_MISMATCH")) reset();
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
        save.mutate({ chosen, read, acknowledge: disconnects !== null });
      }}
    >
      {values.map((value) => (
        <Field key={value} orientation="horizontal">
          <Checkbox
            id={`${fieldId}-${value}`}
            checked={chosen.includes(value)}
            disabled={save.isPending}
            onCheckedChange={(on) => {
              setEdited({
                chosen: values.filter((other) =>
                  other === value ? on === true : chosen.includes(other),
                ),
                read,
              });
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

/** Whose connections the server takes; an API from before the choice shows none. */
export function LayerBoxes({
  server,
  ...window
}: {
  readonly server: WorkspaceMcpServer;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { connection_layers: layers } = server;
  if (!layers) return null;
  return (
    <TakenBoxes
      of="layers"
      name={mcpServerTitle(server)}
      values={CONNECTION_LAYERS}
      taken={layers}
      label={(layer) => t(LAYER_NAMES[layer])}
      put={(client, chosen, read, acknowledge) =>
        unwrap(
          client.PUT("/v1/workspace/mcp-servers/{id}/connection-layers", {
            params: { path: { id: server.id } },
            body: {
              connection_layers: chosen,
              expected_connection_layers: read,
              ...acknowledge,
            },
          }),
        )
      }
      {...window}
    />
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
  const { t } = useI18n();
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        name={name}
        type="password"
        required={required}
        minLength={8}
        maxLength={16 * 1024}
        // The API's rule, told at the field it is about.
        onInput={(event) => {
          const { value } = event.currentTarget;
          event.currentTarget.setCustomValidity(
            /[^\x21-\x7e]/.test(value) ? t("workspaceMcp.tokenCharacters") : "",
          );
        }}
        autoComplete="off"
        spellCheck={false}
      />
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}

export function ReplaceToken({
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

export function SetClient({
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

type RegisterBody = { name: string; url: string } & (
  | {
      auth_kind: "bearer";
      token: string;
      accepted_auth_kinds?: (typeof CONNECTION_KINDS)[number][];
    }
  | {
      auth_kind: "oauth";
      scope?: string;
      accepted_auth_kinds?: (typeof CONNECTION_KINDS)[number][];
    }
  | { auth_kind: "none" }
);

/** The first step of registering: a service ready to use, or an address to enter. */
function PickServer({
  open,
  servers,
  onClose,
  onAddress,
  opener,
}: {
  readonly open: boolean;
  readonly servers: readonly ListedMcpServer[];
  readonly onClose: () => void;
  readonly onAddress: () => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const taken = servers.some(({ url }) => isGoogleDriveMcp(url));
  const add = useServerWrite(
    async (client, { name, url, scope }: typeof GOOGLE_DRIVE_MCP) => {
      const server = await unwrap(
        client.POST("/v1/workspace/mcp-servers", {
          body: { name, url, scope, auth_kind: "oauth" },
        }),
      );
      // Google's servers ask a person themselves before a file is trashed or a
      // shared one changed. Refused, it stays at reading, as its page shows.
      await client
        .PUT("/v1/workspace/mcp-servers/{id}/tools", {
          params: { path: { id: server.id } },
          body: {
            tool_default: "allow_all",
            tool_choices: {},
            expected_tool_default: server.tool_default,
            expected_tool_choices: {},
          },
        })
        .catch(() => undefined);
      return server;
    },
    {
      onDone: (server) => {
        onClose();
        void navigate({
          to: "/settings/workspace/mcp-servers/$serverId",
          params: { serverId: server.id },
        });
      },
      onRefused: setError,
    },
  );
  return (
    <ChoiceWindow
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      opener={opener}
      title={t("mcpRegister.title")}
      description={t("mcpRegister.description")}
      error={error}
      busy={add.isPending}
      closeLabel={t("common.cancel")}
    >
      <ChoiceList aria-label={t("mcpRegister.title")}>
        <OpenRow
          mark={<ServiceMark name="Google Drive" brand="google_drive" />}
          title="Google Drive"
          description={t(
            add.isPending
              ? "mcpRegister.adding"
              : taken
                ? "mcpRegister.taken"
                : "drive.kinds",
          )}
          disabled={taken || add.isPending}
          onOpen={() => {
            setError(null);
            add.mutate(GOOGLE_DRIVE_MCP);
          }}
        />
        <OpenRow
          title={t("mcpRegister.address")}
          description={t("mcpRegister.addressBody")}
          disabled={add.isPending}
          onOpen={() => {
            setError(null);
            onAddress();
          }}
        />
      </ChoiceList>
    </ChoiceWindow>
  );
}

const unacknowledged = (refusal: ApiError) =>
  reasonCode(refusal) === "private_address_unacknowledged";

function RegisterServer({
  open,
  names,
  onOpenChange,
  onOutcome,
  opener,
}: {
  readonly open: boolean;
  /** The names the workspace's servers have. */
  readonly names: readonly string[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onOutcome: (outcome: Outcome) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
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
  // The private address the person said they run; another one is asked about.
  const [confirmed, setConfirmed] = useState<string | null>(null);
  // The request the server answered as private, sent again once confirmed.
  const [held, setHeld] = useState<{
    readonly url: string;
    /** What to register; none while the address is only being checked. */
    readonly body?: RegisterBody;
  } | null>(null);
  const reset = () => {
    setUrl("");
    setName("");
    setFound(null);
    setConfirmed(null);
    setHeld(null);
    setError(null);
    setAlsoOauth(true);
    setAlsoBearer(false);
  };
  const discover = useMutation<
    DiscoverWorkspaceMcpServerResponse,
    ApiError,
    { url: string; acknowledge_private?: true }
  >({
    mutationFn: (body) =>
      unwrap(client.POST("/v1/workspace/mcp-servers/discover", { body })),
    onSuccess: (answer, asked) => {
      setHeld(null);
      setConfirmed(asked.acknowledge_private ? answer.url : null);
      setFound(answer);
      setUrl(answer.url);
      setKind(answer.oauth === null ? "bearer" : "oauth");
    },
    onError: (failure, asked) => {
      if (unacknowledged(failure)) {
        setHeld({ url: asked.url });
        return;
      }
      setHeld(null);
      setError(workspaceMcpRefusal(t, failure, role));
    },
  });
  const create = useServerWrite(
    (api, body: RegisterBody & { acknowledge_private?: true }) =>
      unwrap(api.POST("/v1/workspace/mcp-servers", { body })),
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
      onRefused: (text, refusal) => {
        if (unacknowledged(refusal)) return;
        setHeld(null);
        setError(text);
      },
    },
  );
  const register = (body: RegisterBody, sure = confirmed === body.url) =>
    create.mutate(
      { ...body, ...(sure ? { acknowledge_private: true } : {}) },
      {
        onError: (refusal) => {
          if (unacknowledged(refusal)) setHeld({ url: body.url, body });
        },
        // The settled write and its token leave the mutation cache.
        onSettled: () => create.reset(),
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
      blocked={
        found !== null && names.includes(name)
          ? t("workspaceMcp.error.ALREADY_EXISTS")
          : false
      }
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
          discover.mutate({ url: url.trim() });
          return;
        }
        if (WORKSPACE_MCP_RESERVED_NAMES.includes(name)) {
          setError(t("workspaceMcp.error.name_reserved"));
          return;
        }
        if (kind === "none") {
          register({ name, url: found.url, auth_kind: "none" });
          return;
        }
        if (kind === "bearer") {
          register({
            name,
            url: found.url,
            auth_kind: "bearer",
            token: String(form.get("token")),
            ...(alsoOauth && found.oauth !== null
              ? { accepted_auth_kinds: [...CONNECTION_KINDS] }
              : {}),
          });
          return;
        }
        const scope = String(form.get("scope") ?? "").trim();
        register({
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
            setName("");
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
              onChange={(event) => setName(event.target.value.trim())}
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
      <PrivateAddressDialog
        url={held?.url ?? null}
        busy={discover.isPending || create.isPending}
        onCancel={() => setHeld(null)}
        onConfirm={() => {
          if (held === null) return;
          setError(null);
          if (held.body === undefined)
            discover.mutate({ url: held.url, acknowledge_private: true });
          else register(held.body, true);
        }}
      />
    </FormDialog>
  );
}
