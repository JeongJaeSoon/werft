import { useQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationRuntimeTokenView,
  RevokeConversationRuntimeTokenResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  FoldingRowGroup,
  formatTableDateTime,
  KeyValueList,
  Page,
  RowGroup,
  RowLines,
  RowLink,
  RowList,
  RowListItem,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { refusalText, useHasPermission } from "../auth/guard.tsx";
import { ChoiceWindow } from "../components/choice-window.tsx";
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

/** `line` is what its row says, `all` what the window it opens does. */
function factsOf(
  t: Translate,
  token: Token,
  at: (iso: string) => string,
  count: (value: number) => string,
) {
  const via =
    token.enrolled_via === null
      ? "conversationRuntimes.via.env"
      : (known(VIA, token.enrolled_via) ?? "conversationRuntimes.via.env");
  // The runtime's report on each ask for a turn is its last use.
  const lastUsed = {
    label: t("conversationRuntimes.lastUsedAt"),
    value:
      token.reported_at === null
        ? t("conversationRuntimes.neverUsed")
        : at(token.reported_at),
  };
  const held = {
    label: t("conversationRuntimes.heldTurns"),
    value: count(token.held_turns),
  };
  return {
    line: token.held_turns > 0 ? [lastUsed, held] : [lastUsed],
    all: [
      { label: t("conversationRuntimes.enrolledVia"), value: t(via) },
      {
        label: t("conversationRuntimes.createdAt"),
        value: at(token.created_at),
      },
      lastUsed,
      {
        label: t("conversationRuntimes.turnsAtOnce"),
        value:
          token.turns_at_once === null
            ? t("conversationRuntimes.turnsAtOnceUnknown")
            : count(token.turns_at_once),
      },
      held,
      ...(token.revoked_at === null
        ? []
        : [
            {
              label: t("conversationRuntimes.reason"),
              value: reasonText(t, token),
            },
            {
              label: t("conversationRuntimes.revokedAt"),
              value: at(token.revoked_at),
            },
          ]),
    ],
  };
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
  const [shownId, setShownId] = useState<string | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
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
  const shown = tokens.find((one) => one.id === shownId);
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
      <div>
        {(["live", "silent", "revoked"] as const).map((state) => {
          const group = tokens.filter((one) => stateOf(one) === state);
          if (group.length === 0) return null;
          const name = t(STATE[state].label);
          const rows = (
            <RowList variant="joined" framed={false} aria-label={name}>
              {group.map((token) => (
                <RowListItem
                  opens={true}
                  key={token.id}
                  className="flex-nowrap max-md:min-h-(--werft-phone-row-two)!"
                >
                  <RowLines>
                    {/* A seat is a Pod name or a hostname the runtime chose. */}
                    <RowLink inset={true}>
                      <button
                        type="button"
                        className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left font-medium text-control wrap-anywhere"
                        onClick={(event) => {
                          setOpener(event.currentTarget);
                          setShownId(token.id);
                        }}
                      >
                        <bdi>{token.seat}</bdi>
                      </button>
                    </RowLink>
                    <Text as="span" variant="sub">
                      {factsOf(t, token, at, count).line.map(
                        ({ label, value }, index) => (
                          <Fragment key={label}>
                            {index > 0 ? " · " : null}
                            <span className="inline-block">
                              {label}: {value}
                            </span>
                          </Fragment>
                        ),
                      )}
                    </Text>
                  </RowLines>
                  <ChevronRight
                    aria-hidden="true"
                    className="-mr-1 size-4 shrink-0 text-muted-foreground"
                  />
                </RowListItem>
              ))}
            </RowList>
          );
          if (state === "live") {
            return (
              <RowGroup key={state} label={name} count={group.length}>
                {rows}
              </RowGroup>
            );
          }
          // A server that stopped with a turn in hand, or when none is left
          // to answer, is what the reader came for.
          const folded =
            state === "revoked" ||
            (tokens.some((one) => stateOf(one) === "live") &&
              group.every((one) => one.held_turns === 0));
          return (
            <FoldingRowGroup
              key={`${state} ${folded}`}
              label={name}
              count={group.length}
              folded={folded}
            >
              {rows}
            </FoldingRowGroup>
          );
        })}
      </div>
      <ChoiceWindow
        open={shown !== undefined}
        onClose={() => setShownId(null)}
        opener={opener}
        title={shown?.seat ?? ""}
        actions={
          shown && (shown.revoked_at === null || shown.held_turns === 0) ? (
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setShownId(null);
                setConfirming({
                  kind: shown.revoked_at === null ? "revoke" : "remove",
                  token: shown,
                });
              }}
            >
              {t(
                shown.revoked_at === null
                  ? "conversationRuntimes.revoke"
                  : "conversationRuntimes.remove",
              )}
            </Button>
          ) : null
        }
      >
        {shown ? (
          <>
            <KeyValueList
              items={[
                {
                  label: t("conversationRuntimes.state"),
                  value: (
                    <StatusText status={STATE[stateOf(shown)].status}>
                      {t(STATE[stateOf(shown)].label)}
                    </StatusText>
                  ),
                },
                ...factsOf(t, shown, at, count).all,
              ]}
            />
            {shown.revoked_at !== null && shown.held_turns > 0 ? (
              <Text as="p" variant="sub">
                {t("conversationRuntimes.removeHeld")}
              </Text>
            ) : null}
          </>
        ) : null}
      </ChoiceWindow>
      <ConfirmDialog
        fallbackFocus={() => opener}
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
