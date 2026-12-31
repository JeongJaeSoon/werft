import type { ModelRates, UserId } from "@werft-ai/contracts";
import type { TeamActor } from "../../access-control/ports/team-store.ts";
import type { ConnectionNetwork } from "../../catalog/index.ts";
import type { ModelBilling } from "../../limits/index.ts";
import type { ListChange, Seen } from "../../list-change.ts";
import type {
  SettingsEntries,
  SettingsImportAdd,
  SettingsImportPlan,
  SettingsKind,
} from "../settings-document.ts";

export type SettingsImportResult =
  | (SettingsImportPlan & {
      /**
       * `refused`: a conflict, and nothing written.
       * `dry_run`: what `applied` would have written.
       */
      outcome: "applied" | "dry_run" | "refused";
      /** One per added row; empty when no workspace exists to keep them under. */
      receipt_ids: string[];
      /**
       * By added connection: its models the price data prices that it
       * charges nothing for. Absent when none is.
       */
      zeroed_models?: Record<string, string[]>;
    })
  | { outcome: "actor_inactive" };

/**
 * Whether migrate's automatic seed still has an installation to seed. It
 * decides once: `decided` ever after, whatever is added or removed later.
 */
export type SettingsSeedDecision =
  | { outcome: "decided"; decided_at: Date }
  /** The installation held settings already; decided now. */
  | { outcome: "not_empty" }
  | { outcome: "empty" };

/** One source of the seed, imported under the operator's import rules. */
export type SettingsSeedStep = { entries: SettingsEntries };

export type SettingsSeedResult =
  | Exclude<SettingsSeedDecision, { outcome: "empty" }>
  /** Step `step` was refused, and nothing of any step was written. */
  | (SettingsImportPlan & { outcome: "refused"; step: number })
  | {
      outcome: "applied";
      steps: SettingsImportPlan[];
      receipt_ids: string[];
    };

export interface SettingsDocumentStore {
  /**
   * Adds the entries whose id no row holds, in one transaction under the
   * settings writers' locks, or nothing when the plan has a conflict.
   * `actor` null is the operator's CLI: no one to check and a system
   * receipt; otherwise the actor must still be a live owner.
   */
  importEntries(
    entries: SettingsEntries,
    options: {
      dryRun: boolean;
      actor: TeamActor | null;
      /**
       * An added repository's git host network by id, kept on its row and
       * in its receipt; one not named is written with none.
       */
      repositoryNetworks?: ReadonlyMap<string, ConnectionNetwork>;
    },
  ): Promise<SettingsImportResult>;

  /** Decides under the import's locks, writing only to record `not_empty`. */
  decideSeed(): Promise<SettingsSeedDecision>;
  /**
   * Decides again under the import's locks and, when the installation is
   * still empty, imports each step in order as the operator's import would,
   * all in one transaction, and records the decision. A refused step leaves
   * nothing written and nothing decided.
   */
  seedEntries(steps: readonly SettingsSeedStep[]): Promise<SettingsSeedResult>;

  /**
   * What runs on `connectionId` right now, and whether a workspace's judge
   * setting names it: the active agents whose active release runs on it,
   * and the sessions not yet `failed` or `stopped` whose spec does. Counts
   * only; read when a person asks what disabling a connection would stop.
   */
  connectionUse(input: {
    connectionId: string;
  }): Promise<{ agents: number; sessions: number; judgeNamed: boolean }>;

  /**
   * Every row of one kind, disabled and removed ones too; for repositories
   * only those that are not the console App's.
   */
  listRows(kind: SettingsKind): Promise<SettingsRow[]>;

  /**
   * The console's writes, each in one transaction under the import's locks
   * and with one receipt. `create` plans the entry as an import would, so
   * an id ever taken, or a value already sealed under it, is refused; the
   * row's own value is sealed in the same transaction.
   */
  create(
    add: SettingsImportAdd,
    value: string,
    actor: TeamActor,
    /**
     * A connection's: what its endpoint resolved to, kept on the row and in
     * the receipt, with the actor's acknowledgement when that is private.
     */
    registered?: { network: ConnectionNetwork; acknowledgedPrivate: boolean },
  ): Promise<SettingsConsoleResult>;
  /**
   * Keeps a connection the operator's private allowlist names as `private`,
   * with a system receipt (`by: env_import`): the operator allowed it, so
   * no one is asked again. Only a row that holds no network yet; any other
   * is `unchanged`.
   */
  carryOperatorPrivate(
    id: string,
  ): Promise<
    { outcome: "carried"; receiptId: string | null } | { outcome: "unchanged" }
  >;
  setValue(
    owner: { kind: SettingsKind; id: string },
    value: string,
    actor: TeamActor,
  ): Promise<SettingsConsoleResult>;
  /**
   * The models an agent may name on the connection. Beside the definition,
   * never in it: the list changes over a connection's life where what it
   * points at does not. A disabled connection is refused. The receipt says
   * what the change added and removed.
   */
  setConnectionModels(
    id: string,
    change: ListChange,
    actor: TeamActor,
  ): Promise<SettingsConsoleResult>;
  /**
   * One listed model's charge, beside the definition as the models are: an
   * entry the same as the definition's `billing` with no `rates` is
   * dropped, and a write without `rates` drops the model's rates. The caller
   * checked the value against the connection's network and the price data;
   * a model the connection no longer lists is `model_not_listed`, and a change
   * of another charge than the sender had `seen` is refused (`requireSeen`).
   */
  setConnectionModelBilling(
    id: string,
    set: {
      model: string;
      billing: ModelBilling;
      rates?: ModelRates;
      seen: Seen<{ billing: ModelBilling; rates: ModelRates | null }>;
    },
    actor: TeamActor,
  ): Promise<SettingsConsoleResult>;
  /** For a repository: removed. Never undone; the id stays taken. */
  disable(
    owner: { kind: SettingsKind; id: string },
    actor: TeamActor,
  ): Promise<SettingsConsoleResult>;
  /**
   * Clears a connection's `disabled_at`. Refused when another live
   * connection holds the same definition (or an alias of it), or when its
   * own stored value is gone.
   */
  enableConnection(
    id: string,
    actor: TeamActor,
  ): Promise<SettingsConsoleResult>;
  /** Clears what the connection's provider refused, so calls go out again. */
  retryConnection(id: string, actor: TeamActor): Promise<SettingsConsoleResult>;
}

export type SettingsRow = {
  id: string;
  /** The row as an entry would be, `stored` naming its own reference. */
  entry: unknown;
  origin: "import" | "console";
  /** A stored value's last four characters; null when none is set. */
  last4: string | null;
  createdAt: Date;
  /** Disabled, or for a repository removed. */
  disabledAt: Date | null;
  /** A connection's: what it was registered as; null on a row from before. */
  network?: ConnectionNetwork | null;
  /** A connection's models; absent on the other kinds. */
  models?: readonly string[];
  /** A connection's per-model charges an operator set; absent, none. */
  billingOverrides?: Readonly<Record<string, StoredModelBilling>>;
  /**
   * What a connection's provider refuses now: its key (`model` null), or one
   * model to it.
   */
  refusals?: readonly { model: string | null; since: Date }[];
};

/**
 * One model's charge as an operator set it, who and when: `changed_by` null
 * when the operator's CLI or seed imported it, or migrate carried it, with
 * no person to name.
 */
export type StoredModelBilling = {
  billing: ModelBilling;
  /** The operator's own rates, only beside `per_token`. */
  rates?: ModelRates;
  changed_by: UserId | null;
  changed_at: string;
  /** The snapshot's PRICE_VERSION when migrate carried the rates from it. */
  carried_from?: string;
};

export type SettingsConsoleResult =
  | {
      outcome: "done";
      receiptId: string;
      /**
       * The connection's models the price data prices that the write
       * leaves charging nothing; absent or empty when none.
       */
      zeroedModels?: string[];
    }
  /** The actor lost the role the write needs after the policy's check. */
  | { outcome: "actor_inactive" }
  | { outcome: "not_found" }
  | {
      outcome: "conflict";
      /**
       * `already_exists`: the id, or a value sealed under it, is taken.
       * `not_stored`: the row holds no credential of its own to set.
       * `disabled`: the row is disabled or removed.
       * `not_disabled`: enabling a row that is already in use.
       * `definition_active`: enabling needs the definition (or an alias of
       * it) to be held by no other live connection.
       * `needs_value`: enabling a stored connection whose value is gone.
       * `kind_unsupported`: the locked connection is of a kind this build
       * no longer runs, as an older replica may still write; it may only be
       * disabled.
       * `list_changed`: a whole list that is not the stored one.
       * `too_many_models`: the changed list is over `CONNECTION_MODELS_MAX`.
       */
      reason:
        | "already_exists"
        | "not_stored"
        | "disabled"
        | "not_disabled"
        | "definition_active"
        | "needs_value"
        | "kind_unsupported"
        | "model_not_listed"
        | "list_changed"
        | "too_many_models";
    };
