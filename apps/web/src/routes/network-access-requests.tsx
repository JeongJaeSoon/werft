import { useInfiniteQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  EgressAllowRequest,
  EgressAllowRequestScope,
  EgressEntryMethod,
  ListEgressAllowRequestsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Code,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  formatTableDateTime,
  Input,
  NativeSelect,
  NativeSelectOption,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  SegmentedControl,
  SegmentedControlItem,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { TIME_ZONE_HEADER } from "../api/client.ts";
import { scopedKey } from "../api/queries.ts";
import { AddressCode } from "../components/address-code.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { PagedListFooter } from "../components/paged-list-footer.tsx";
import { reasonCode, reasonRefusal } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  addressOf,
  egressAllowRequestsKey,
  LIST_REQUESTS,
} from "./egress-allow-requests-data.ts";
import {
  allowRequestRules,
  IpNarrowedWarning,
  RulesFields,
  rulesBody,
} from "./network-access-rules.tsx";
import { dayText } from "./secrets-table.tsx";
import { FormDialog } from "./settings-entries.tsx";

/** One sentence for each reason the server refuses a decision. */
const REFUSALS = {
  host_invalid: "networkAccess.error.host_invalid",
  credential_route_host: "networkAccess.error.credential_route_host",
  packages_redirect_host: "networkAccess.error.packages_redirect_host",
  resolves_to_private: "networkAccess.error.resolves_to_private",
  address_not_allowed: "networkAccess.error.address_not_allowed",
  unreachable: "networkAccess.error.unreachable",
  installation_hosts_pending: "networkAccess.error.installation_hosts_pending",
  installation_hosts_unavailable:
    "networkAccess.error.installation_hosts_unavailable",
  agent_not_found: "networkAccess.error.agent_not_found",
  web_session_required: "networkAccess.error.web_session_required",
  request_closed: "networkAccess.error.request_closed",
  requesters_archived: "networkAccess.error.requesters_archived",
  address_blocked: "networkAccess.error.address_blocked",
} as const satisfies Record<string, MessageKey>;

type Shown = "open" | "closed";

function useRequestWrite<V, R>(
  write: (client: ApiClient, variables: V) => Promise<R>,
  handlers: Parameters<typeof useScreenWrite<V, R>>[2],
) {
  return useScreenWrite(
    write,
    {
      refusal: (t: Translate, error, role) =>
        reasonRefusal(t, error, REFUSALS, "workspace.manage", role),
      // A decision changes the requests, the count beside the menu and, once
      // allowed, the allowed addresses, here and on the agents' own screens.
      reread: (client) => [
        egressAllowRequestsKey(client),
        scopedKey(client, "egress-destinations"),
        scopedKey(client, "agent-egress-allow-requests"),
        scopedKey(client, "agent-egress-destinations"),
        scopedKey(client, "egress-log"),
        // An address opened now is open to the secrets that go there too.
        scopedKey(client, "agent-api-connections"),
      ],
      after: "settled",
    },
    handlers,
  );
}

/**
 * The agents' managers' requests to allow an address they were refused: the
 * open ones to allow or decline, or the decided ones to look back on.
 */
export function AddressRequests({
  names,
}: {
  readonly names: ReadonlyMap<string, string>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [shown, setShown] = useState<Shown>("open");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [returningAll, setReturningAll] = useState(false);
  const pages = useInfiniteQuery({
    queryKey: [...egressAllowRequestsKey(client), "list", shown],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET(LIST_REQUESTS, {
          params: {
            query: {
              state: shown,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
            // The days of the refusals are then this reader's, as every
            // other time here.
            header: {
              [TIME_ZONE_HEADER]:
                Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
          },
        }),
      ) as Promise<ListEgressAllowRequestsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const openCount = pages.data?.pages[0]?.open_count ?? 0;

  return (
    <SettingsSection
      title={t("networkAccess.requests.title")}
      description={t("networkAccess.requests.description")}
      actions={
        shown === "open" && openCount > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setOutcome(null);
              setReturningAll(true);
            }}
          >
            {t("networkAccess.requests.returnAll")}
          </Button>
        ) : null
      }
    >
      <OutcomeLine outcome={outcome} live />
      <SegmentedControl
        aria-label={t("networkAccess.requests.show")}
        value={shown}
        onValueChange={(value) => setShown(value as Shown)}
      >
        <SegmentedControlItem value="open">
          {t("networkAccess.requests.show.open")}
        </SegmentedControlItem>
        <SegmentedControlItem value="closed">
          {t("networkAccess.requests.show.closed")}
        </SegmentedControlItem>
      </SegmentedControl>
      {pages.isPending ? (
        <Skeleton width="60%" label={t("status.loading.title")} />
      ) : pages.isError && pages.data === undefined ? (
        <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          framed
          title={t(
            shown === "open"
              ? "networkAccess.requests.empty"
              : "networkAccess.requests.closedEmpty",
          )}
        />
      ) : (
        <RowList
          className="[--werft-row-padding-x:var(--werft-space-4)]"
          aria-label={t("networkAccess.tab.requests")}
        >
          {items.map((request) => (
            <RequestRow
              key={request.id}
              request={request}
              names={names}
              onOutcome={setOutcome}
            />
          ))}
        </RowList>
      )}
      <PagedListFooter list={pages} />
      <ReturnDialog
        open={returningAll}
        onOpenChange={setReturningAll}
        title={t("networkAccess.requests.returnAllTitle", {
          count: String(openCount),
        })}
        write={(c, reason) =>
          unwrap(
            c.POST("/v1/workspace/egress-allow-requests/return-open", {
              body: { reason },
            }),
          ).then((answer) => ({ returned: answer.returned }))
        }
        done={(answer) =>
          setOutcome({
            kind: "notice",
            text: t("networkAccess.requests.returnedAll", {
              count: String(answer.returned),
            }),
          })
        }
      />
    </SettingsSection>
  );
}

function RequestRow({
  request,
  names,
  onOutcome,
}: {
  readonly request: EgressAllowRequest;
  readonly names: ReadonlyMap<string, string>;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const [allowing, setAllowing] = useState(false);
  const [returning, setReturning] = useState(false);
  const address = addressOf(request.host, request.port);
  const nameOf = (agentId: string) => names.get(agentId) ?? agentId;
  const deniedOf = (ask: EgressAllowRequest["agents"][number]) => {
    // Left out for an agent's manager alone, who does not read this list.
    if (!ask.first_denied_on || !ask.last_denied_on) return "";
    const days = {
      first: dayText(ask.first_denied_on, locale),
      last: dayText(ask.last_denied_on, locale),
    };
    return ` · ${
      ask.recorded_denied_turns === undefined
        ? t("networkAccess.requests.deniedDays", days)
        : t("networkAccess.requests.denied", {
            count: String(ask.recorded_denied_turns),
            ...days,
          })
    }`;
  };
  return (
    <RowListItem className="items-start">
      <RowLines>
        <div className="flex flex-wrap items-center gap-2">
          <Text as="span" weight="medium">
            <AddressCode size="inherit" address={address} />
          </Text>
          {request.state === "open" ? null : (
            <Badge variant={request.state === "allowed" ? "green" : "gray"}>
              {request.state === "allowed"
                ? t(
                    request.scope === "agent"
                      ? "networkAccess.requests.state.allowedAgent"
                      : "networkAccess.requests.state.allowedWorkspace",
                  )
                : t(
                    request.state === "cancelled"
                      ? "agentEgress.state.cancelled"
                      : "networkAccess.requests.state.returned",
                  )}
            </Badge>
          )}
        </div>
        {request.agents.map((ask) => (
          <Text as="span" variant="meta" key={ask.agent_id}>
            {t("networkAccess.requests.ask", {
              name: nameOf(ask.agent_id),
              by:
                ask.requested_by?.display_name ??
                t("networkAccess.createdByUnknown"),
              at: formatTableDateTime(ask.requested_at, locale),
            })}
            {deniedOf(ask)}
            {ask.note === null
              ? null
              : ` · ${t("networkAccess.requests.note", { note: ask.note })}`}
          </Text>
        ))}
        {request.decided_at === null ? null : (
          <Text as="span" variant="meta">
            {t("networkAccess.requests.decidedBy", {
              name:
                request.decided_by?.display_name ??
                t("networkAccess.createdByUnknown"),
              at: formatTableDateTime(request.decided_at, locale),
            })}
            {request.reason === null
              ? null
              : ` · ${t("networkAccess.requests.reason.line", { reason: request.reason })}`}
          </Text>
        )}
        {request.last_returned === null ? null : (
          <Text as="span" variant="meta">
            {t("networkAccess.requests.lastReturned", {
              at: formatTableDateTime(request.last_returned.decided_at, locale),
              reason: request.last_returned.reason ?? "",
            })}
          </Text>
        )}
      </RowLines>
      {request.state === "open" ? (
        <div className="flex gap-2">
          <RowAction
            aria-label={t("networkAccess.requests.allowFor", { address })}
            onClick={() => {
              onOutcome(null);
              setAllowing(true);
            }}
          >
            {t("networkAccess.requests.allow")}
          </RowAction>
          <RowAction
            aria-label={t("networkAccess.requests.returnFor", { address })}
            onClick={() => {
              onOutcome(null);
              setReturning(true);
            }}
          >
            {t("networkAccess.requests.return")}
          </RowAction>
          <AllowDialog
            open={allowing}
            onOpenChange={setAllowing}
            host={request.host}
            port={request.port}
            refusals={request.agents}
            description={t("networkAccess.requests.allowBody")}
            agentScope={t("networkAccess.requests.scope.agent", {
              count: String(request.agents.length),
            })}
            write={decideAllow(request.id)}
            onOutcome={onOutcome}
          />
          <ReturnDialog
            open={returning}
            onOpenChange={setReturning}
            title={t("networkAccess.requests.returnTitle", { address })}
            write={(client, reason) =>
              unwrap(
                client.POST(
                  "/v1/workspace/egress-allow-requests/{id}/decision",
                  {
                    params: { path: { id: request.id } },
                    body: { decision: "return", reason },
                  },
                ),
              ).then(() => ({ returned: 1 }))
            }
            done={() =>
              onOutcome({
                kind: "notice",
                text: t("networkAccess.requests.returned", { address }),
              })
            }
          />
        </div>
      ) : null}
    </RowListItem>
  );
}

/** What the allow form sends; the private acknowledgement only once confirmed. */
type AllowBody = {
  readonly scope: EgressAllowRequestScope;
  readonly acknowledge_private?: true;
  readonly methods?: EgressEntryMethod[];
};

/** Allows the address by answering the open request for it. */
export const decideAllow =
  (requestId: string) => (client: ApiClient, body: AllowBody) =>
    unwrap(
      client.POST("/v1/workspace/egress-allow-requests/{id}/decision", {
        params: { path: { id: requestId } },
        body: { decision: "allow", ...body },
      }),
    );

/**
 * Allows a refused address: how widely, and for which methods. `write` is
 * how, answering a request or adding the address with none open.
 */
export function AllowDialog({
  open,
  onOpenChange,
  host,
  port,
  refusals,
  description,
  agentScope,
  defaultScope = "workspace",
  write,
  onOutcome,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly host: string;
  readonly port: number;
  /** What was refused: its methods are picked ahead. */
  readonly refusals: Parameters<typeof allowRequestRules>[0];
  readonly description: string;
  /** The words for allowing it for the agents only; without, all it is for. */
  readonly agentScope: string | undefined;
  readonly defaultScope?: EgressAllowRequestScope | undefined;
  readonly write: (client: ApiClient, body: AllowBody) => Promise<unknown>;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState(() => allowRequestRules(refusals));
  const [noMethod, setNoMethod] = useState(false);
  // The body the server last answered as private; sent again only once the
  // person confirms, never on the screen's own guess.
  const [privateAsk, setPrivateAsk] = useState<AllowBody | null>(null);
  const sent = useRef<AllowBody | null>(null);
  const address = addressOf(host, port);
  const allow = useRequestWrite(
    (client, body: AllowBody) => {
      sent.current = body;
      return write(client, body);
    },
    {
      onDone: () => {
        setPrivateAsk(null);
        onOpenChange(false);
        onOutcome({
          kind: "notice",
          text: t("networkAccess.requests.allowed", { address }),
        });
      },
      onRefused: (text, refusal) => {
        const body = sent.current;
        if (
          body !== null &&
          body.acknowledge_private !== true &&
          reasonCode(refusal) === "private_address_unacknowledged"
        ) {
          setPrivateAsk(body);
          return;
        }
        setPrivateAsk(null);
        setError(text);
      },
    },
  );
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setError(null);
        setPrivateAsk(null);
        setNoMethod(false);
        if (!next) setRules(allowRequestRules(refusals));
        onOpenChange(next);
      }}
      pending={allow.isPending}
      title={t("networkAccess.requests.allowTitle", { address })}
      description={description}
      error={error}
      submitLabel={t("networkAccess.requests.allow")}
      pendingLabel={t("networkAccess.requests.allowPending")}
      onSubmit={(form) => {
        setError(null);
        const narrowed = rulesBody(rules);
        setNoMethod(narrowed === null);
        if (narrowed === null) return;
        const scope: EgressAllowRequestScope =
          form.get("scope") === "agent" ? "agent" : "workspace";
        allow.mutate({ scope, ...narrowed });
      }}
    >
      <Field>
        <FieldLabel>{t("networkAccess.form.scope")}</FieldLabel>
        <NativeSelect name="scope" defaultValue={defaultScope}>
          <NativeSelectOption value="workspace">
            {t("networkAccess.scope.workspace")}
          </NativeSelectOption>
          {agentScope === undefined ? null : (
            <NativeSelectOption value="agent">{agentScope}</NativeSelectOption>
          )}
        </NativeSelect>
      </Field>
      <RulesFields
        draft={rules}
        onChange={(draft) => {
          setNoMethod(false);
          setRules(draft);
        }}
        paths={false}
        invalid={noMethod}
      />
      <IpNarrowedWarning host={host} draft={rules} />
      <ConfirmDialog
        open={privateAsk !== null}
        onOpenChange={(next) => (next ? null : setPrivateAsk(null))}
        title={t("networkAccess.private.title")}
        consequence={t("networkAccess.private.body")}
        target={<Code>{address}</Code>}
        busy={allow.isPending}
        confirmLabel={t("networkAccess.private.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (privateAsk === null) return;
          setError(null);
          allow.mutate({ ...privateAsk, acknowledge_private: true });
        }}
      />
    </FormDialog>
  );
}

/** Declines one request, or every open one, with a reason the askers see. */
function ReturnDialog({
  open,
  onOpenChange,
  title,
  write,
  done,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly write: (
    client: ApiClient,
    reason: string,
  ) => Promise<{ returned: number }>;
  readonly done: (answer: { returned: number }) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const send = useRequestWrite(write, {
    onDone: (answer) => {
      onOpenChange(false);
      done(answer);
    },
    onRefused: (text) => setError(text),
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setError(null);
        onOpenChange(next);
      }}
      pending={send.isPending}
      title={title}
      description={t("networkAccess.requests.returnBody")}
      error={error}
      submitLabel={t("networkAccess.requests.return")}
      pendingLabel={t("networkAccess.requests.returnPending")}
      onSubmit={(form) => {
        setError(null);
        send.mutate(String(form.get("reason") ?? "").trim());
      }}
    >
      <Field>
        <FieldLabel>{t("networkAccess.requests.reason")}</FieldLabel>
        <Input name="reason" required maxLength={500} autoComplete="off" />
        <FieldDescription>
          {t("networkAccess.requests.reasonHint")}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}
