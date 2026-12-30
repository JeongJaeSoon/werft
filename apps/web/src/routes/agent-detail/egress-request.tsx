import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type {
  EgressAllowRequest,
  EgressDenialSummary,
  ListAgentEgressAllowRequestsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  RowAction,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode, reasonRefusal } from "../../components/refusal.ts";
import { useScreenWrite } from "../../components/screen-write.ts";
import type { MessageKey } from "../../i18n/i18n.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { addressOf } from "../egress-allow-requests-data.ts";
import { AllowDialog, decideAllow } from "../network-access-requests.tsx";
import { FormDialog } from "../settings-entries.tsx";

/** One sentence for each reason the server refuses an ask, said in its window. */
const REFUSALS = {
  not_denied: "agentEgress.error.not_denied",
  host_invalid: "networkAccess.error.host_invalid",
  agent_not_found: "networkAccess.error.agent_not_found",
  web_session_required: "agentEgress.error.web_session_required",
} as const satisfies Record<string, MessageKey>;

export const REQUEST_STATES = {
  open: "agentEgress.state.open",
  allowed: "agentEgress.state.allowed",
  returned: "agentEgress.state.returned",
  cancelled: "agentEgress.state.cancelled",
} as const satisfies Record<EgressAllowRequest["state"], MessageKey>;

const ASKED_PAGE = 100;

const agentRequestsKey = (
  client: Parameters<typeof scopedKey>[0],
  agentId: string,
) => scopedKey(client, "agent-egress-allow-requests", agentId);

/**
 * The agent's latest request for each host:port, from every page, so an
 * address with none here was never asked for. Undefined until they are read:
 * a failed read shows no state, and asking still works.
 */
export function useAgentRequests(
  agentId: string,
  enabled = true,
): ReadonlyMap<string, EgressAllowRequest> | undefined {
  const { client } = useWerft();
  return useQuery({
    enabled,
    queryKey: agentRequestsKey(client, agentId),
    queryFn: async () => {
      const latest = new Map<string, EgressAllowRequest>();
      let cursor: string | null = null;
      do {
        const page: ListAgentEgressAllowRequestsResponse = (await unwrap(
          client.GET("/v1/agents/{id}/egress-allow-requests", {
            params: {
              path: { id: agentId },
              query: { limit: ASKED_PAGE, ...(cursor ? { cursor } : {}) },
            },
          }),
        )) as ListAgentEgressAllowRequestsResponse;
        // The newest asked first.
        for (const request of page.items) {
          const key = addressOf(request.host, request.port);
          if (!latest.has(key)) latest.set(key, request);
        }
        cursor = page.next_cursor;
      } while (cursor !== null);
      return latest;
    },
    retry: false,
  }).data;
}

/** Where the agent's request for the address stands, beside its line. */
export function RequestState({
  request,
}: {
  readonly request: Pick<EgressAllowRequest, "state" | "reason"> | undefined;
}) {
  const { t } = useI18n();
  if (request === undefined)
    return <Badge variant="gray">{t("agentEgress.state.none")}</Badge>;
  return (
    <>
      <Badge
        variant={
          request.state === "allowed"
            ? "green"
            : request.state === "open"
              ? "blue"
              : "gray"
        }
      >
        {/* A state from a newer server shows as sent. */}
        {Object.hasOwn(REQUEST_STATES, request.state)
          ? t(REQUEST_STATES[request.state])
          : request.state}
      </Badge>
      {request.state === "returned" && request.reason !== null ? (
        <Text as="span" variant="meta">
          {t("agentEgress.state.returnedReason", { reason: request.reason })}
        </Text>
      ) : null}
    </>
  );
}

/**
 * The workspace owners' button that allows a refused address on the spot. An
 * open request of the agent's is answered by it; with none, the address is
 * added as on the workspace's screen.
 */
export function AllowRefused({
  agentId,
  line,
  request,
  onOutcome,
}: {
  /** Null for a session that ran without an agent: only everyone is offered. */
  readonly agentId: string | null;
  readonly line: Pick<EgressDenialSummary, "host" | "port" | "methods">;
  readonly request:
    | (Pick<EgressAllowRequest, "id" | "state"> &
        Partial<Pick<EgressAllowRequest, "agents">>)
    | undefined;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { host, port } = line;
  const address = addressOf(host, port);
  const answers = request?.state === "open";
  return (
    <>
      <RowAction
        aria-label={t("agentEgress.allow.for", { address })}
        onClick={() => {
          onOutcome(null);
          setOpen(true);
        }}
      >
        {t("agentEgress.allow.action")}
      </RowAction>
      <AllowDialog
        // The methods picked ahead are the dialog's from its first draw.
        key={answers ? request.id : "add"}
        open={open}
        onOpenChange={setOpen}
        host={host}
        port={port}
        refusals={
          (answers && request.agents) || [{ denied_methods: line.methods }]
        }
        description={t(
          answers
            ? "networkAccess.requests.allowBody"
            : "agentEgress.allow.body",
        )}
        // Another agent may have joined the request, which this screen is not
        // told; answering it allows every one that asked.
        agentScope={
          agentId === null
            ? undefined
            : t(
                answers
                  ? "agentEgress.allow.askers"
                  : "agentEgress.scope.agent",
              )
        }
        defaultScope={agentId === null ? "workspace" : "agent"}
        write={
          answers
            ? decideAllow(request.id)
            : (client, { scope, ...rest }) =>
                unwrap(
                  client.POST("/v1/workspace/egress-destinations", {
                    body: {
                      host,
                      port,
                      ...(scope === "agent" && agentId !== null
                        ? { agent_id: agentId }
                        : {}),
                      ...rest,
                    },
                  }),
                )
        }
        onOutcome={onOutcome}
      />
    </>
  );
}

/**
 * The button that asks the workspace's owners to allow a refused address,
 * with a one-line note; hidden while a request is open or once allowed.
 */
export function AskToAllow({
  agentId,
  host,
  port,
  note,
  joins = false,
  request,
  onOutcome,
}: {
  readonly agentId: string;
  readonly host: string;
  readonly port: number;
  /** What the note starts with, for the asker to change. */
  readonly note?: string;
  /** Another person's request is open: it keeps their note alone. */
  readonly joins?: boolean;
  readonly request?: Pick<EgressAllowRequest, "state"> | undefined;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = addressOf(host, port);
  /** Nothing is left to ask for: said over the list, with the window closed. */
  const settle = (key: MessageKey) => {
    setOpen(false);
    onOutcome({ kind: "notice", text: t(key, { address }) });
  };
  const ask = useScreenWrite(
    (client, note: string) =>
      unwrap(
        client.POST("/v1/agents/{id}/egress-allow-requests", {
          params: { path: { id: agentId } },
          body: { host, port, ...(note === "" ? {} : { note }) },
        }),
      ),
    {
      refusal: (translate, refusal, role) =>
        reasonRefusal(translate, refusal, REFUSALS, "agent.manage", role),
      reread: (client) => [
        agentRequestsKey(client, agentId),
        scopedKey(client, "agent-egress-destinations", agentId),
        scopedKey(client, "egress-log"),
      ],
      after: "settled",
    },
    {
      onDone: (answer) =>
        settle(
          answer.outcome === "already_requested"
            ? "agentEgress.request.alreadyRequested"
            : "agentEgress.request.sent",
        ),
      onRefused: (text, refusal) =>
        reasonCode(refusal) === "already_allowed"
          ? settle("agentEgress.request.alreadyAllowed")
          : setError(text),
    },
  );
  if (request?.state === "open" || request?.state === "allowed") return null;
  return (
    <>
      <RowAction
        aria-label={t("agentEgress.request.for", { address })}
        onClick={() => {
          onOutcome(null);
          setError(null);
          setOpen(true);
        }}
      >
        {t("agentEgress.request.action")}
      </RowAction>
      <FormDialog
        open={open}
        onOpenChange={(next) => {
          setError(null);
          setOpen(next);
        }}
        pending={ask.isPending}
        title={t("agentEgress.request.title", { address })}
        description={t(
          joins ? "agentEgress.request.joinBody" : "agentEgress.request.body",
        )}
        error={error}
        submitLabel={t("agentEgress.request.submit")}
        pendingLabel={t("agentEgress.request.pending")}
        onSubmit={(form) => {
          setError(null);
          ask.mutate(String(form.get("note") ?? "").trim());
        }}
      >
        {joins ? null : (
          <Field>
            <FieldLabel>{t("agentEgress.request.note")}</FieldLabel>
            <Input
              name="note"
              defaultValue={note}
              maxLength={500}
              autoComplete="off"
            />
            <FieldDescription>
              {t("agentEgress.request.noteHint")}
            </FieldDescription>
          </Field>
        )}
      </FormDialog>
    </>
  );
}
