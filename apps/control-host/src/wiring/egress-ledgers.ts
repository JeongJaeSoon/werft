import {
  createProviderLine,
  createProviderRefusals,
  providerExchangeStores,
} from "@werft-ai/db";
import {
  admitsReservations,
  type ProviderExchangeDeps,
  providerExchangesOf,
  type SessionBudget,
} from "@werft-ai/platform";

/**
 * The egress authorizer's exchange ledgers over PostgreSQL: a session's
 * calls, judged against the installation's session budget, and with the
 * provider's line the ledger of a judgment's calls. With them, what a
 * provider refuses, `keyRefused` asking it of a connection's key.
 */
export function wireEgressLedgers(
  keyRefused: (connectionId: string) => Promise<boolean>,
  deps: {
    db: Parameters<typeof createProviderLine>[0];
    logger: ProviderExchangeDeps["logger"];
    sessionBudget: () => Promise<SessionBudget>;
  },
) {
  return {
    exchanges: providerExchangesOf({
      ...providerExchangeStores(deps.db, {
        admits: async () => admitsReservations(await deps.sessionBudget()),
      }),
      logger: deps.logger,
    }),
    ...createProviderLine(deps.db),
    ...createProviderRefusals(deps.db, keyRefused),
  };
}
