import {
  createPostgresSettingsTransferStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createSettingsDocumentService,
  createSettingsTransferService,
  type EndpointNetwork,
  type SettingsDocumentStore,
  unusableRules,
} from "@werft-ai/platform";
import { egressDestinationServiceOf } from "../api/egress/egress-destination-routes.ts";
import { maskingRuleReader } from "./masking-rules.ts";
import {
  SECTIONS_WITHOUT_OBJECT_STORE,
  SETTING_SECTIONS,
  TRANSFER_DEFINITIONS,
} from "./settings.ts";

/** The write already committed; the periodic refresh picks it up if this fails. */
export const rereadOf =
  (
    registry: { refresh(): Promise<unknown> },
    logger: Pick<StructuredLogger, "warn">,
  ) =>
  (): Promise<void> =>
    registry.refresh().then(
      () => {},
      (error: unknown) => {
        logger.warn("Installation settings could not be reread after a write", {
          error_name: error instanceof Error ? error.name : typeof error,
        });
      },
    );

/** The workspace's settings as a file, moved out and in. */
export function wireSettingsTransfer(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  store: SettingsDocumentStore;
  reread: () => Promise<void>;
  network: (endpoint: string) => Promise<EndpointNetwork>;
  objectStoreUrl: string | null;
}) {
  const { db, authorization, reread, network, objectStoreUrl } = deps;
  const shared = { authorization, reread, repositoryNetwork: network };
  return createSettingsTransferService({
    ...shared,
    store: createPostgresSettingsTransferStore(
      db,
      objectStoreUrl === null
        ? SECTIONS_WITHOUT_OBJECT_STORE
        : SETTING_SECTIONS,
    ),
    document: createSettingsDocumentService({ ...shared, store: deps.store }),
    definitions: TRANSFER_DEFINITIONS,
    egressAddress: egressDestinationServiceOf({
      db,
      authorization,
      network,
      objectStoreUrl,
    }).judge,
    unusableMaskingRules: (here, added) =>
      unusableRules(maskingRuleReader, here, added),
  });
}
