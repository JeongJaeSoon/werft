import type {
  CatalogProviderConfig,
  CatalogRepositoryConfig,
  ConnectionNetwork,
  StoredOwnerKind,
} from "../../catalog/index.ts";
import type { ModelBilling, ModelRateBook } from "../../limits/index.ts";

/**
 * The installation's settings in one read: connections not disabled, and
 * repositories that carry their own credential or none (the
 * console App's rows are CatalogRepositoryStore's), each in the shape a
 * settings document gives the entry.
 */
export interface InstallationSettings {
  /** `settings_generation` as it was before the rows were read. */
  generation: number;
  connections: ReadonlyArray<{
    id: string;
    provider: CatalogProviderConfig;
    /** The models an agent may name on it; absent reads as none. */
    models?: readonly string[];
    /** What the endpoint was registered as; absent on a row from before. */
    network?: ConnectionNetwork | undefined;
    /** What the operator set some of its models' charge to; absent, none. */
    billingOverrides?: Readonly<Record<string, ModelBilling>> | undefined;
    /** The operator's own rates for some of its models; absent, none. */
    modelRates?: ModelRateBook | undefined;
  }>;
  repositories: ReadonlyArray<{
    id: string;
    repository: CatalogRepositoryConfig;
    network?: ConnectionNetwork | undefined;
    /** GitHub's own number of it; absent until GitHub was asked. */
    githubId?: number | undefined;
  }>;
  /**
   * Stored values by their reference (`connection:<id>`, …): only when the
   * read was asked to open them, and only a row's own.
   */
  stored: ReadonlyMap<string, string>;
  /** References whose value the key service did not open; absent reads as none. */
  notOpened?: ReadonlySet<string>;
  /** Rows left out because they no longer parse, as `<kind>:<id>`. */
  invalid: readonly string[];
}

export interface InstallationSettingsStore {
  /**
   * One snapshot of the rows and the generation they were read at. Without
   * `openStored` no value is decrypted, for a process that holds none.
   */
  read(options?: { openStored?: boolean }): Promise<InstallationSettings>;
  /**
   * Sets the value behind `stored: <kind>:<id>` under a new
   * `secret_version`, kept under the installation's first workspace.
   */
  putStoredValue(
    owner: { kind: StoredOwnerKind; id: string },
    value: string,
    updatedBy: string | null,
  ): Promise<void>;
}
