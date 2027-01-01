import { useQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationRuntimeTokenView,
  RevokeConversationRuntimeTokenResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  EmptyState,
  formatTableDateTime,
  Page,
  RowAction,
  RowList,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { refusalText, useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  type ScreenWriteRules,
  useScreenWrite,
} from "../components/screen-write.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import {
  responseServersKey,
  responseServersQuery,
  UnansweredAlert,
} from "../components/unanswered-agents.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { ConcurrentConversations } from "./concurrent-conversations.tsx";

const PERMISSION = "installation.settings.manage";

type Token = ConversationRuntimeTokenView;
type Confirming = {
  readonly kind: "revoke" | "remove";
  readonly token: Token;
};

const REASON = {
  reenrolled: "conversationRuntimes.reason.reenrolled",
  left: "conversationRuntimes.reason.left",
  operator: "conversationRuntimes.reason.operator",
  misuse: "conversationRuntimes.reason.misuse",
} as const satisfies Record<NonNullable<Token["revoke_reason"]>, MessageKey>;

const VIA = {
  kubernetes: "conversationRuntimes.via.kubernetes",
  socket: "conversationRuntimes.via.socket",
} as const satisfies Record<NonNullable<Token["enrolled_via"]>, MessageKey>;

const STATE = {
  live: { status: "done", label: "conversationRuntimes.state.live" },
  silent: { status: "wait", label: "conversationRuntimes.state.silent" },
  revoked: { status: "idle", label: "conversationRuntimes.state.revoked" },
} as const;

/**
 * `revoked` is for what a person, or a caught copy, took back. A server that
 * left or was replaced under its name only stopped answering.
 */
function stateOf(token: Token): keyof typeof STATE {
  // `=== false`: an api of the release before sends no `responding`.
  if (token.revoked_at === null)
    return token.responding === false ? "silent" : "live";
  return token.revoke_reason === "left" || token.revoke_reason === "reenrolled"
    ? "silent"
    : "revoked";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Not answering, and its last request more than a day ago: folded away. */
const isQuiet = (token: Confirming["token"], now: number): boolean =>
  stateOf(token) === "silent" &&
  now - Date.parse(token.reported_at ?? token.created_at) > DAY_MS;

/**
 * The product web only warns on a response value it does not know, so a newer
 * api can send one these tables lack.
 */
const known = (
  table: Readonly<Record<string, MessageKey>>,
  value: string,
): MessageKey | undefined =>
  Object.hasOwn(table, value) ? table[value] : undefined;

/** Why a token was revoked; an env token the environment dropped carries no reason. */
function reasonText(t: Translate, token: Token): string {
  if (token.revoke_reason === null) {
    return t("conversationRuntimes.reason.envDropped");
  }
  return t(
    known(REASON, token.revoke_reason) ?? "conversationRuntimes.reason.unknown",
  );
}

function linesOf(
  t: Translate,
  token: Token,
  at: (iso: string) => string,
  count: (value: number) => string,
): string[] {
  const via =
    token.enrolled_via === null
      ? "conversationRuntimes.via.env"
      : (known(VIA, token.enrolled_via) ?? "conversationRuntimes.via.env");
  return [
    t(via),
    t("conversationRuntimes.createdAt", { at: at(token.created_at) }),
    // The runtime's report on each ask for a turn is its last use.
    token.reported_at === null
      ? t("conversationRuntimes.neverUsed")
      : t("conversationRuntimes.lastUsedAt", { at: at(token.reported_at) }),
    token.turns_at_once === null
      ? t("conversationRuntimes.turnsAtOnceUnknown")
      : t("conversationRuntimes.turnsAtOnce", {
          count: count(token.turns_at_once),
        }),
    t("conversationRuntimes.heldTurns", { count: count(token.held_turns) }),
    ...(token.revoked_at === null
      ? []
      : [
          reasonText(t, token),
          t("conversationRuntimes.revokedAt", { at: at(token.revoked_at) }),
          // Only a row that holds no turn can leave the list.
          ...(token.held_turns > 0
            ? [t("conversationRuntimes.removeHeld")]
            : []),
        ]),
  ];
}

/** The response servers: the seats conversation runtimes take turns from. */
export function ConversationRuntimesScreen() {
  const { t } = useI18n();
  if (!useHasPermission(PERMISSION)) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("menu.responseServers")}
        description={t("conversationRuntimes.description")}
      >
        <Seats />
      </Page>
    </ToastProvider>
  );
}

function Seats() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const number = new Intl.NumberFormat(locale);
  const at = (iso: string) => formatTableDateTime(iso, locale);
  const count = (value: number) => number.format(value);
  const list = useQuery(responseServersQuery(client));
  const rules: ScreenWriteRules = {
    refusal: (tr, error, role) => refusalText(tr, error, PERMISSION, role),
    reread: (c) => [responseServersKey(c)],
    // A refusal is news too: the seat may have been revoked or removed since.
    after: "settled",
  };
  const refused = (text: string) => {
    setConfirming(null);
    notify(text, { tone: "error" });
  };
  const revoke = useScreenWrite(
    (c: ApiClient, token: Token) =>
      unwrap(
        c.POST("/v1/conversation-runtime-tokens/{token_id}/revoke", {
          params: { path: { token_id: token.id } },
        }),
      ) as Promise<RevokeConversationRuntimeTokenResponse>,
    rules,
    {
      onDone: (answer, token) => {
        setConfirming(null);
        notify(
          t("conversationRuntimes.revoked", {
            seat: token.seat,
            count: count(answer.ended_turn_ids.length),
          }),
        );
      },
      onRefused: refused,
    },
  );
  const remove = useScreenWrite(
    (c: ApiClient, token: Token) =>
      unwrap(
        c.DELETE("/v1/conversation-runtime-tokens/{token_id}", {
          params: { path: { token_id: token.id } },
        }),
      ),
    rules,
    {
      onDone: (_answer, token) => {
        setConfirming(null);
        notify(t("conversationRuntimes.removed", { seat: token.seat }));
      },
      onRefused: refused,
    },
  );

  const busy = revoke.isPending || remove.isPending;
  const tokens = list.data?.tokens ?? [];

  if (list.isPending) return <StatusScreen kind="loading" />;
  if (list.error) {
    return isApiError(list.error, "FORBIDDEN") ? (
      <StatusScreen kind="forbidden" />
    ) : (
      <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
    );
  }
  const target = confirming?.token;
  const now = Date.now();
  return (
    <div className="flex flex-col gap-[var(--werft-space-block)]">
      {list.data.unanswered ? (
        <UnansweredAlert unanswered={list.data.unanswered} />
      ) : null}
      <ConcurrentConversations />
      {tokens.length === 0 ? (
        <EmptyState
          framed
          title={t("conversationRuntimes.empty")}
          description={t("conversationRuntimes.emptyHint")}
        />
      ) : null}
      {[false, true].map((folded) => {
        const group = tokens.filter((one) => isQuiet(one, now) === folded);
        if (group.length === 0) return null;
        const name = folded
          ? t("conversationRuntimes.quiet", { count: count(group.length) })
          : t("conversationRuntimes.listTitle");
        const rows = (
          <RowList
            key="rest"
            variant="joined"
            // The settings layout zeroes the row inset; a framed list needs it.
            className="[--werft-row-padding-x:var(--werft-space-4)]"
            aria-label={name}
          >
            {group.map((token) => (
              <li
                key={token.id}
                className="flex min-h-[var(--werft-row-lines-min-height)] flex-col items-start gap-2 px-[var(--werft-row-padding-x)] py-[var(--werft-list-row-padding-y)] sm:flex-row sm:items-center sm:gap-3"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* A seat is a Pod name or a hostname the runtime chose. */}
                    <Text
                      as="span"
                      weight="medium"
                      className="min-w-0 [overflow-wrap:anywhere]"
                    >
                      <bdi>{token.seat}</bdi>
                    </Text>
                    <Text as="span" variant="meta">
                      <StatusText status={STATE[stateOf(token)].status}>
                        {t(STATE[stateOf(token)].label)}
                      </StatusText>
                    </Text>
                  </div>
                  <Text
                    as="div"
                    variant="meta"
                    className="flex flex-wrap gap-x-3 gap-y-1"
                  >
                    {linesOf(t, token, at, count).map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </Text>
                </div>
                {token.revoked_at === null ? (
                  <RowAction
                    variant="danger"
                    className="shrink-0"
                    disabled={busy}
                    aria-label={t("conversationRuntimes.revokeFor", {
                      seat: token.seat,
                    })}
                    onClick={() => setConfirming({ kind: "revoke", token })}
                  >
                    {t("conversationRuntimes.revoke")}
                  </RowAction>
                ) : token.held_turns === 0 ? (
                  <RowAction
                    variant="danger"
                    className="shrink-0"
                    disabled={busy}
                    aria-label={t("conversationRuntimes.removeFor", {
                      seat: token.seat,
                    })}
                    onClick={() => setConfirming({ kind: "remove", token })}
                  >
                    {t("conversationRuntimes.remove")}
                  </RowAction>
                ) : null}
              </li>
            ))}
          </RowList>
        );
        return folded ? (
          <details key="quiet" className="group">
            <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-2 rounded-control max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
              />
              <Text as="span" weight="medium">
                {name}
              </Text>
            </summary>
            <div className="pt-2">{rows}</div>
          </details>
        ) : (
          rows
        );
      })}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirming(null);
        }}
        title={t(
          confirming?.kind === "remove"
            ? "conversationRuntimes.removeTitle"
            : "conversationRuntimes.revokeTitle",
        )}
        consequence={
          confirming?.kind === "remove"
            ? t("conversationRuntimes.removeConsequence")
            : t("conversationRuntimes.revokeConsequence", {
                count: count(target?.held_turns ?? 0),
              })
        }
        target={target?.seat ?? null}
        confirmLabel={t(
          confirming?.kind === "remove"
            ? "conversationRuntimes.remove"
            : "conversationRuntimes.revoke",
        )}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={busy}
        onConfirm={() => {
          if (confirming?.kind === "revoke") revoke.mutate(confirming.token);
          else if (confirming?.kind === "remove")
            remove.mutate(confirming.token);
        }}
      />
    </div>
  );
}
