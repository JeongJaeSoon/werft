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
import type { SettingsDocumentStore } from "./ports/settings-document-store.ts";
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
}) {
  const { authorization, store } = deps;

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
      const result = await store.importEntries(entries, {
        dryRun: options.dryRun,
        actor,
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
