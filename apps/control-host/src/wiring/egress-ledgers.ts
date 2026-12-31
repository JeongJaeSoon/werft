import {
  createPostgresAssistantWebAddresses,
  createProviderLine,
  createProviderRefusals,
  type EndedModelCall,
  providerExchangeStores,
  recordModelCall,
} from "@werft-ai/db";
import {
  admitsReservations,
  type ProviderExchangeDeps,
  providerExchangesOf,
  type SecretBox,
  type SessionBudget,
} from "@werft-ai/platform";

/**
 * The egress authorizer's exchange ledgers over PostgreSQL: a session's
 * calls, judged against the installation's session budget, and with the
 * provider's line the ledger of a judgment's calls. With them, what a
 * provider refuses, `keyRefused` asking it of a connection's key, and how
 * each call ended.
 */
export function wireEgressLedgers(
  keyRefused: (connectionId: string) => Promise<boolean>,
  deps: {
    db: Parameters<typeof createProviderLine>[0];
    secretKey: SecretBox;
    logger: ProviderExchangeDeps["logger"];
    sessionBudget: () => Promise<SessionBudget>;
    counters: { modelCallRecordsDropped: { add: (count: number) => void } };
  },
) {
  return {
    modelCalls: {
      record: (call: EndedModelCall) => recordModelCall(deps.db, call),
      dropped: deps.counters.modelCallRecordsDropped.add,
    },
    exchanges: providerExchangesOf({
      ...providerExchangeStores(deps.db, {
        admits: async () => admitsReservations(await deps.sessionBudget()),
      }),
      logger: deps.logger,
    }),
    webAddresses: createPostgresAssistantWebAddresses(deps.db, deps.secretKey),
    ...createProviderLine(deps.db),
    ...createProviderRefusals(deps.db, keyRefused),
  };
}
