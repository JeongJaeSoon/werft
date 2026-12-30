import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { LinkedAccount, PersonalMcpConnection } from "@werft-ai/contracts";
import { FOLLOW_UP_WAKING } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  ChoiceList,
  ConfirmDialog,
  EmptyState,
  formatTableDateTime,
  KeyValueList,
  OpenRow,
  RowList,
  ServiceMark,
  SettingsSection,
  StatusText,
  Text,
} from "@werft-ai/ui";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { linkedAccountsQuery, queryKeysOf } from "../api/queries.ts";
import { useMe, useRole } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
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
import { StatusScreen } from "../components/status-screen.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { useAppServices } from "../services.tsx";
import { linkRefusal } from "./link-callback.tsx";
import {
  ConnectMcpAccount,
  connectedText,
  connectingText,
  connectsAgain,
  McpAccountWindow,
  personalMcpKey,
  personalMcpQuery,
  personalMcpRefusal,
  usePersonalMcpConnected,
  waysInto,
} from "./linked-mcp.tsx";

// The hash of the links that open this section.
const SECTION_ID = "linked-accounts";

const SERVICES = ["github", "slack"] as const;
type Service = (typeof SERVICES)[number];

const SERVICE_NAMES = { github: "GitHub", slack: "Slack" } as const;

/** One connected account, whichever list it came in. */
type Row =
  | {
      readonly kind: "service";
      readonly id: string;
      readonly service: Service;
      readonly account: LinkedAccount;
    }
  | {
      readonly kind: "mcp";
      readonly id: string;
      readonly server: PersonalMcpConnection;
    };

/** It no longer works until the person connects it again. */
const stopped = (row: Row): boolean =>
  row.kind === "service"
    ? row.account.status === "stale"
    : connectsAgain(row.server);

/** The caller's accounts on other services, MCP servers among them. */
export function LinkedAccounts() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const accounts = useQuery(linkedAccountsQuery(client));
  const servers = useQuery(personalMcpQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  usePersonalMcpConnected(setOutcome);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [connecting, setConnecting] = useState<PersonalMcpConnection | null>(
    null,
  );
  const [confirming, setConfirming] = useState<Row | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A failed reread keeps the old data, which may show what is already gone.
  const linked = accounts.isSuccess ? accounts.data.items : [];
  const mcp = servers.isSuccess ? servers.data.items : [];
  const rows: Row[] = [
    ...SERVICES.flatMap((service) =>
      linked
        .filter(
          ({ provider, status }) =>
            provider === service && status !== "revoked",
        )
        .map((account) => ({
          kind: "service" as const,
          id: account.id,
          service,
          account,
        })),
    ),
    ...mcp
      .filter(({ connection }) => connection.state !== "none")
      .map((server) => ({
        kind: "mcp" as const,
        id: server.server_id,
        server,
      })),
  ];
  const ordered = [
    ...rows.filter(stopped),
    ...rows.filter((row) => !stopped(row)),
  ];
  const left = {
    services: accounts.isSuccess
      ? SERVICES.filter(
          (service) =>
            !rows.some(
              (row) => row.kind === "service" && row.service === service,
            ),
        )
      : [],
    servers: mcp.filter(
      ({ connection, unusable }) =>
        connection.state === "none" && unusable === undefined,
    ),
  };
  const leftCount = left.services.length + left.servers.length;
  const opened = rows.find(({ id }) => id === openedId) ?? null;

  // A link opens the page at one server, with what connecting it asks.
  const { server: asked } = useSearch({ strict: false });
  const [shownFor, setShownFor] = useState<string>();
  const at = mcp.find(({ name }) => name === asked);
  if (at !== undefined && shownFor !== asked) {
    setShownFor(asked);
    if (at.connection.state !== "none" && !connectsAgain(at))
      setOpenedId(at.server_id);
    else if (waysInto(at).length > 0) setConnecting(at);
    // Its row there says who has to set it up first.
    else setPicking(true);
  }

  const focusedRow = useFocusOfLeavingRow(listRef, headingRef);

  const unlink = useMutation<{ notRevoked: boolean }, ApiError, Row>({
    mutationFn: async (row) => {
      const path = { params: { path: { id: row.id } } };
      if (row.kind === "service") {
        await unwrap(client.DELETE("/v1/linked-accounts/{id}", path));
        return { notRevoked: false };
      }
      const answer = await unwrap(
        client.POST("/v1/linked-accounts/mcp-servers/{id}/disconnect", path),
      );
      return { notRevoked: answer.revoked === false };
    },
    onMutate: () => setOutcome(null),
    onSuccess: (answer, row) =>
      setOutcome({
        kind: "notice",
        text:
          row.kind === "service"
            ? t(
                row.service === "github"
                  ? "linked.github.unlinked"
                  : "linked.unlinked",
              )
            : t(
                answer.notRevoked
                  ? "personalMcp.disconnectedNotRevoked"
                  : "personalMcp.disconnected",
                { name: mcpServerTitle(row.server) },
              ),
      }),
    onError: (error, row) =>
      setOutcome({
        kind: "error",
        text:
          row.kind === "service"
            ? linkRefusal(t, error, role)
            : personalMcpRefusal(t, error),
      }),
    onSettled: (_, error, row) =>
      row.kind === "mcp"
        ? queryClient.invalidateQueries({ queryKey: personalMcpKey(client) })
        : error
          ? undefined
          : queryClient.invalidateQueries({
              queryKey: queryKeysOf(client).linkedAccounts,
            }),
  });
  const unlinking = unlink.isPending ? unlink.variables.id : undefined;

  // The dialog closes before the answer, unlike other confirmations: focus
  // goes back to the row first, and moves on when the row leaves, so several
  // can overlap. Restored here rather than by the dialog, whose return can
  // come after a fast answer has already taken the row away.
  const [confirmed, setConfirmed] = useState<Row | null>(null);
  const { mutate } = unlink;
  useEffect(() => {
    if (confirmed === null || confirming !== null) return;
    setConfirmed(null);
    focusedRow.focus(confirmed.id);
    mutate(confirmed);
  }, [confirmed, confirming, mutate, focusedRow]);

  const loading = accounts.isPending || servers.isPending;
  const failures: ReactNode[] = [
    accounts.isError ? (
      isApiError(accounts.error, "FORBIDDEN") ? (
        <FormError key="accounts">
          {linkRefusal(t, accounts.error, role)}
        </FormError>
      ) : (
        <LoadFailure
          key="accounts"
          error={accounts.error}
          onRetry={() => void accounts.refetch()}
        />
      )
    ) : null,
    servers.isError ? (
      <LoadFailure
        key="servers"
        error={servers.error}
        onRetry={() => void servers.refetch()}
      />
    ) : null,
  ].filter((failure) => failure !== null);

  return (
    <SettingsSection
      id={SECTION_ID}
      tabIndex={-1}
      title={t("menu.linkedAccounts")}
      titleRef={headingRef}
      description={t("linked.intro")}
      actions={
        // Kept with nothing left, so the keyboard has somewhere to return to
        // after the last one is connected.
        loading || (accounts.isError && servers.isError) ? null : (
          <Button
            type="button"
            variant="outline"
            onClick={(event) => {
              setOutcome(null);
              setOpener(event.currentTarget);
              setPicking(true);
            }}
          >
            {leftCount === 0
              ? t("drive.connect")
              : t("linked.connectLeft", { count: String(leftCount) })}
          </Button>
        )
      }
    >
      <OutcomeLine outcome={outcome} live />
      {loading ? <StatusScreen kind="loading" /> : null}
      {failures}
      {loading || (ordered.length === 0 && failures.length > 0) ? null : (
        <>
          {ordered.length === 0 ? (
            <EmptyState
              framed
              size="sm"
              title={t("linked.empty")}
              description={t("linked.emptyBody")}
            />
          ) : (
            <RowList
              ref={listRef}
              variant="joined"
              aria-label={t("menu.linkedAccounts")}
            >
              {ordered.map((row) => (
                <AccountRow
                  key={row.id}
                  row={row}
                  onOpen={(from) => {
                    // On its way out: nothing to open, and focus stays here
                    // to move on when the row leaves.
                    if (row.id === unlinking) return;
                    setOutcome(null);
                    setOpener(from);
                    setOpenedId(row.id);
                  }}
                />
              ))}
            </RowList>
          )}
        </>
      )}
      <ConnectAccount
        open={picking}
        services={left.services}
        linkable={accounts.data?.linkable_providers}
        servers={left.servers}
        onClose={() => setPicking(false)}
        onServer={(server) => {
          setPicking(false);
          setConnecting(server);
        }}
        opener={opener}
      />
      <ConnectMcpAccount
        server={connecting}
        onClose={() => setConnecting(null)}
        onOutcome={setOutcome}
        opener={opener}
      />
      {opened === null ? null : opened.kind === "service" ? (
        <ServiceWindow
          row={opened}
          noticeTeam={accounts.data?.notice_team}
          onClose={() => setOpenedId(null)}
          onUnlink={() => {
            setOpenedId(null);
            setConfirming(opened);
          }}
          opener={opener}
        />
      ) : (
        <McpAccountWindow
          server={opened.server}
          onClose={() => setOpenedId(null)}
          onConnect={() => {
            setOpenedId(null);
            setConnecting(opened.server);
          }}
          onDisconnect={() => {
            setOpenedId(null);
            setConfirming(opened);
          }}
          opener={opener}
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        {...unlinkWords(t, locale, confirming)}
        confirmLabel={t("linked.unlink")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        fallbackFocus={() => opener}
        onConfirm={() => {
          if (!confirming) return;
          setConfirmed(confirming);
          setConfirming(null);
        }}
      />
    </SettingsSection>
  );
}

/**
 * Focus that fell to the page with its row goes to the nearest row left below
 * it, else above it, else the heading of the emptied list.
 */
function useFocusOfLeavingRow(
  listRef: { readonly current: HTMLUListElement | null },
  headingRef: { readonly current: HTMLHeadingElement | null },
) {
  // The account whose row holds focus, until focus or a press goes elsewhere.
  // Its row leaving takes focus with it, which fires neither event.
  const focused = useRef<string | null>(null);
  const shownIds = useRef<readonly string[]>([]);
  useEffect(() => {
    const track = (event: Event) => {
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("li[data-account]")
          : null;
      focused.current =
        row && listRef.current?.contains(row)
          ? (row.dataset.account ?? null)
          : null;
    };
    const stop = new AbortController();
    for (const type of ["focusin", "pointerdown"]) {
      document.addEventListener(type, track, {
        capture: true,
        signal: stop.signal,
      });
    }
    return () => stop.abort();
  }, [listRef]);

  useLayoutEffect(() => {
    // Rows as drawn: a failed reread keeps the data but draws no list.
    const rows = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("li[data-account]") ??
        []),
    ];
    const ids = rows.map((row) => row.dataset.account ?? "");
    const before = shownIds.current;
    shownIds.current = ids;
    const gone = focused.current;
    if (!gone || ids.includes(gone)) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    const at = before.indexOf(gone);
    const next = [
      ...before.slice(at + 1),
      ...before.slice(0, Math.max(at, 0)).reverse(),
    ].find((id) => ids.includes(id));
    (next
      ? rows[ids.indexOf(next)]?.querySelector("button")
      : headingRef.current
    )?.focus();
  });

  const [handle] = useState(() => ({
    focus: (id: string) =>
      listRef.current
        ?.querySelector<HTMLElement>(`li[data-account="${id}"] button`)
        ?.focus(),
  }));
  return handle;
}

function AccountRow({
  row,
  onOpen,
}: {
  readonly row: Row;
  readonly onOpen: (from: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const shown =
    row.kind === "service"
      ? {
          mark: (
            <ServiceMark
              name={SERVICE_NAMES[row.service]}
              brand={row.service}
            />
          ),
          title: SERVICE_NAMES[row.service],
          description: accountName(row.account, t),
        }
      : {
          mark: <McpServerMark id={row.id} server={row.server} />,
          title: mcpServerTitle(row.server),
          description: connectedText(t, row.server),
        };
  // A row that works says nothing about it.
  const state = stopped(row)
    ? ([
        "wait",
        row.kind === "mcp" ? "linked.signInAgain" : "linked.again",
      ] as const)
    : row.kind === "service"
      ? null
      : row.server.unusable !== undefined
        ? (["idle", "personalMcp.state.unusable"] as const)
        : row.server.tool_count === null
          ? (["wait", "linked.mcp.toolsUnread"] as const)
          : null;
  const toolsUnread =
    row.kind === "mcp" ? mcpToolsUnreadText(t, row.server.tools_unread) : null;
  return (
    <OpenRow
      inset
      data-account={row.id}
      {...shown}
      badge={
        state !== null ? (
          <StatusText status={state[0]} className="flex-none text-description">
            {t(state[1])}
          </StatusText>
        ) : row.kind === "mcp" && toolsUnread !== null ? (
          <>
            <Badge variant="blue" className="md:hidden">
              {mcpToolsUnreadSum(t, row.server.tools_unread)}
            </Badge>
            <Badge variant="blue" className="max-md:hidden">
              {toolsUnread}
            </Badge>
          </>
        ) : null
      }
      onOpen={(event) => onOpen(event.currentTarget)}
    />
  );
}

/** What is not connected yet, and why one of them cannot be. */
function ConnectAccount({
  open,
  services,
  linkable,
  servers,
  onClose,
  onServer,
  opener,
}: {
  readonly open: boolean;
  readonly services: readonly Service[];
  /** Absent from an older API; the start then answers why it cannot. */
  readonly linkable: readonly string[] | undefined;
  readonly servers: readonly PersonalMcpConnection[];
  readonly onClose: () => void;
  readonly onServer: (server: PersonalMcpConnection) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { leave } = useAppServices();
  const role = useRole();
  const user = useMe()?.user;
  const [error, setError] = useState<string | null>(null);
  const start = useMutation<{ authorize_url: string }, ApiError, Service>({
    mutationFn: (service) =>
      service === "github"
        ? unwrap(client.POST("/v1/linked-accounts/github/start"))
        : unwrap(client.POST("/v1/linked-accounts/slack/start")),
    onMutate: () => setError(null),
    onSuccess: ({ authorize_url }) => leave(authorize_url),
    onError: (refusal) => setError(linkRefusal(t, refusal, role)),
  });
  return (
    <ChoiceWindow
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      opener={opener}
      title={t("drive.connect")}
      description={t("linked.connectBody")}
      error={error}
    >
      {services.length + servers.length === 0 ? (
        <Text as="p">{t("linked.noneLeft")}</Text>
      ) : null}
      <ChoiceList aria-label={t("drive.connect")}>
        {services.map((service) => {
          const unset = linkable?.includes(service) === false;
          // Not held after success: back from the service (bfcache) must be
          // able to start again.
          const leaving = start.isPending && start.variables === service;
          return (
            <OpenRow
              key={service}
              mark={
                <ServiceMark name={SERVICE_NAMES[service]} brand={service} />
              }
              title={SERVICE_NAMES[service]}
              wrap
              description={t(
                leaving
                  ? LEAVING[service]
                  : unset
                    ? UNSET[service]
                    : USE[service],
              )}
              disabled={unset || start.isPending}
              onOpen={() => start.mutate(service)}
            />
          );
        })}
        {servers.map((server) => (
          <OpenRow
            key={server.server_id}
            mark={<McpServerMark id={server.server_id} server={server} />}
            title={mcpServerTitle(server)}
            wrap
            description={connectingText(t, server)}
            disabled={waysInto(server).length === 0 || start.isPending}
            onOpen={() => onServer(server)}
          />
        ))}
      </ChoiceList>
      {/* The page a link in Slack opens: whose accounts these become. */}
      {user ? (
        <Text variant="meta" className="wrap-anywhere">
          {t("linked.signedInAs", {
            name: user.display_name,
            email: user.email,
          })}
        </Text>
      ) : null}
    </ChoiceWindow>
  );
}

const USE = {
  github: "linked.use.github",
  slack: "linked.use.slack",
} as const;
const UNSET = {
  github: "linked.github.unset",
  slack: "linked.slack.unset",
} as const;
const LEAVING = {
  github: "linked.github.starting",
  slack: "linked.starting",
} as const;

/** What a linked GitHub or Slack account's row opens. */
function ServiceWindow({
  row,
  noticeTeam,
  onClose,
  onUnlink,
  opener,
}: {
  readonly row: Extract<Row, { kind: "service" }>;
  /** The Slack team security notices go out in, while the app is installed. */
  readonly noticeTeam: string | undefined;
  readonly onClose: () => void;
  readonly onUnlink: () => void;
  readonly opener: HTMLElement | null;
}) {
  const { t, locale } = useI18n();
  const { account, service } = row;
  const details: (readonly [label: string, value: string] | null)[] = [
    [t("drive.details.email"), accountName(account, t)],
    ...(service === "slack"
      ? ([
          [t("linked.slackUserId"), account.external_user_id],
          [t("linked.slackTeamId"), account.external_tenant],
        ] as const)
      : account.external_user_name
        ? ([
            [
              t("linked.github.coAuthor"),
              `Co-authored-by: ${account.external_user_name} <${noreplyOf(account)}>`,
            ],
          ] as const)
        : []),
    [
      t("linked.verified"),
      formatTableDateTime(account.verified_at, locale, { dateAlone: true }),
    ],
    service === "slack" &&
    account.status === "active" &&
    account.external_tenant === noticeTeam
      ? [t("linked.slackNotices"), t("linked.slackNoticesBody")]
      : null,
  ];
  return (
    <ChoiceWindow
      open
      onClose={onClose}
      opener={opener}
      title={SERVICE_NAMES[service]}
      actions={
        <Button type="button" variant="danger" onClick={onUnlink}>
          {t("linked.unlink")}
        </Button>
      }
    >
      {account.status === "stale" ? (
        <Text as="p">{t("linked.stale")}</Text>
      ) : service === "github" ? (
        <Text as="p">{t("linked.github.author")}</Text>
      ) : null}
      <KeyValueList
        variant="grid"
        stack="sm"
        items={details.flatMap((detail) =>
          detail === null
            ? []
            : [
                {
                  label: detail[0],
                  value: <span className="wrap-anywhere">{detail[1]}</span>,
                },
              ],
        )}
      />
    </ChoiceWindow>
  );
}

/** What the last question says before an account goes. */
function unlinkWords(t: Translate, locale: string, row: Row | null) {
  if (row?.kind === "mcp")
    return {
      title: t("personalMcp.disconnectTitle", {
        name: mcpServerTitle(row.server),
      }),
      consequence: t(
        row.server.connection.auth_kind === "bearer"
          ? "personalMcp.disconnectPasted"
          : "personalMcp.disconnectSignIn",
      ),
    };
  return {
    title: t(
      row?.service === "github"
        ? "linked.github.unlinkTitle"
        : "linked.unlinkTitle",
    ),
    consequence:
      row?.service === "github"
        ? t("linked.github.unlinkHint")
        : slackUnlinkHint(t, locale),
    target: row ? accountName(row.account, t) : undefined,
  };
}

/** What stops with a Slack link; the look back is named while one wakes. */
export function slackUnlinkHint(
  t: Translate,
  locale: string,
  waking: typeof FOLLOW_UP_WAKING = FOLLOW_UP_WAKING,
): string {
  return [
    t("linked.unlinkHint"),
    ...(waking === "on" ? [t("linked.unlinkLooksBack")] : []),
    t("linked.unlinkAgain"),
  ].join(locale === "ja" ? "" : " ");
}

/** The account as its row names it, in one line. */
function accountName(account: LinkedAccount, t: Translate): string {
  if (account.provider === "github")
    return account.external_user_name ?? account.external_user_id;
  const ids = { user: account.external_user_id, team: account.external_tenant };
  return account.external_user_name === null &&
    account.external_tenant_name === null
    ? t("linked.slackAccount", ids)
    : t("linked.slackNamed", {
        user: account.external_user_name ?? ids.user,
        team: account.external_tenant_name ?? ids.team,
      });
}

// GitHub's address for the account whatever its email settings; the same
// rule the server applies (contracts githubNoreplyEmail).
const noreplyOf = (account: LinkedAccount) =>
  `${account.external_user_id}+${account.external_user_name ?? ""}@users.noreply.github.com`;
