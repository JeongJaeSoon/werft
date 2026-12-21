import type {
  ExportSettingsResponse,
  ImportSettingsResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";
import type { ConnectionNetwork } from "../catalog/index.ts";
import {
  installationHostsRetry,
  installationHostsUnknown,
} from "../extensions/ports/installation-hosts.ts";
import type { SettingsDocumentStore } from "./ports/settings-document-store.ts";
import type { EndpointNetwork } from "./settings-console-service.ts";
import {
  parseSettingsDocument,
  SettingsDocumentError,
  type SettingsEntries,
  settingsDocumentDigest,
  settingsDocumentOf,
  zeroedModelsOfAdd,
} from "./settings-document.ts";

const OUTRANKED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The caller no longer holds installation.settings.manage",
    undefined,
    { reason_code: "role" },
  );

/**
 * The settings document through the API: a signed-in owner exports it and
 * imports one; its credentials are `stored: true` only.
 */
export function createSettingsDocumentService(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<SettingsDocumentStore, "exportEntries" | "importEntries">;
  /** Reads the settings again after an import committed; never throws. */
  reread: () => Promise<void>;
  /**
   * Resolves an added repository's git host and judges it as a new
   * connection's endpoint is judged. Absent, an added repository keeps no
   * network and is held as a public one.
   */
  repositoryNetwork?: (url: string) => Promise<EndpointNetwork>;
}) {
  const { authorization, store } = deps;

  /**
   * The network of each repository the import would add, judged before its
   * transaction, as a lookup may take seconds. One added by another import
   * committing in between is written with none.
   */
  async function addedRepositoryNetworks(
    entries: SettingsEntries,
    actor: TeamActor,
  ): Promise<ReadonlyMap<string, ConnectionNetwork> | undefined> {
    const judge = deps.repositoryNetwork;
    if (judge === undefined) return undefined;
    if (Object.keys(entries.repositories).length === 0) return undefined;
    const planned = await store.importEntries(entries, { dryRun: true, actor });
    // A conflict or a lost role: the import itself answers it.
    if (planned.outcome !== "dry_run") return undefined;
    const networks = new Map<string, ConnectionNetwork>();
    for (const add of planned.add) {
      if (add.kind !== "repository") continue;
      networks.set(add.id, networkOf(add.id, await judge(add.entry.url)));
    }
    return networks;
  }

  function networkOf(id: string, judged: EndpointNetwork): ConnectionNetwork {
    if ("network" in judged) return judged.network;
    const field = `repositories.${id}.url`;
    if (
      judged.problem === "installation_hosts_unavailable" ||
      judged.problem === "installation_hosts_pending"
    ) {
      const retry = installationHostsRetry(judged.cause);
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        `${field}: ${installationHostsUnknown(judged.cause, judged.problem === "installation_hosts_pending")}; nothing was saved${retry === undefined ? "" : ", try again"}`,
        retry,
        { reason_code: judged.problem },
      );
    }
    if (judged.problem === "unreachable") {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        `${field}: the git host's name did not resolve; nothing was saved`,
        undefined,
        { reason_code: "endpoint_unreachable" },
      );
    }
    throw new SessionServiceError(
      "BAD_REQUEST",
      `${field}: the git host resolves to an address a repository may never be fetched from; nothing was saved`,
      undefined,
      { reason_code: "address_not_allowed" },
    );
  }

  async function operator(caller: Caller): Promise<TeamActor> {
    await requirePermitted(
      authorization,
      caller,
      "installation.settings.manage",
      { kind: "workspace", id: caller.ownerId },
    );
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person exports or imports the installation settings",
        undefined,
        { reason_code: "role" },
      );
    }
    return { principal: caller, workspaceId, userId };
  }

  return {
    async export(caller: Caller): Promise<ExportSettingsResponse> {
      await operator(caller);
      const { entries, last4 } = await store.exportEntries();
      const document = settingsDocumentOf(entries, last4);
      return {
        document: document as ExportSettingsResponse["document"],
        digest: settingsDocumentDigest(document),
      };
    },

    async import(
      caller: Caller,
      document: unknown,
      options: { dryRun: boolean },
    ): Promise<ImportSettingsResponse> {
      const actor = await operator(caller);
      let entries: SettingsEntries;
      try {
        entries = parseSettingsDocument(document);
      } catch (error) {
        if (!(error instanceof SettingsDocumentError)) throw error;
        throw new SessionServiceError("BAD_REQUEST", error.message, undefined, {
          reason_code: "invalid_document",
        });
      }
      const repositoryNetworks = await addedRepositoryNetworks(entries, actor);
      const result = await store.importEntries(entries, {
        dryRun: options.dryRun,
        actor,
        ...(repositoryNetworks === undefined ? {} : { repositoryNetworks }),
      });
      if (result.outcome === "actor_inactive") throw OUTRANKED();
      if (result.outcome === "refused") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The document holds entries the installation already holds otherwise; nothing changed",
          undefined,
          { reason_code: "settings_conflict", entries: result.conflicts },
        );
      }
      if (result.outcome === "applied" && result.add.length > 0) {
        await deps.reread();
      }
      const zeroed = Object.fromEntries(
        result.add.flatMap((add) => {
          const models = zeroedModelsOfAdd(add);
          return models.length === 0 ? [] : [[add.id, models]];
        }),
      );
      return {
        outcome: result.outcome,
        added: result.add.map((add) => `${add.kind}:${add.id}`),
        unchanged: result.unchanged,
        inactive: result.inactive,
        needs_value: result.needs_value,
        receipt_ids: result.receipt_ids,
        ...(Object.keys(zeroed).length === 0
          ? {}
          : { warning: "paid_model_zeroed" as const, zeroed_models: zeroed }),
      };
    },
  };
}

export type SettingsDocumentService = ReturnType<
  typeof createSettingsDocumentService
>;
