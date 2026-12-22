import {
  createProviderLine,
  createProviderRefusals,
  providerExchangeStores,
} from "@werft-ai/db";
import {
  admitsReservations,
  type ConnectionDiscovery,
  connectionKeyRefused,
  type ProviderExchangeDeps,
  providerExchangesOf,
  type SessionBudget,
} from "@werft-ai/platform";

/**
 * The egress authorizer's exchange ledgers over PostgreSQL: a session's
 * calls, judged against the installation's session budget, and with the
 * provider's line the ledger of a judgment's calls. With them, what a
 * provider refuses.
 */
export function wireEgressLedgers(deps: {
  db: Parameters<typeof createProviderLine>[0];
  logger: ProviderExchangeDeps["logger"];
  sessionBudget: () => Promise<SessionBudget>;
  /** How a provider is asked of a connection's key. */
  discovery: ConnectionDiscovery;
}) {
  return {
    exchanges: providerExchangesOf({
      ...providerExchangeStores(deps.db, {
        admits: async () => admitsReservations(await deps.sessionBudget()),
      }),
      logger: deps.logger,
    }),
    ...createProviderLine(deps.db),
    ...createProviderRefusals(deps.db, (connectionId) =>
      connectionKeyRefused(deps.discovery, connectionId),
    ),
  };
}
