import type { AddressAsk } from "@werft-ai/react/blocks";
import { Alert, AlertActions, AlertDescription, Text } from "@werft-ai/ui";
import { useState } from "react";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  AskToAllow,
  RequestState,
  useAgentRequests,
} from "./agent-detail/egress-request.tsx";
import { addressOf } from "./egress-allow-requests-data.ts";
import {
  standingOf,
  useRefusedAddresses,
} from "./session-refused-addresses.tsx";

/**
 * The agent offers to ask for an address its session was refused. Nothing is
 * asked until its reader presses the button.
 */
export function SessionAddressAsk({
  sessionId,
  agentId,
  ask: { host, port, why, at },
  manages,
  over,
}: {
  readonly sessionId: string;
  readonly agentId: string;
  readonly ask: AddressAsk;
  /** The reader may read the agent's requests, not their own turns' alone. */
  readonly manages: boolean;
  /** The session is closed: nothing is offered in it any more. */
  readonly over: boolean;
}) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const address = addressOf(host, port);
  const latest = useAgentRequests(agentId, manages)?.get(address);
  const refused = useRefusedAddresses(sessionId);
  // Anyone else is offered what the server shows them as their own to ask for.
  const own = refused.data?.items.find(
    (line) => addressOf(line.host, line.port) === address,
  );
  const request = !manages
    ? own && standingOf(own)
    : latest?.decided_at && Date.parse(latest.decided_at) < Date.parse(at)
      ? undefined
      : latest;
  const offered = !over && (manages || own?.action === "request");
  if (!offered && request === undefined) return null;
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
