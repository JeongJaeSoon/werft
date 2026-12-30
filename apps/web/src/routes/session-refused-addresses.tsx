import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type {
  ListSessionRefusedAddressesResponse,
  SessionRefusedAddress,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Button, Text } from "@werft-ai/ui";
import { type ReactNode, useMemo, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  AllowRefused,
  AskToAllow,
  RequestState,
} from "./agent-detail/egress-request.tsx";
import { addressOf } from "./egress-allow-requests-data.ts";
import {
  DenialHints,
  denialReasons,
  refusedTodo,
} from "./network-access-rules.tsx";

/** How many addresses an answer shows before the rest are asked for. */
const SHOWN = 5;

/**
 * What the session's ended turns were refused, as far as the server shows it
 * to this reader. The key sits under the session's refusals', so a turn's end
 * reads both again. Undefined asks nothing: the session was not read.
 */
export function useRefusedAddresses(sessionId: string | undefined) {
  const { client } = useWerft();
  return useQuery({
    enabled: sessionId !== undefined,
    queryKey: [
      ...queryKeysOf(client).sessionEgressDenials(sessionId ?? ""),
      "by-turn",
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/refused-addresses", {
          params: { path: { id: sessionId ?? "" } },
        }),
      ) as Promise<ListSessionRefusedAddressesResponse>,
    retry: false,
  });
}

/** What goes under each answer whose turn was refused an address, by turn id. */
export function useRefusedUnderAnswers(
  sessionId: string | undefined,
): ReadonlyMap<string, ReactNode> {
  const { data, refetch } = useRefusedAddresses(sessionId);
  return useMemo(() => {
    const lines = data?.items ?? [];
    return new Map(
      lines.map(({ turn_id }) => [
        turn_id,
        <RefusedAddresses
          key={turn_id}
          lines={lines.filter((line) => line.turn_id === turn_id)}
          onDecided={() => void refetch()}
        />,
      ]),
    );
  }, [data, refetch]);
}

function RefusedAddresses({
  lines,
  onDecided,
}: {
  readonly lines: readonly SessionRefusedAddress[];
  /** Something was asked or allowed: where it stands is read again. */
  readonly onDecided: () => void;
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const shown = all ? lines : lines.slice(0, SHOWN);
  return (
    <section
      data-slot="session-refused-addresses"
      aria-label={t("agentEgress.refused.title")}
      // The conversation scrolls, and would cut the ring around a button.
      className="flex min-w-0 flex-col gap-3 border-t pt-3 pr-px"
    >
      {shown.map((line) => (
        <RefusedAddress
          key={addressOf(line.host, line.port)}
          line={line}
          onOutcome={(next) => {
            setOutcome(next);
            if (next) onDecided();
          }}
        />
      ))}
      {shown.length < lines.length ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="self-start px-0"
          onClick={() => setAll(true)}
        >
          {t("agentEgress.refused.more", {
            count: lines.length - shown.length,
          })}
        </Button>
      ) : null}
      <OutcomeLine outcome={outcome} live />
    </section>
  );
}

function RefusedAddress({
  line,
  onOutcome,
}: {
  readonly line: SessionRefusedAddress;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { agent_id: agentId, host, port, last_reason: reason } = line;
  const todo = refusedTodo(line);
  const why =
    reason === null || reason === "not_listed"
      ? null
      : denialReasons(t, [reason]);
  const request = standingOf(line);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 grow basis-44 flex-col gap-0.5">
        <code className="wrap-anywhere font-mono text-control">
          {addressOf(host, port)}
        </code>
        <Text variant="meta">
          {/* Another cause than the address's is not said to be its. */}
          {todo === null
            ? [t("agentEgress.refused.notAllowed"), why]
                .filter(Boolean)
                .join(" · ")
            : (why ?? denialReasons(t, line.reasons))}
        </Text>
        {todo === null ? null : <Text variant="sub">{t(todo)}</Text>}
        {line.notice === null ? <DenialHints line={line} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {request && todo === null ? <RequestState request={request} /> : null}
        {line.action === "allow" ? (
          <AllowRefused
            agentId={agentId}
            line={line}
            request={line.request ?? undefined}
            onOutcome={onOutcome}
          />
        ) : line.action === "request" && agentId !== null ? (
          <AskToAllow
            agentId={agentId}
            host={host}
            port={port}
            joins={request?.state === "open"}
            onOutcome={onOutcome}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Where asking for it stands; an owner may have allowed it unasked. */
export const standingOf = (line: SessionRefusedAddress) =>
  line.allowed
    ? ({ state: "allowed", reason: null } as const)
    : (line.request ?? undefined);
