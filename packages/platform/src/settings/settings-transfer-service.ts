import { createHash } from "node:crypto";
import {
  type AuthorizationAction,
  canonicalJsonOfJson,
  type ExportSettingsResponse,
  type ImportSettingsResponse,
  type MaskingRuleInput,
  type SettingsExportCounts,
  type SettingsPlan,
  type SettingsTodo,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";
import { isSettingsStale, settingsStale } from "../ports/setting-section.ts";
import type { SettingsTransferStore } from "./ports/settings-transfer-store.ts";
import type { EndpointNetwork } from "./settings-console-service.ts";
import {
  refuseCatalogMcp,
  type SettingsConnectionEntry,
  SettingsDocumentError,
  zeroedModelsOfAdd,
} from "./settings-document.ts";
import {
  repositoryNetworkOf,
  type SettingsDocumentService,
} from "./settings-document-service.ts";
import {
  addressesToJudge,
  apiAddressesToJudge,
  type JudgedAddress,
  type JudgedAddresses,
  maskingRulesMoved,
  maskingRulesToJudge,
  planSettingsTransfer,
  readSettingsFile,
  type SettingsFile,
  settingsFileOf,
  settingsTodoOf,
  type TransferDefinitions,
} from "./settings-transfer.ts";
import type { TransferListId } from "./settings-transfer-lists.ts";

export const SETTINGS_FILE_VERSION = 2;

/** Names looked up at once: a file may hold hundreds of addresses. */
const LOOKUPS_AT_ONCE = 16;

const invalidDocument = (error: SettingsDocumentError) =>
  new SessionServiceError("BAD_REQUEST", error.message, undefined, {
    reason_code: "invalid_document",
    ...(error.field === undefined ? {} : { field: error.field }),
    ...(error.problem === undefined ? {} : { problem: error.problem }),
  });

/** The same refusal, also saying which part of the file it is about. */
const namingField = (error: unknown, field: string) =>
  error instanceof SessionServiceError ? error.withDetails({ field }) : error;

/** What an address of the installation itself being unknown yet answers. */
const UNKNOWN_HOSTS = [
  "installation_hosts_unavailable",
  "installation_hosts_pending",
];

/**
 * The workspace's and the installation's settings as one file: exported,
 * previewed, and imported beside what is here without replacing any of it.
 */
export function createSettingsTransferService(deps: {
  authorization: AuthorizationPolicy;
  store: SettingsTransferStore;
  /** Imports a version 1 document as every caller from before knows it. */
  document: Pick<SettingsDocumentService, "import">;
  definitions: TransferDefinitions;
  /** Reads the settings again after an import committed; never throws. */
  reread: () => Promise<void>;
  /** Resolves a repository's git host and judges it. */
  repositoryNetwork: (url: string) => Promise<EndpointNetwork>;
  /** The console's own judgment of an allowed address; throws what it says. */
  egressAddress: (
    host: string,
    port: number,
    acknowledgedPrivate: boolean,
  ) => Promise<{ network: "public" | "private" }>;
  /** Of new masking rules, the names of those that cannot be used here. */
  unusableMaskingRules: (
    here: readonly MaskingRuleInput[],
    added: readonly MaskingRuleInput[],
  ) => Promise<readonly string[]>;
}) {
  const { authorization, store, definitions } = deps;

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

  /** What the policy lets the person do, for every action a setting needs. */
  async function allowance(
    caller: Caller,
  ): Promise<(action: string) => boolean> {
    const actions = new Set(
      [...definitions.lists.values(), ...definitions.values.values()].flatMap(
        ({ change, read }) => (read === undefined ? [change] : [change, read]),
      ),
    );
    const allowed = new Set<string>();
    await Promise.all(
      [...actions].map(async (action) => {
        const yes = await wouldAllow(
          authorization,
          caller,
          action as AuthorizationAction,
          { kind: "workspace", id: caller.ownerId },
        );
        if (yes) allowed.add(action);
      }),
    );
    return (action) => allowed.has(action);
  }

  function read(document: Record<string, unknown>): SettingsFile {
    try {
      if (Number(document.version) > SETTINGS_FILE_VERSION) {
        throw new SettingsDocumentError(
          `The settings document is of version ${document.version}, and this installation reads up to ${SETTINGS_FILE_VERSION}: upgrade it first`,
          "version",
          "newer_version",
        );
      }
      if (document.version === 1) {
        refuseCatalogMcp(Object.keys(document.mcp_servers ?? {}));
      }
      return readSettingsFile(document, definitions);
    } catch (error) {
      if (error instanceof SettingsDocumentError) throw invalidDocument(error);
      throw error;
    }
  }

  async function egressJudgement(
    host: string,
    port: number,
  ): Promise<JudgedAddress> {
    try {
      return { network: (await deps.egressAddress(host, port, false)).network };
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      const reason = (error.details as { reason_code?: string } | undefined)
        ?.reason_code;
      // Not the address's fault: the import waits, it does not leave it out.
      if (reason !== undefined && UNKNOWN_HOSTS.includes(reason)) throw error;
      return {
        leave:
          reason === "private_address_unacknowledged" ||
          reason === "resolves_to_private"
            ? "private_address"
            : "bad_address",
      };
    }
  }

  type Ask = [string, () => Promise<JudgedAddress | null>];

  /** Only told, never refused: null leaves it to what the name says. */
  const apiAsks = (entries: Parameters<typeof apiAddressesToJudge>[0]): Ask[] =>
    apiAddressesToJudge(entries).map(([key, endpoint]) => [
      key,
      async () => {
        const judged = await deps.repositoryNetwork(endpoint);
        if ("network" in judged) return { network: judged.network };
        return judged.problem === "address_not_allowed" ||
          judged.problem === "installation_hosts_unavailable"
          ? { network: "private" }
          : null;
      },
    ]);

  async function answersOf(asks: readonly Ask[]): Promise<JudgedAddresses> {
    const judged = new Map<string, JudgedAddress>();
    for (let at = 0; at < asks.length; at += LOOKUPS_AT_ONCE) {
      await Promise.all(
        asks.slice(at, at + LOOKUPS_AT_ONCE).map(async ([key, ask]) => {
          const answer = await ask();
          if (answer !== null) judged.set(key, answer);
        }),
      );
    }
    return judged;
  }

  /** Asked before the transaction: a name's lookup may take seconds. */
  async function judge(
    file: SettingsFile,
    now: Parameters<typeof addressesToJudge>[1],
  ): Promise<JudgedAddresses> {
    const { repositories, egress } = addressesToJudge(file, now);
    const masking = maskingRulesToJudge(file, now);
    const unusable =
      masking.added.length === 0
        ? []
        : await deps.unusableMaskingRules(masking.here, masking.added);
    const addresses = await answersOf([
      ...repositories.map(
        ([id, { url }]): Ask => [
          `repositories:${id}`,
          async () => {
            const network = await deps.repositoryNetwork(url);
            try {
              return { network: repositoryNetworkOf(id, network) };
            } catch (error) {
              throw namingField(error, `repositories.${id}.url`);
            }
          },
        ],
      ),
      ...egress.map(
        ([id, { host, port }]): Ask => [
          `egress:${id}`,
          () => egressJudgement(host, port),
        ],
      ),
      ...apiAsks(
        [...file.lists].flatMap(([listId, entries]) =>
          [...entries].map(([id, entry]) => [listId, id, entry] as const),
        ),
      ),
    ]);
    return new Map([
      ...addresses,
      ...unusable.map(
        (name) => [`masking_rules:${name}`, { leave: "bad_rule" }] as const,
      ),
    ]);
  }

  const answer = (
    outcome: "applied" | "dry_run",
    plan: SettingsPlan,
    connections: readonly { id: string; entry: unknown }[],
    receiptIds: string[],
  ): ImportSettingsResponse => {
    const ref = ({ kind, id }: { kind: string; id: string }) => `${kind}:${id}`;
    const zeroed = Object.fromEntries(
      connections.flatMap(({ id, entry }) => {
        const models = zeroedModelsOfAdd({
          kind: "connection",
          id,
          ...(entry as SettingsConnectionEntry),
        });
        return models.length === 0 ? [] : [[id, models]];
      }),
    );
    return {
      outcome,
      added: plan.add.map(ref),
      unchanged: plan.keep.filter((line) => !line.inactive).map(ref),
      inactive: plan.keep.filter((line) => line.inactive).map(ref),
      plan,
      needs_value: plan.add.filter(({ need }) => need !== null).map(ref),
      receipt_ids: receiptIds,
      ...(Object.keys(zeroed).length === 0
        ? {}
        : { warning: "paid_model_zeroed" as const, zeroed_models: zeroed }),
    };
  };

  async function fileFor(caller: Caller): Promise<Record<string, unknown>> {
    const actor = await operator(caller);
    const allows = await allowance(caller);
    const now = await store.read(actor, new Map());
    return settingsFileOf(now, definitions, allows);
  }

  return {
    async exportCounts(caller: Caller): Promise<SettingsExportCounts> {
      const { version: _, ...parts } = await fileFor(caller);
      return Object.fromEntries(
        Object.entries(parts).map(([part, held]) => [
          part,
          Object.keys(held as object).length,
        ]),
      );
    },

    async export(caller: Caller): Promise<ExportSettingsResponse> {
      const document = await fileFor(caller);
      return {
        document: document as ExportSettingsResponse["document"],
        digest: `sha256:${createHash("sha256").update(canonicalJsonOfJson(document)).digest("hex")}`,
      };
    },

    /** Entries here that wait for a key, a token, a sign-in or a check. */
    async todo(caller: Caller): Promise<SettingsTodo> {
      const actor = await operator(caller);
      const allows = await allowance(caller);
      const now = await store.read(actor, new Map());
      const judged = await answersOf(
        apiAsks(
          [...now.lists].flatMap(([listId, rows]) =>
            rows.flatMap(({ id, entry, active, need }) =>
              active && entry !== null && need !== null
                ? [[listId as TransferListId, id, entry] as const]
                : [],
            ),
          ),
        ),
      );
      return { items: settingsTodoOf(now, judged, definitions, allows) };
    },

    async import(
      caller: Caller,
      document: Record<string, unknown>,
      options: { dryRun: boolean; skipConflicts?: boolean; digest?: string },
    ): Promise<ImportSettingsResponse> {
      if (document.version === 1 && options.skipConflicts !== true) {
        return deps.document.import(caller, document, {
          dryRun: options.dryRun,
        });
      }
      const actor = await operator(caller);
      const file = read(document);
      if (
        options.skipConflicts &&
        !options.dryRun &&
        options.digest === undefined
      ) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "Leaving entries out needs the digest of the plan a dry run answered",
          undefined,
          { reason_code: "digest_required" },
        );
      }
      const allows = await allowance(caller);
      const preview = async () => {
        const now = await store.read(actor, file.values);
        const judged = await judge(file, now);
        return {
          judged,
          judgedBeside: now,
          ...planSettingsTransfer(file, now, judged, definitions, allows),
        };
      };
      const { judged, judgedBeside, plan, writes } = await preview();
      const refuseLeftOut = (left: SettingsPlan["leave"]) => {
        if (options.skipConflicts || left.length === 0) return;
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The document holds entries that cannot be added here; nothing changed",
          undefined,
          {
            reason_code: "settings_conflict",
            entries: left.map(({ kind, id }) => `${kind}:${id}`),
          },
        );
      };
      refuseLeftOut(plan.leave);
      const connections = writes.lists.get("connections") ?? [];
      if (options.dryRun) return answer("dry_run", plan, connections, []);

      const confirmed = options.digest ?? plan.digest;
      let receiptIds: string[];
      let planChanged = false;
      try {
        receiptIds = await store.apply(actor, file.values, (now) => {
          const again = planSettingsTransfer(
            file,
            now,
            judged,
            definitions,
            allows,
          );
          if (
            again.plan.digest !== confirmed ||
            maskingRulesMoved(file, judgedBeside, now)
          ) {
            planChanged = true;
            // Leaves the store's transaction with nothing written.
            throw settingsStale();
          }
          return again.writes;
        });
      } catch (error) {
        if (!isSettingsStale(error)) throw error;
        const { plan: now } = await preview();
        // Nothing changed, so trying again would be refused forever: a fault
        // of ours, not the caller's to repeat.
        if (!planChanged && now.digest === confirmed) {
          throw new Error("A setting section refused a plan that still holds", {
            cause: error,
          });
        }
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The settings changed since they were previewed; nothing was imported",
          undefined,
          { reason_code: "settings_changed", plan: now },
        );
      }
      if (plan.add.length > 0) await deps.reread();
      return answer("applied", plan, connections, receiptIds);
    },
  };
}

export type SettingsTransferService = ReturnType<
  typeof createSettingsTransferService
>;
