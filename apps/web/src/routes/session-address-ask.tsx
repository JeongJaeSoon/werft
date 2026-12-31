import type { AddressAsk } from "@werft-ai/react/blocks";
import { Alert, AlertActions, AlertDescription, Text } from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  AskToAllow,
  RequestState,
  useAgentRequests,
} from "./agent-detail/egress-request.tsx";
import { addressOf } from "./egress-allow-requests-data.ts";
import {
  type AddressOffers,
  useRefusedAddresses,
} from "./session-refused-addresses.tsx";

/**
 * The agent offers to ask for an address its session was refused, while no
 * line under an answer and no later card does. Nothing is asked until its
 * reader presses the button.
 */
export function SessionAddressAsk({
  sessionId,
  agentId,
  ask: { host, port, why, at },
  over,
  offers,
  onOffer,
}: {
  readonly sessionId: string;
  readonly agentId: string;
  readonly ask: AddressAsk;
  /** The session is closed: nothing is offered in it any more. */
  readonly over: boolean;
} & AddressOffers) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const address = addressOf(host, port);
  const last = offers.get(address);
  const refused = useRefusedAddresses(sessionId);
  const manages = refused.data?.may_request_any === true;
  const latest = useAgentRequests(agentId, manages)?.get(address);
  useEffect(() => onOffer(address, { why, at }), [onOffer, address, why, at]);
  // Once a turn it was refused in has ended, it is asked for under the answer.
  const told =
    (last !== undefined && last.at > at) ||
    refused.data?.items.some(
      (line) => addressOf(line.host, line.port) === address,
    );
  const request =
    latest?.decided_at && Date.parse(latest.decided_at) < Date.parse(at)
      ? undefined
      : latest;
  const offered = !over && manages;
  if (told || (!offered && request === undefined)) return null;
  return (
    <Alert className="mt-2" data-slot="session-address-ask">
      <AlertDescription className="[overflow-wrap:anywhere]">
        <Text>{t("agentEgress.card.body", { address })}</Text>
        <Text variant="meta">{t("agentEgress.card.why", { why })}</Text>
        <OutcomeLine outcome={outcome} live />
      </AlertDescription>
      <AlertActions>
        {request ? <RequestState request={request} /> : null}
        {offered ? (
          <AskToAllow
            agentId={agentId}
            host={host}
            port={port}
            note={why}
            request={request}
            onOutcome={(next) => {
              setOutcome(next);
              if (next) void refused.refetch();
            }}
          />
        ) : null}
      </AlertActions>
    </Alert>
  );
}
