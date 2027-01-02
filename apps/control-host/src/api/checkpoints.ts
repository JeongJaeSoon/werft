import type {
  ArchivedObjectSource,
  Database,
  LostCheckpoints,
} from "@werft-ai/db";
import {
  createCheckpointHistorySource,
  createPostgresCheckpointStore,
  createPostgresExtensionBundleStore,
  createWithheldFilesReader,
  forgetLostCheckpointsAtStart,
  hasUncollectedCheckpoint,
} from "@werft-ai/db";
import { createLogger, type StructuredLogger } from "@werft-ai/observability";
import {
  type CheckpointHistorySource,
  type CheckpointProtocol,
  type CheckpointServiceDependencies,
  type CheckpointVerifier,
  createCheckpointService,
  createExtensionBundleService,
  type ObjectProtection,
  rejectUnverifiedCheckpoints,
  type SessionOutputSource,
  serviceCheckpointVerifier,
} from "@werft-ai/platform";
import { installedCheckpointCodecs } from "@werft-ai/runtime-codecs";
import {
  bucketHoldsObjectVersion,
  createCheckpointObjectStore,
  createGitWorkspaceBundleVerifier,
  createObjectRouteSigner,
  createStorageS3Client,
  DEFAULT_MAX_GIT_MEMORY_BYTES,
  describeBucketEncryption,
  describeBucketProtection,
  type ObjectRouteSigner,
  objectRouteHost,
  objectStoreEndpoint,
  S3_METADATA_REQUEST_TIMEOUT_MS,
  S3_REQUEST_BOUNDS,
  type S3ClientLike,
  type S3RequestBounds,
  type S3TimeoutWarn,
  type StorageS3Settings,
  storageS3Credentials,
} from "@werft-ai/storage";
import type { GitCommandRunner } from "@werft-ai/system";
import { installationProfileFromEnv } from "../installation-profile.ts";

/** Where a protected-commits call that trusted held versions is recorded. */
const checkpointLogger = createLogger();

export type ApiCheckpointServiceDependencies = Pick<
  CheckpointServiceDependencies,
  | "codecs"
  | "maxCheckpointWorkspaceBytes"
  | "objectProtection"
  | "objects"
  | "store"
> & {
  readonly withheld: NonNullable<CheckpointServiceDependencies["withheld"]>;
  /** Tests observe the git the verifier starts; the product path never passes this. */
  readonly gitRunner?: GitCommandRunner;
  /** Address space per verifying git process; unset keeps the verifier's default. */
  readonly maxGitMemoryBytes?: number;
  /** Tests substitute a spy; the product path never passes this. */
  readonly workspaceBundles?: CheckpointServiceDependencies["workspaceBundles"];
};

/**
 * The API's CheckpointService, with its workspace bundle verifier chosen by
 * name.
 *
 * `createCheckpointService` defaults to refusing every bundle, and the
 * structural verifier would take a worker's word for its own commit, so the
 * git-backed one is named here rather than left to a default.
 */
export function createApiCheckpointService(
  deps: ApiCheckpointServiceDependencies,
): ReturnType<typeof createCheckpointService> {
  return createCheckpointService({
    codecs: deps.codecs,
    ...(deps.objectProtection === undefined
      ? {}
      : { objectProtection: deps.objectProtection }),
    objects: deps.objects,
    ...(deps.maxCheckpointWorkspaceBytes === undefined
      ? {}
      : { maxCheckpointWorkspaceBytes: deps.maxCheckpointWorkspaceBytes }),
    onProtectedCommits: (event) =>
      checkpointLogger.info(
        "Protected commits took held versions without a HEAD",
        {
          event: "checkpoint.protected_commits.held_skipped",
          held_skipped: event.heldSkipped,
          judged_revisions: event.judgedRevisions,
          pointer_revision: event.pointerRevision,
          session_id: event.sessionId,
          vouching_revision: event.vouchingRevision,
        },
      ),
    store: deps.store,
    withheld: deps.withheld,
    workspaceBundles:
      deps.workspaceBundles ??
      createGitWorkspaceBundleVerifier({
        ...(deps.gitRunner === undefined ? {} : { gitRunner: deps.gitRunner }),
        ...(deps.maxGitMemoryBytes === undefined
          ? {}
          : { maxGitMemoryBytes: deps.maxGitMemoryBytes }),
      }),
  });
}

/**
 * Smallest cap accepted: twice what the largest bundle a worker writes may
 * need. What git needs follows the largest file, a little over its size
 * (one incompressible 120 MiB file: refused at 96 MiB, verified at 128 MiB),
 * and workers write bundles up to the service's 256 MiB ceiling, so a
 * single 250 MiB file needs ~256 MiB. A cap below what
 * ordinary bundles need fails every verification, so no checkpoint would
 * ever commit; refusing to start says that once instead of on every turn.
 */
export const MIN_CHECKPOINT_GIT_MEMORY_MB = 512;

/**
 * `CHECKPOINT_GIT_MEMORY_MB`: the address space, in MiB, each git process
 * verifying a workspace bundle may use. Unset or blank keeps
 * `DEFAULT_MAX_GIT_MEMORY_BYTES`. It exists so the value can be sized
 * together with the container's memory limit: up to
 * `DEFAULT_MAX_CONCURRENT_BUNDLE_VERIFICATIONS` verifications run at once,
 * each with git fetch and index-pack alive together under this cap apiece
 * (see infra/compose.core.yml).
 */
export function checkpointGitMemoryBytesFromEnv(
  environment: CheckpointStorageEnvironment,
): number {
  const raw = environment.CHECKPOINT_GIT_MEMORY_MB?.trim();
  if (raw === undefined || raw === "") return DEFAULT_MAX_GIT_MEMORY_BYTES;
  const mb = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  const bytes = mb * 1024 * 1024;
  if (!Number.isSafeInteger(bytes) || mb < MIN_CHECKPOINT_GIT_MEMORY_MB) {
    throw new Error(
      `CHECKPOINT_GIT_MEMORY_MB must be a whole number of MiB, at least ${MIN_CHECKPOINT_GIT_MEMORY_MB}, not ${raw}`,
    );
  }
  return bytes;
}

/** The engines this control plane can read a manifest for. */
export const API_CHECKPOINT_CODECS: CheckpointServiceDependencies["codecs"] =
  Object.fromEntries(
    installedCheckpointCodecs.map((codec) => [codec.engine, codec]),
  );

/**
 * Read: `S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` and
 * `AWS_SECRET_ACCESS_KEY` (optional together; see `storageS3Credentials`),
 * the store's address (optional; see `objectStoreEndpoint`),
 * `CHECKPOINT_OBJECT_STORE` and `CHECKPOINT_OBJECT_PROTECTION`.
 * `CHECKPOINT_OBJECT_STORE=disabled` runs the API with no object store: every
 * checkpoint is refused and the worker checkpoint protocol answers
 * CHECKPOINT_UNAVAILABLE. It has to be said out loud — a missing bucket is a
 * misconfiguration, and one that would otherwise hide behind turns that keep
 * finalizing without a checkpoint.
 *
 * `CHECKPOINT_OBJECT_PROTECTION` is `locked` (default) or `unversioned`, the
 * CheckpointService `objectProtection`. Degrading to `unversioned` has to be
 * said out loud for the same reason.
 *
 * `CHECKPOINT_OBJECT_ENCRYPTION_CHECK` is `enforce` (default) or `warn`: what
 * `assertCheckpointBucketEncryption` does with a bucket whose default
 * encryption is not SSE-S3.
 *
 * `CHECKPOINT_OBJECTS_LOST` is `refuse` (default) or `forget`: what
 * `checkpointObjectsAtStart` does on a bucket that holds no object version
 * while the database still has checkpoints. `forget` gives those checkpoints
 * up without asking anyone, so it is accepted only where an empty bucket is
 * the expected result of a restart: `INSTALLATION_PROFILE=test` and an
 * `AWS_ENDPOINT_URL` that names LocalStack. Anywhere else it is refused here.
 */
export type CheckpointStorageEnvironment = Readonly<
  Record<string, string | undefined>
>;

export type CheckpointStorageConfig = StorageS3Settings & {
  bucket: string;
  /** Absent means `enforce`. */
  encryptionCheck?: "warn";
  /** Absent means `refuse`. */
  objectsLost?: "forget";
  protection: ObjectProtection;
};

export function checkpointStorageConfigFromEnv(
  environment: CheckpointStorageEnvironment,
): CheckpointStorageConfig | "disabled" {
  const mode = environment.CHECKPOINT_OBJECT_STORE?.trim();
  if (mode === "disabled") return "disabled";
  if (mode !== undefined && mode !== "" && mode !== "s3") {
    throw new Error(
      `CHECKPOINT_OBJECT_STORE must be "s3" (default) or "disabled", not ${mode}`,
    );
  }
  const endpoint = objectStoreEndpoint(environment);
  let endpointHost: string | undefined;
  if (endpoint) {
    let parsed: URL | undefined;
    try {
      parsed = new URL(endpoint.url);
    } catch {
      parsed = undefined;
    }
    // A bare host:port parses as a URL whose scheme is the host name; the
    // SDK needs an http(s) origin.
    // The value is not echoed: an endpoint pasted with userinfo would put
    // a credential into the startup log.
    if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
      throw new Error(`${endpoint.variable} is not an http(s) URL`);
    }
    if (parsed.username !== "" || parsed.password !== "") {
      throw new Error(`${endpoint.variable} must not carry userinfo`);
    }
    endpointHost = parsed.hostname;
  }
  // The bucket is named first so an empty environment is reported as the
  // missing object store, not as a missing key.
  const bucket = required(environment.S3_BUCKET, "S3_BUCKET");
  const protection = environment.CHECKPOINT_OBJECT_PROTECTION?.trim();
  if (
    protection !== undefined &&
    protection !== "" &&
    protection !== "locked" &&
    protection !== "unversioned"
  ) {
    throw new Error(
      `CHECKPOINT_OBJECT_PROTECTION must be "locked" (default) or "unversioned", not ${protection}`,
    );
  }
  const encryptionCheck =
    environment.CHECKPOINT_OBJECT_ENCRYPTION_CHECK?.trim();
  if (
    encryptionCheck !== undefined &&
    encryptionCheck !== "" &&
    encryptionCheck !== "enforce" &&
    encryptionCheck !== "warn"
  ) {
    throw new Error(
      `CHECKPOINT_OBJECT_ENCRYPTION_CHECK must be "enforce" (default) or "warn", not ${encryptionCheck}`,
    );
  }
  const profile = installationProfileFromEnv(environment);
  const objectsLost = environment.CHECKPOINT_OBJECTS_LOST?.trim();
  if (
    objectsLost !== undefined &&
    objectsLost !== "" &&
    objectsLost !== "refuse" &&
    objectsLost !== "forget"
  ) {
    throw new Error(
      `CHECKPOINT_OBJECTS_LOST must be "refuse" (default) or "forget", not ${objectsLost}`,
    );
  }
  if (objectsLost === "forget") {
    if (profile !== "test") {
      throw new Error(
        "CHECKPOINT_OBJECTS_LOST=forget gives up lost checkpoints without asking, so it is accepted only on a test installation: INSTALLATION_PROFILE must be test",
      );
    }
    if (!isLocalstackHost(endpointHost)) {
      throw new Error(
        "CHECKPOINT_OBJECTS_LOST=forget is accepted only when the object store is LocalStack, which empties on a restart: the host of AWS_ENDPOINT_URL must start with the label localstack",
      );
    }
  }
  const region = required(environment.AWS_REGION, "AWS_REGION");
  // Both keys or neither: without them the SDK's default chain (IRSA on
  // EKS) signs. One alone is a half-written Secret, not a choice.
  const accessKeyId = optional(environment.AWS_ACCESS_KEY_ID);
  const secretAccessKey = optional(environment.AWS_SECRET_ACCESS_KEY);
  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    const [missing, set] =
      accessKeyId === undefined
        ? ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]
        : ["AWS_SECRET_ACCESS_KEY", "AWS_ACCESS_KEY_ID"];
    throw new Error(
      `${missing} is required with ${set}; set both, or neither to use the default AWS credential chain`,
    );
  }
  return {
    bucket,
    ...(accessKeyId !== undefined && secretAccessKey !== undefined
      ? { credentials: { accessKeyId, secretAccessKey } }
      : {}),
    ...(endpoint ? { endpoint: endpoint.url } : {}),
    ...(encryptionCheck === "warn" ? { encryptionCheck } : {}),
    ...(objectsLost === "forget" ? { objectsLost } : {}),
    protection: protection === "unversioned" ? "unversioned" : "locked",
    region,
  };
}

/**
 * Whether an endpoint host is LocalStack as the trial installations name it:
 * the Compose service `localstack`, or a Kubernetes Service of that name
 * reached as `localstack.<namespace>.svc…`.
 */
function isLocalstackHost(host: string | undefined): boolean {
  return host?.split(".")[0] === "localstack";
}

function required(value: string | undefined, name: string): string {
  if (!value || value.trim() === "") {
    throw new Error(
      `${name} is required for the checkpoint object store (set CHECKPOINT_OBJECT_STORE=disabled to run without one)`,
    );
  }
  return value;
}

function optional(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

export type ApiCheckpoints = {
  verifier: CheckpointVerifier;
  protocol: CheckpointProtocol | undefined;
  outputs: SessionOutputSource & CheckpointHistorySource;
};

/**
 * What the worker gateway is bound to: the storage-backed verifier and the
 * checkpoint protocol when an object store is configured, and the fail-closed
 * verifier with no protocol when it is explicitly disabled.
 */
export function createApiCheckpoints(
  db: Database,
  config: CheckpointStorageConfig | "disabled",
  maxGitMemoryBytes?: number,
  maxCheckpointWorkspaceBytes?: CheckpointServiceDependencies["maxCheckpointWorkspaceBytes"],
): ApiCheckpoints {
  // The rows say what each checkpoint changed whether or not a store is set.
  const history = createCheckpointHistorySource(db);
  if (config === "disabled") {
    return {
      verifier: rejectUnverifiedCheckpoints,
      protocol: undefined,
      // Without a store no checkpoint is ever committed.
      outputs: {
        readOutputs: async () => ({ status: "none" }),
        openOutput: async () => ({ status: "missing" }),
        listCheckpoints: history.listCheckpoints,
      },
    };
  }
  const service = createApiCheckpointService({
    codecs: API_CHECKPOINT_CODECS,
    objectProtection: config.protection,
    objects: createCheckpointObjectStore({
      bucket: config.bucket,
      client: checkpointS3Client(config),
    }),
    store: createPostgresCheckpointStore(db),
    withheld: createWithheldFilesReader(db),
    ...(maxGitMemoryBytes === undefined ? {} : { maxGitMemoryBytes }),
    ...(maxCheckpointWorkspaceBytes === undefined
      ? {}
      : { maxCheckpointWorkspaceBytes }),
  });
  return {
    verifier: serviceCheckpointVerifier(service),
    protocol: service,
    outputs: {
      readOutputs: service.readOutputs,
      openOutput: service.openOutput,
      listCheckpoints: history.listCheckpoints,
    },
  };
}

/** Where the rows the archive job moved out are read. */
export function archivedObjectSource(
  config: CheckpointStorageConfig | "disabled",
): ArchivedObjectSource | undefined {
  if (config === "disabled") return undefined;
  const objects = createCheckpointObjectStore({
    bucket: config.bucket,
    client: checkpointS3Client(config),
  });
  return { get: (key, version) => objects.get(key, version) };
}

export function extensionBundleSource(
  config: CheckpointStorageConfig | "disabled",
  db: Database,
):
  | { archive(workspaceId: string, digest: string): Promise<Uint8Array | null> }
  | undefined {
  const objects = extensionBundleObjects(config);
  if (objects === undefined) return undefined;
  const bundles = createExtensionBundleService({
    store: createPostgresExtensionBundleStore(db),
    objects,
  });
  return {
    archive: (workspaceId, digest) => bundles.archive(workspaceId, digest),
  };
}

/**
 * Where bundle tars and deletion records live: the checkpoint bucket, or
 * nowhere when it is off.
 */
export function extensionBundleObjects(
  config: CheckpointStorageConfig | "disabled",
) {
  if (config === "disabled") return undefined;
  return createCheckpointObjectStore({
    bucket: config.bucket,
    client: checkpointS3Client(config),
  });
}

/**
 * Where a checkpoint S3 call that ran out its bound is reported. The same
 * logger server.ts builds, so the line lands beside the request it held.
 */
const s3Logger = createLogger();
const warnS3Timeout: S3TimeoutWarn = (message, fields) =>
  s3Logger.warn(message, fields);

export function checkpointS3Client(config: CheckpointStorageConfig) {
  return createStorageS3Client(
    { s3: config },
    S3_REQUEST_BOUNDS,
    warnS3Timeout,
  );
}

/**
 * What the bucket checks of a start run under. Each is one small read, so
 * none is held to the upload-sized `requestTimeout` of S3_REQUEST_BOUNDS,
 * the only bound Bun enforces before the response headers: a store that took
 * the connection, or dropped its packets, and never answered kept a start
 * waiting 300 s a try with nothing logged yet.
 */
const BUCKET_CHECK_BOUNDS: S3RequestBounds = {
  ...S3_REQUEST_BOUNDS,
  requestTimeout: S3_METADATA_REQUEST_TIMEOUT_MS,
};

function bucketCheckS3Client(config: CheckpointStorageConfig) {
  return createStorageS3Client(
    { s3: config },
    BUCKET_CHECK_BOUNDS,
    warnS3Timeout,
  );
}

/**
 * What signs the workers' object store requests: the same bucket
 * and credentials the API itself uses, which is why they stay in this process.
 */
export function checkpointObjectRouteSigner(
  config: CheckpointStorageConfig,
): ObjectRouteSigner {
  return createObjectRouteSigner({
    bucket: config.bucket,
    credentials: storageS3Credentials(config),
    ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint }),
    region: config.region,
  });
}

/**
 * The host the object store is reached at, as the signer above addresses
 * it: the endpoint's, or with none the bucket's own name at AWS.
 */
export function checkpointObjectStoreHost(
  config: CheckpointStorageConfig,
): string {
  return objectRouteHost({
    bucket: config.bucket,
    ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint }),
    region: config.region,
  });
}

/**
 * Refuses to start a `locked` deployment on a bucket that cannot pin or hold
 * versions. Every finalize would otherwise fail on its first hold — and a
 * bucket with versioning but no Object Lock would still verify, which reads
 * like protection until the first hold is refused. `unversioned` is checked
 * for nothing; the operator has said what it gives up.
 */
export async function assertCheckpointBucketProtection(
  config: CheckpointStorageConfig,
): Promise<void> {
  if (config.protection !== "locked") return;
  const client = bucketCheckS3Client(config);
  try {
    const found = await describeBucketProtection(client, config.bucket);
    if (found.versioning !== "Enabled" || !found.objectLock) {
      throw new Error(
        `Checkpoint bucket ${config.bucket} has versioning ${found.versioning} and Object Lock ${found.objectLock ? "enabled" : "not configured"}; CHECKPOINT_OBJECT_PROTECTION=locked needs both (set it to "unversioned" to run without version pinning and holds)`,
      );
    }
  } finally {
    client.destroy();
  }
}

/**
 * The default encryption a checkpoint bucket must have: SSE-S3. Checkpoint
 * writes name no encryption, so the bucket default is what every object
 * gets. SSE-KMS is not accepted in its place: every worker would need
 * GenerateDataKey on the key, which is exactly the credential
 * narrows, and a worker without it fails its first write rather than this
 * check.
 */
const CHECKPOINT_BUCKET_ENCRYPTION = "AES256";

/**
 * Refuses to start on a checkpoint bucket whose default encryption is not
 * `CHECKPOINT_BUCKET_ENCRYPTION`, whatever the protection mode: an
 * unversioned deployment still stores transcripts and workspaces.
 * `CHECKPOINT_OBJECT_ENCRYPTION_CHECK=warn` reports it through `warn` and
 * starts anyway.
 */
export async function assertCheckpointBucketEncryption(
  config: CheckpointStorageConfig,
  options: {
    /** Tests substitute a fake; the product path never passes this. */
    readonly client?: S3ClientLike;
    readonly warn: (message: string, fields: { bucket: string }) => void;
  },
): Promise<void> {
  const check = async (client: S3ClientLike) => {
    const found = await describeBucketEncryption(client, config.bucket);
    if (found === CHECKPOINT_BUCKET_ENCRYPTION) return;
    const message = `Checkpoint bucket ${config.bucket} encrypts new objects with ${found}; checkpoints need the bucket default SSE-S3 (${CHECKPOINT_BUCKET_ENCRYPTION})`;
    if (config.encryptionCheck !== "warn") {
      throw new Error(
        `${message} (set CHECKPOINT_OBJECT_ENCRYPTION_CHECK=warn to start anyway)`,
      );
    }
    options.warn(message, { bucket: config.bucket });
  };
  if (options.client !== undefined) return check(options.client);
  const client = bucketCheckS3Client(config);
  try {
    await check(client);
  } finally {
    client.destroy();
  }
}

export type LostCheckpointObjectsDecision = "present" | "refuse" | "forget";

/**
 * How long the second look at the bucket may take. It runs while the forget
 * holds its session locks, so it has to end well inside the database's
 * idle-in-transaction limit (30 s). Past it the start fails with nothing given
 * up, and the next start tries again.
 */
const SECOND_LOOK_DEADLINE_MS = 10_000;

/**
 * What a start does about the checkpoints the database still has, decided in
 * this one place. A bucket that holds any object version is `present`, even
 * when some of its objects are gone: a restore finds that gap, and the backup
 * checks each version. Only a bucket that holds none counts as lost, which is
 * refused unless `CHECKPOINT_OBJECTS_LOST=forget` was accepted
 * (checkpointStorageConfigFromEnv).
 */
export async function lostCheckpointObjectsDecision(
  config: CheckpointStorageConfig,
  client: S3ClientLike,
): Promise<LostCheckpointObjectsDecision> {
  if (await bucketHoldsObjectVersion(client, config.bucket)) return "present";
  return config.objectsLost === "forget" ? "forget" : "refuse";
}

/**
 * Run at start while the database still has checkpoints a restore or a
 * backup reads. A lost or replaced S3 volume, migration from an older
 * LocalStack store, or a volatile test-ops LocalStack can leave PostgreSQL
 * references without their objects; every such session would fail its
 * restore instead. On `refuse` this throws and the API does not start; on
 * `forget` it gives the checkpoints up through `options.forget` and answers
 * what was lost, for the caller to log. This only catches the empty bucket
 * fast. It does not replace the backup's per-version check.
 */
export async function checkpointObjectsAtStart(
  config: CheckpointStorageConfig,
  options: {
    readonly hasUncollectedCheckpoint: () => Promise<boolean>;
    /**
     * Runs only on the `forget` decision. It is handed the decision to make
     * again once it holds its locks: an API beside this one may have
     * committed a checkpoint since the bucket was read.
     */
    readonly forget: (
      stillLost: () => Promise<boolean>,
    ) => Promise<LostCheckpoints>;
    /** Tests substitute a fake; the product path never passes this. */
    readonly client?: S3ClientLike;
    /** Tests shorten SECOND_LOOK_DEADLINE_MS; the product path never passes this. */
    readonly secondLookDeadlineMs?: number;
  },
): Promise<LostCheckpoints | undefined> {
  if (!(await options.hasUncollectedCheckpoint())) return undefined;
  const deadlineMs = options.secondLookDeadlineMs ?? SECOND_LOOK_DEADLINE_MS;
  const check = async (client: S3ClientLike) => {
    const decision = await lostCheckpointObjectsDecision(config, client);
    if (decision === "present") return undefined;
    if (decision === "forget") {
      const lost = await options.forget(async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            lostCheckpointObjectsDecision(config, client).then(
              (second) => second === "forget",
            ),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error(
                      `Checkpoint bucket ${config.bucket} did not answer within ${deadlineMs} ms when it was read again before giving up its lost checkpoints; nothing was given up`,
                    ),
                  ),
                deadlineMs,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      });
      // Nothing when another start forgot them first, or the second look
      // found an object.
      return lost.held.length + lost.unchanged.length > 0 ? lost : undefined;
    }
    throw new Error(
      `Checkpoint bucket ${config.bucket} holds no object version, but the database still has checkpoints that restores read: the object store lost its data while the database kept it. The S3 volume may have been lost or replaced, or this installation may be migrating from an older LocalStack store; test-ops LocalStack still loses S3 state on restart. If a backup holds the checkpoint objects, restore it into a new, unused compose project with \`scripts/restore.sh\` and verify it with \`scripts/verify-restore.sh\`. Otherwise, keep accounts, keys and sessions and give up only the lost checkpoints with \`scripts/local.sh forget-lost-checkpoints\` (their sessions wait for a recovery decision), or start the local installation over in the mode it runs in, \`scripts/local.sh reset\` or \`scripts/local.sh reset --fake-model\` (it deletes every session)`,
    );
  };
  if (options.client !== undefined) return check(options.client);
  const client = bucketCheckS3Client(config);
  try {
    return await check(client);
  } finally {
    client.destroy();
  }
}

/** checkpointObjectsAtStart on the API's own database, saying what it gave up. */
export async function giveUpLostCheckpointsAtStart(
  config: CheckpointStorageConfig,
  db: Database,
  logger: Pick<StructuredLogger, "warn">,
): Promise<void> {
  const lost = await checkpointObjectsAtStart(config, {
    hasUncollectedCheckpoint: () => hasUncollectedCheckpoint(db),
    forget: (stillLost) =>
      forgetLostCheckpointsAtStart(db, new Date(), stillLost),
  });
  if (lost === undefined) return;
  logger.warn(
    "The object store came back empty, so the checkpoints it held were given up at start (CHECKPOINT_OBJECTS_LOST=forget); the recovery_required sessions wait for a recovery decision",
    {
      bucket: config.bucket,
      sessions: lost.held.length + lost.unchanged.length,
      recovery_required: lost.held,
      unchanged: lost.unchanged,
    },
  );
}

/**
 * The operator's way past checkpointObjectsAtStart short of a reset:
 * runs `forget` only in the state that guard refuses, a bucket holding no
 * object version while the database still has uncollected checkpoints.
 * A bucket with any version left did not lose everything, so nothing is
 * given up there; a missing object or two is the backup's per-version
 * check to find.
 *
 * An empty bucket that is not the installation's looks the same, and only the
 * operator can tell: without `bucket`, the name they give, it says what it
 * would give up and changes nothing, and another name is refused.
 */
export async function forgetLostCheckpointObjects(
  config: CheckpointStorageConfig,
  options: {
    readonly bucket: string | undefined;
    readonly countSessions: () => Promise<number>;
    readonly forget: () => Promise<LostCheckpoints>;
    /** Tests substitute a fake; the product path never passes this. */
    readonly client?: S3ClientLike;
  },
): Promise<{ readonly sessions: number; readonly lost?: LostCheckpoints }> {
  const sessions = await options.countSessions();
  if (sessions === 0) return { sessions };
  const check = async (client: S3ClientLike) => {
    if (await bucketHoldsObjectVersion(client, config.bucket)) {
      throw new Error(
        `Checkpoint bucket ${config.bucket} still holds object versions, so it did not lose its checkpoints; nothing was changed`,
      );
    }
    if (options.bucket === undefined) return { sessions };
    if (options.bucket !== config.bucket) {
      throw new Error(
        `The checkpoint bucket is ${config.bucket}, not ${options.bucket}; the checkpoints of ${sessions} session(s) would be given up, and nothing was changed`,
      );
    }
    return { sessions, lost: await options.forget() };
  };
  if (options.client !== undefined) return check(options.client);
  const client = checkpointS3Client(config);
  try {
    return await check(client);
  } finally {
    client.destroy();
  }
}
