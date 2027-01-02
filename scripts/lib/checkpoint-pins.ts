/**
 * Checkpoint object versions across a backup and a restore.
 *
 * A checkpoint names every object by S3 version, and a version id
 * is the store's to assign: no PUT can ask for one, so a restored bucket
 * holds the same bytes under new ids. Replication would keep them, but only
 * between two live buckets; a backup is a directory. The restore therefore
 * re-pins: it finds the version each byte-identical object got in the new
 * bucket, rewrites each committed manifest with those versions under the
 * key it always had, and holds everything.
 *
 * Two passes live here, both refusing rather than guessing:
 *
 * - `captureCheckpointObjects` (backup) reads what every checkpoint row pins
 *   — at its version, not whatever the key holds now — and makes the backup
 *   directory carry those bytes. A key overwritten or delete-marked after
 *   its checkpoint committed would otherwise be backed up as the damage.
 * - `planRepin` + `applyRepin` (restore) verify every row against the
 *   restored bucket before writing anything, then write the manifests, read
 *   them back and hold every version. The caller commits the DB rows.
 *
 * What the archive job moved out of the database (`session_event_archives`,
 * `model_call_archives`) goes through the same two passes: captured at its
 * version, found again by its bytes in the restored bucket and held there.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import {
  MAX_RESTORE_CONFIGS,
  type PlatformPrompt,
  type RuntimeConfig,
  type SpecSource,
  specSourceSchema,
} from "@werft-ai/contracts";
import { LOST_VERSION, SESSION_DEFER_REASON_SQL } from "@werft-ai/db";
import {
  connectionModels,
  connectionOf,
  legacyConfigsFromRow,
  runtimeConfigOfSpec,
  type SessionCatalog,
} from "@werft-ai/platform";
import type {
  CheckpointCodec,
  CheckpointManifest,
  CheckpointObjectStore,
  CheckpointOutput,
  CompatibilityMismatch,
  ObjectRef,
  RestorableRuntime,
  RuntimeFingerprint,
  TranscriptRevision,
} from "@werft-ai/runtime-core";
import {
  parseImageRuntime as parseReleaseRuntime,
  sha256Hex,
  storedOutputs,
} from "@werft-ai/runtime-core";
import { digestVersion, ReadObjects } from "./read-objects.ts";

/**
 * Whether cleanup row `k` of session `s` is one no restore brings back:
 * being purged, or one the purge could take: closed and deleted, with its
 * restore days over and no decision open that the cleanup puts it back for.
 * The purge deletes a session's objects before its rows, so a backup taken
 * meanwhile can hold rows naming objects it lacks. verify-restore.sh's
 * UNRESTORABLE repeats the condition.
 */
const UNRESTORABLE_CLEANUP = `(k.state = 'purging' OR (k.state = 'deleted'
         AND s.admission_state = 'closed'
         AND k.purge_after <= now() AND (${SESSION_DEFER_REASON_SQL}) IS NULL))`;

/**
 * The session pointers a restore check asks a plan for. Left join, so a
 * pointer whose checkpoints row is missing still comes out and fails. A
 * pointer whose checkpoint was collected is left out: its objects were given
 * up (a start that found the bucket empty), nothing restores from it, and
 * reading it would only fail the check for every other session.
 */
export const SESSION_POINTERS_SQL = `SELECT s.id, s.checkpoint_revision AS revision, c.manifest_ref, c.manifest_sha256, c.manifest_version,
            s.owner_id, s.model, s.repository_id, s.repository_mode, s.repo_url, s.branch,
            s.spec_source, s.legacy_runtime_configs,
            r.policy_pins ? 'github' AS release_github,
            s.platform_prompt
     FROM sessions s LEFT JOIN checkpoints c
       ON c.session_id = s.id AND c.revision = s.checkpoint_revision
     LEFT JOIN agent_releases r ON r.id = s.agent_release_id
     WHERE s.checkpoint_revision IS NOT NULL AND c.collected_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM session_cleanups k WHERE k.session_id = s.id
         AND ${UNRESTORABLE_CLEANUP})
     ORDER BY s.id`;

/**
 * Sessions no restore brings back (`UNRESTORABLE_CLEANUP`). The restore
 * leaves their rows as they are, unpinned, and the next purge run takes them
 * and finishes.
 */
export const UNRESTORABLE_SESSIONS_SQL = `SELECT k.session_id FROM session_cleanups k
     JOIN sessions s ON s.id = k.session_id
     WHERE ${UNRESTORABLE_CLEANUP}
     ORDER BY 1`;

/**
 * Run once on a restored database, after its re-pin: a session no restore
 * brings back is left to the purge for good, so that nothing shows it without
 * its objects. Every other deletion that is scheduled stays so, and the API
 * counts its days anew as it starts (packages/db booked-deletions.ts).
 */
export const LEAVE_TO_PURGE_SQL = `UPDATE session_cleanups
     SET state = 'purging', purge_claimed_at = 'epoch'
     WHERE session_id IN (SELECT k.session_id FROM session_cleanups k
       JOIN sessions s ON s.id = k.session_id
       WHERE ${UNRESTORABLE_CLEANUP})`;

/** What a restore leaves out for `UNRESTORABLE_SESSIONS_SQL`, as counted on its line. */
export function unrestorableRows(
  unrestorable: ReadonlySet<string | null>,
  rows: readonly { sessionId: string }[],
  archives: readonly Pick<ArchiveRow, "sessionId">[],
): { sessions: number; checkpoints: number; archives: number } {
  const of = (list: readonly Pick<ArchiveRow, "sessionId">[]) =>
    list.filter((row) => unrestorable.has(row.sessionId));
  const checkpoints = of(rows);
  const archived = of(archives);
  return {
    sessions: new Set([...checkpoints, ...archived].map((row) => row.sessionId))
      .size,
    checkpoints: checkpoints.length,
    archives: archived.length,
  };
}

/** One `checkpoints` row, as far as its objects are concerned. */
export type CheckpointRow = {
  readonly manifestRef: string;
  readonly manifestSha256: string;
  readonly manifestVersion: string | null;
  readonly revision: number;
  readonly sessionId: string;
};

export type Codecs = Readonly<Record<string, CheckpointCodec>>;

export class CheckpointPinError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `${problems.length} problem(s) with files in the object store:\n  ${problems.join("\n  ")}`,
    );
    this.name = "CheckpointPinError";
  }
}

function recordCheckpointPinProblem(
  problems: string[],
  owner: string,
  error: unknown,
) {
  if (error instanceof CheckpointPinError) {
    problems.push(...error.problems.map((problem) => `${owner}: ${problem}`));
  } else {
    problems.push(`${owner}: ${(error as Error).message}`);
  }
}

/**
 * What a worker image stamps a checkpoint with (verify-restore.sh --image):
 * its engine build, and the profile digest its own code computes from each
 * session's claim (apps/worker/src/image-runtime.ts).
 */
export type ImageRuntime = Omit<RuntimeFingerprint, "profileSha256"> & {
  readonly profiles: Readonly<
    Record<
      string,
      | {
          profileSha256: string;
          legacyProfileSha256?: string;
          /** What the earlier digest schemes the image resumes compute. */
          earlierSchemeProfileSha256s?: readonly string[];
        }
      | { error: string }
    >
  >;
};

export function parseImageRuntime(text: string): ImageRuntime {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`image runtime is not JSON: ${text}`);
  }
  const record = (
    typeof parsed === "object" && parsed !== null ? parsed : {}
  ) as Record<string, unknown>;
  const field = (name: keyof Omit<ImageRuntime, "profiles">) => {
    const value = record[name];
    if (typeof value !== "string" || value === "") {
      throw new Error(`image runtime has no ${name}: ${text}`);
    }
    return value;
  };
  const build = {
    cliVersion: field("cliVersion"),
    engine: field("engine"),
    sdkVersion: field("sdkVersion"),
  };
  const { profiles } = record;
  if (
    typeof profiles !== "object" ||
    profiles === null ||
    Array.isArray(profiles) ||
    !Object.values(profiles).every(
      (profile) =>
        typeof profile?.profileSha256 === "string" ||
        typeof profile?.error === "string",
    )
  ) {
    throw new Error(`image runtime has no profiles: ${text}`);
  }
  return { ...build, profiles: profiles as ImageRuntime["profiles"] };
}

/**
 * The earlier SDK and CLI builds of a `--restorable-runtimes` file, held to
 * what a release runtime may name for the image: well formed, none its own.
 */
export function restorableBuildsOf(
  text: string,
  image: Pick<ImageRuntime, "engine" | "sdkVersion" | "cliVersion">,
): readonly RestorableRuntime[] {
  let builds: unknown;
  try {
    builds = JSON.parse(text);
  } catch {
    throw new Error(`--restorable-runtimes is not JSON: ${text}`);
  }
  const { engine, sdkVersion, cliVersion } = image;
  return (
    parseReleaseRuntime(
      JSON.stringify({
        engine,
        sdkVersion,
        cliVersion,
        restorableRuntimes: builds,
      }),
    ).restorableRuntimes ?? []
  );
}

/**
 * The runtime a restore plan is asked for: what the target image computes
 * for the session, or, with no image named, exactly the runtime the
 * checkpoint was sealed under. Throws when the image computed no digest.
 */
export function planRuntime(
  sealed: RuntimeFingerprint,
  image: ImageRuntime | undefined,
  sessionId: string,
): RuntimeFingerprint {
  if (image === undefined) return sealed;
  const profile = Object.hasOwn(image.profiles, sessionId)
    ? image.profiles[sessionId]
    : undefined;
  if (profile === undefined) {
    throw new Error("the target image was given no claim for this session");
  }
  if ("error" in profile) {
    throw new Error(
      `the target image computed no profile digest: ${profile.error}`,
    );
  }
  const { profiles: _profiles, ...build } = image;
  return { ...build, profileSha256: profile.profileSha256 };
}

/** Stands in for the egress token: the digest leaves the credential out. */
const STAND_IN_TOKEN = "verify-restore-stand-in";

/**
 * The claim fields a worker hashes into a checkpoint's profile digest, as
 * the API would hand them to this session now: its owner and the spec the
 * session pinned from its release (worker-gateway.ts `specConfigOf`). A
 * session the catalog no longer lets run — its connection gone or no longer
 * offering its model, its repository re-pointed — is refused, as a claim
 * would refuse it. The token is a stand-in; the digest leaves it out.
 */
export function sessionClaim(
  session: ClaimedSession,
  catalog: SessionCatalog,
): SessionClaim {
  const spec = runnableSpec(session, catalog);
  return claimOf(
    session,
    runtimeConfigOfSpec(
      spec,
      STAND_IN_TOKEN,
      session.repositoryMode === "repository",
    ),
  );
}

/**
 * The claims a target image is asked for besides sessionClaim, keyed by
 * legacyConfigKey, in the order and under the cap the gateway's
 * `restoreRuntimesOf` offers restore configs: the configs the session ran
 * before its model moved, newest first. With the built-in `github` server
 * the gateway spends one more config on each (and one on the config it
 * runs); a claim is offered only when all of its configs fit, so the count
 * errs towards a FAIL rather than a PASS the claim would not back. Refused
 * as sessionClaim refuses.
 */
export function restoreClaims(
  session: ClaimedSession & { readonly id: string },
  catalog: SessionCatalog,
): [key: string, claim: SessionClaim][] {
  runnableSpec(session, catalog);
  const perConfig = session.githubAttached ? 2 : 1;
  let used = session.githubAttached ? 1 : 0;
  const claims: [string, SessionClaim][] = [];
  for (const [index, config] of session.legacyConfigs.entries()) {
    used += perConfig;
    if (used > MAX_RESTORE_CONFIGS) break;
    claims.push([legacyConfigKey(session.id, index), claimOf(session, config)]);
  }
  return claims;
}

export type ClaimedSession = ClaimOwner & {
  readonly branch: string | null;
  readonly model: string | null;
  // The spec the session pinned (sessions.spec_source); null when the row
  // holds none or one that no longer parses.
  readonly spec: SpecSource | null;
  // sessions.legacy_runtime_configs as a claim reads them.
  readonly legacyConfigs: readonly RuntimeConfig[];
  // Whether the release pins GitHub settings (mcp-egress.ts sessionGitHubMcpOf).
  readonly githubAttached: boolean;
  readonly repoUrl: string | null;
  readonly repositoryId: string | null;
};

/** What every claim of a session carries whichever config it is made for. */
type ClaimOwner = {
  readonly ownerId: string;
  readonly repositoryMode: "repository" | "none";
  // The row's platform_prompt as stored, unread: the image's claim schema
  // judges it as a worker would. Null for a revision 0 session.
  readonly platformPrompt: unknown;
};

/** A `sessions` row with its release's GitHub pin, as read for a plan. */
export type SessionRow = {
  platform_prompt: unknown;
  branch: string | null;
  id: string;
  model: string | null;
  owner_id: string;
  spec_source: unknown;
  legacy_runtime_configs: unknown;
  release_github: boolean | null;
  repo_url: string | null;
  repository_id: string | null;
  repository_mode: "repository" | "none";
};

export function claimedSessionOf(
  row: SessionRow,
): ClaimedSession & { readonly id: string } {
  return {
    id: row.id,
    branch: row.branch,
    model: row.model,
    ownerId: row.owner_id,
    spec: specSourceSchema.safeParse(row.spec_source).data ?? null,
    legacyConfigs: legacyConfigsFromRow(row.legacy_runtime_configs),
    // Counted as attached whenever pinned, unreadable or not: one config too
    // many only makes the count stricter.
    githubAttached: row.release_github === true,
    repoUrl: row.repo_url,
    repositoryId: row.repository_id,
    repositoryMode: row.repository_mode,
    platformPrompt: row.platform_prompt ?? null,
  };
}

function runnableSpec(
  session: ClaimedSession,
  catalog: SessionCatalog,
): SpecSource {
  const { spec } = session;
  if (spec === null) {
    throw new Error("the session holds no spec pin a claim could run");
  }
  const connection = connectionOf(catalog, spec.connection.id);
  if (connection === undefined) {
    throw new Error(
      `connection ${spec.connection.id} of the session's spec is not in the catalog`,
    );
  }
  if (!connectionModels(connection).includes(spec.model)) {
    throw new Error(
      `connection ${spec.connection.id} no longer offers model ${spec.model}`,
    );
  }
  if (session.repositoryMode === "repository") {
    const repository =
      session.repositoryId !== null &&
      Object.hasOwn(catalog.repositories, session.repositoryId)
        ? catalog.repositories[session.repositoryId]
        : undefined;
    if (
      repository === undefined ||
      repository.url !== session.repoUrl ||
      repository.branch !== session.branch
    ) {
      throw new Error(
        `repository ${session.repositoryId ?? "(none)"} at the session's URL and branch is not in the catalog`,
      );
    }
  }
  return spec;
}

/**
 * The claim fields the digest reads. A session without a repository is told
 * apart by its workspace; a claim without one is taken for a session with a
 * repository, so those keep the shape their digests were made from.
 */
export type SessionClaim = {
  principal: { owner_scope: string };
  runtime_config: RuntimeConfig;
  workspace?: { repository: null };
};

// The instructions ride on every claim of the session, as the worker
// protocol has them on runtime_config and each restore config, and only
// when there are some: a claim without them keeps the digest it had before
// the field.
function claimOf(session: ClaimOwner, config: RuntimeConfig): SessionClaim {
  const hasRepository = session.repositoryMode === "repository";
  return {
    principal: { owner_scope: session.ownerId },
    runtime_config: {
      ...config,
      provider: {
        ...config.provider,
        auth: { kind: "egress_token", token: STAND_IN_TOKEN },
      },
      ...(session.platformPrompt === null
        ? {}
        : { platform_prompt: session.platformPrompt as PlatformPrompt }),
    },
    ...(hasRepository ? {} : { workspace: { repository: null } }),
  };
}

/**
 * The image claim key for a config the session ran before its model moved,
 * by its place in `sessions.legacy_runtime_configs` (newest first).
 */
export function legacyConfigKey(sessionId: string, index: number) {
  return `${sessionId}#legacy-${index}`;
}

/**
 * The digests the target image computes for the given claim keys (current
 * and frozen-legacy each), the ones a worker of it would send as
 * alternate_profile_sha256s; the caller drops the current runtime's. A
 * profile it could not hash is left out, as the gateway leaves out one the
 * catalog no longer holds.
 */
export function alternateDigests(
  image: ImageRuntime,
  keys: readonly string[],
): string[] {
  return keys.flatMap((key) => {
    const profile = Object.hasOwn(image.profiles, key)
      ? image.profiles[key]
      : undefined;
    if (profile === undefined || !("profileSha256" in profile)) return [];
    return [
      profile.profileSha256,
      ...(profile.legacyProfileSha256 === undefined
        ? []
        : [profile.legacyProfileSha256]),
      ...(profile.earlierSchemeProfileSha256s ?? []),
    ];
  });
}

/** Which digests a restore on the target image offers, as one comparable string. */
export function candidatesDigest(
  runtime: RuntimeFingerprint,
  alternates: readonly string[],
): string {
  const offered = [...new Set([runtime.profileSha256, ...alternates])].sort();
  return createHash("sha256").update(offered.join("\n")).digest("hex");
}

/**
 * Whether the digest a checkpoint was sealed with is one the target image
 * offers, the engine build being the same. For a checkpoint no restore plan
 * is asked for (one a pointer does not name): the same match the worker
 * makes in `runtimeFor`, short of the gateway's verdict.
 */
export function sealedMatchesCandidates(
  sealed: RuntimeFingerprint,
  runtime: RuntimeFingerprint,
  alternates: readonly string[],
): { ok: true } | { ok: false; kind: "build" | "digest"; detail: string } {
  const build = (["engine", "sdkVersion", "cliVersion"] as const).filter(
    (field) => sealed[field] !== runtime[field],
  );
  if (build.length > 0) {
    return {
      ok: false,
      kind: "build",
      detail: `sealed on another engine build (${build.join(", ")} differ)`,
    };
  }
  if (
    sealed.profileSha256 !== runtime.profileSha256 &&
    !alternates.includes(sealed.profileSha256)
  ) {
    return {
      ok: false,
      kind: "digest",
      detail: `sealed under profile digest ${sealed.profileSha256}, which the target image does not compute for any config of the session`,
    };
  }
  return { ok: true };
}

export function describeMismatches(
  mismatches: readonly CompatibilityMismatch[],
): string {
  return mismatches
    .map(({ expected, field, found }) => `${field} ${found} → ${expected}`)
    .join(", ");
}

export { sha256Hex };

/**
 * Why the bytes read for a checkpoint are not the manifest its row records,
 * or null. A restore check is kept against the row's hash, so it must have
 * been made on bytes with that hash.
 */
export function manifestBindingProblem(
  bytes: Uint8Array,
  recordedSha256: string,
): string | null {
  const actual = sha256Hex(bytes);
  return actual === recordedSha256
    ? null
    : `manifest bytes hash to ${actual}, the row records ${recordedSha256}`;
}

/**
 * The output files deleted because their days were over, by object key. A
 * manifest still names them, and a backup, a restore and a check go without.
 * Run where the table is: an upgrade captures the release before's database.
 */
export const DELETED_OUTPUTS_SQL =
  "SELECT DISTINCT object_key FROM checkpoint_output_expiries WHERE deleted_at IS NOT NULL ORDER BY 1";

type Deleted = ReadonlySet<string> | undefined;

/** The outputs of a manifest that are stored still. */
export const keptOutputs = (manifest: CheckpointManifest, deleted: Deleted) =>
  storedOutputs(manifest.outputs).filter(({ key }) => !deleted?.has(key));

/**
 * Every object a manifest pins besides itself, in restore-plan order, without
 * the outputs `deleted` for their age.
 */
export function refsOf(
  manifest: CheckpointManifest,
  deleted?: Deleted,
): ObjectRef[] {
  return [
    ...manifest.transcripts.root.parts,
    ...Object.keys(manifest.transcripts.subagents)
      .sort()
      .flatMap(
        (subpath) => manifest.transcripts.subagents[subpath]?.parts ?? [],
      ),
    // Bases live in the directories of the checkpoints that wrote them, and
    // this one restores only if every one of them does.
    ...(manifest.workspace.baseBundles ?? []),
    manifest.workspace.bundle,
    ...manifest.workspace.untracked,
    ...keptOutputs(manifest, deleted),
  ];
}

type PlannedObjects = {
  readonly artifacts: readonly { readonly objects: readonly ObjectRef[] }[];
  readonly manifestRef: string;
  readonly manifestVersion?: string | undefined;
};

type PinnedObject = Omit<ObjectRef, "version"> & {
  /** An output: nothing restores from it, so the store may lack it. */
  readonly output?: true;
  readonly version?: string | undefined;
};

/**
 * What verify-restore reads back for one ready restore plan: the manifest, the
 * plan's artifacts, and the stored outputs. A restore plan carries no outputs
 * (they are not restored into the workspace), but the manifest pins them and
 * the sessions API serves them by that version, but for those `deleted`.
 */
export function pinnedObjectsOf(
  plan: PlannedObjects,
  manifest: CheckpointManifest,
  manifestBytes: Uint8Array,
  deleted?: Deleted,
): PinnedObject[] {
  return [
    {
      bytes: manifestBytes.byteLength,
      key: plan.manifestRef,
      sha256: sha256Hex(manifestBytes),
      version: plan.manifestVersion,
    },
    ...plan.artifacts.flatMap((artifact) => artifact.objects),
    ...keptOutputs(manifest, deleted).map((output) => ({
      ...output,
      output: true as const,
    })),
  ];
}

/**
 * One line per object that is unversioned, unreadable, altered or not held.
 * None for an output that is not there: verify-rows.ts says which those are.
 */
export async function planProblems(
  objects: CheckpointObjectStore,
  pinned: readonly PinnedObject[],
  read: ReadObjects = ReadObjects.none(),
): Promise<string[]> {
  const problems: string[] = [];
  for (const object of pinned) {
    const { key, version } = object;
    if (version === undefined) {
      problems.push(`${object.key} has no version in the plan`);
      continue;
    }
    if (read.has({ ...object, version })) continue;
    const found = await digestVersion(objects, key, version);
    if (found === undefined && object.output) continue;
    if (found?.bytes !== object.bytes || found.sha256 !== object.sha256) {
      problems.push(
        `${object.key} version ${object.version} does not read back`,
      );
      continue;
    }
    const head = await objects.head(object.key, object.version);
    if (head?.held !== true) {
      problems.push(`${object.key} version ${object.version} is not held`);
      continue;
    }
    read.add({ ...object, version });
  }
  return problems;
}

/**
 * Where a key lives under the backup's objects/ directory. Only keys that
 * map to exactly one plain path inside it are accepted: `normalize` leaves
 * a leading `..` in place, so those are refused by segment. Checkpoint keys
 * are `sessions/<id>/...` and never need more.
 */
export function backupPath(objectsDir: string, key: string): string {
  if (
    key === "" ||
    key.startsWith("/") ||
    normalize(key) !== key ||
    key.split("/").includes("..")
  ) {
    throw new CheckpointPinError([
      `object key ${JSON.stringify(key)} has no single path in a backup`,
    ]);
  }
  return join(objectsDir, key);
}

function decode(
  codecs: Codecs,
  row: CheckpointRow,
  bytes: Uint8Array,
): CheckpointManifest {
  let engine: unknown;
  try {
    engine = (
      JSON.parse(new TextDecoder().decode(bytes)) as { engine?: unknown }
    ).engine;
  } catch {
    engine = undefined;
  }
  const codec =
    typeof engine === "string" && Object.hasOwn(codecs, engine)
      ? codecs[engine]
      : undefined;
  if (codec === undefined) {
    throw new Error(`no codec for engine ${JSON.stringify(engine)}`);
  }
  const manifest = codec.decode(bytes);
  if (
    manifest.sessionId !== row.sessionId ||
    manifest.revision !== row.revision
  ) {
    throw new Error(
      `manifest is sealed for ${manifest.sessionId}@${manifest.revision}`,
    );
  }
  return manifest;
}

const label = (row: CheckpointRow) => `${row.sessionId}@${row.revision}`;

/**
 * One key must mean one byte string across every row: the backup keeps a
 * single file per key and the restored bucket a single current version.
 */
class Inventory {
  readonly #byKey = new Map<string, { bytes: number; sha256: string }>();

  constructor(private readonly problems: string[]) {}

  /** False when the key was already claimed with other bytes. */
  claim(owner: string, key: string, sha256: string, bytes: number): boolean {
    const seen = this.#byKey.get(key);
    if (seen === undefined) {
      this.#byKey.set(key, { bytes, sha256 });
      return true;
    }
    if (seen.sha256 === sha256 && seen.bytes === bytes) return true;
    this.problems.push(
      `${owner}: ${key} is pinned as ${sha256} here and as ${seen.sha256} by another checkpoint`,
    );
    return false;
  }
}

/**
 * A manifest key excluded from the restore sync must not also be an object
 * some checkpoint pins: validation lets a manifest name any key in its
 * session, including another checkpoint's manifest.
 */
function checkManifestKeysArePrivate(
  manifests: ReadonlyMap<string, string>,
  refs: Iterable<readonly [owner: string, key: string]>,
  problems: string[],
) {
  for (const [owner, key] of refs) {
    const manifestOf = manifests.get(key);
    if (manifestOf !== undefined) {
      problems.push(
        `${owner}: pins ${key}, which is the manifest of ${manifestOf}; a backup cannot re-pin a manifest another checkpoint depends on`,
      );
    }
  }
}

export async function readIfPresent(
  path: string,
): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeAtomically(path: string, bytes: Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  const staged = `${path}.pinned-${process.pid}`;
  await writeFile(staged, bytes, { mode: 0o600 });
  await rename(staged, path);
}

/**
 * Backup side: makes `objectsDir` (already filled by a current-version sync)
 * carry, for every key a checkpoint row pins, exactly the pinned bytes.
 * Returns the keys whose file was replaced or added, and the outputs the
 * store lacks, which no session needs to restore; the caller warns of both.
 *
 * Reads each manifest at the row's `manifest_version` and each ref at its
 * `version` (by key where either is absent: a row committed `unversioned`).
 * Throws `CheckpointPinError` listing every row that cannot be backed up
 * whole — missing version, bytes that do not hash, one key pinned with two
 * contents, or a manifest key another checkpoint pins — since a backup that
 * silently lost a checkpoint only fails at restore.
 */
export async function captureCheckpointObjects(input: {
  codecs: Codecs;
  deletedOutputs?: ReadonlySet<string>;
  objects: CheckpointObjectStore;
  objectsDir: string;
  rows: readonly CheckpointRow[];
}): Promise<{ lostOutputs: string[]; replaced: string[] }> {
  const { codecs, deletedOutputs, objects, objectsDir, rows } = input;
  const problems: string[] = [];
  const lostOutputs = new Set<string>();
  const inventory = new Inventory(problems);
  const manifests = new Map<string, string>();
  const pinnedRefs: Array<readonly [string, string]> = [];
  const replaced: string[] = [];
  const fetched = new Set<string>();

  async function keep(key: string, bytes: Uint8Array) {
    const path = backupPath(objectsDir, key);
    const onDisk = await readIfPresent(path);
    if (onDisk !== undefined && sha256Hex(onDisk) === sha256Hex(bytes)) return;
    await writeAtomically(path, bytes);
    replaced.push(key);
  }

  for (const row of rows) {
    const owner = label(row);
    try {
      const bytes = await objects.get(
        row.manifestRef,
        row.manifestVersion ?? undefined,
      );
      if (bytes === undefined) {
        problems.push(
          `${owner}: manifest ${row.manifestRef}${versionSuffix(row.manifestVersion)} is missing`,
        );
        continue;
      }
      if (sha256Hex(bytes) !== row.manifestSha256) {
        problems.push(
          `${owner}: manifest ${row.manifestRef} hashes to ${sha256Hex(bytes)}, the row says ${row.manifestSha256}`,
        );
        continue;
      }
      const manifest = decode(codecs, row, bytes);
      manifests.set(row.manifestRef, owner);
      if (
        !inventory.claim(
          owner,
          row.manifestRef,
          row.manifestSha256,
          bytes.byteLength,
        )
      ) {
        continue;
      }
      await keep(row.manifestRef, bytes);
      const outputs = new Set<ObjectRef>(keptOutputs(manifest, deletedOutputs));
      for (const ref of refsOf(manifest, deletedOutputs)) {
        pinnedRefs.push([owner, ref.key]);
        if (!inventory.claim(owner, ref.key, ref.sha256, ref.bytes)) continue;
        const token = `${ref.key}\u0000${ref.version ?? ""}`;
        if (fetched.has(token)) continue;
        fetched.add(token);
        const content = await objects.get(ref.key, ref.version);
        if (content === undefined && outputs.has(ref)) {
          lostOutputs.add(ref.key);
          // A workspace that names the same object is asked about it still.
          fetched.delete(token);
          continue;
        }
        if (content === undefined) {
          problems.push(
            `${owner}: ${ref.key}${versionSuffix(ref.version)} is missing`,
          );
          continue;
        }
        const found = sha256Hex(content);
        if (found !== ref.sha256 || content.byteLength !== ref.bytes) {
          problems.push(
            `${owner}: ${ref.key}${versionSuffix(ref.version)} is ${content.byteLength} bytes hashing to ${found}; the manifest says ${ref.bytes} bytes, ${ref.sha256}`,
          );
          continue;
        }
        await keep(ref.key, content);
      }
    } catch (error) {
      recordCheckpointPinProblem(problems, owner, error);
    }
  }
  checkManifestKeysArePrivate(manifests, pinnedRefs, problems);
  if (problems.length > 0) throw new CheckpointPinError(problems);
  return {
    lostOutputs: [...lostOutputs].sort(),
    replaced: [...new Set(replaced)].sort(),
  };
}

function versionSuffix(version: string | null | undefined) {
  return version == null ? "" : ` (version ${version})`;
}

/** One row's manifest, re-pinned to the restored bucket, not yet written. */
export type RepinnedCheckpoint = {
  /** Keys of its outputs neither the backup nor the bucket has. */
  readonly lostOutputs: ReadonlySet<string>;
  readonly manifest: CheckpointManifest;
  readonly manifestBytes: Uint8Array;
  readonly manifestSha256: string;
  readonly row: CheckpointRow;
  /**
   * Set when a run that stopped short already wrote these very bytes at the
   * key: the version it got, which applyRepin holds instead of writing again.
   */
  readonly writtenVersion?: string;
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Restore side, read-only: for every row, the backup's manifest (it must
 * hash to the row) with each ref's `version` replaced by the version the
 * restored bucket holds those exact bytes under. Nothing is written, so a
 * refusal leaves the bucket as the sync left it.
 *
 * The manifest keys themselves must be absent from the bucket — the restore
 * leaves them out of the sync so each can be created once, re-pinned, at the
 * key `manifestRefFor` gives it — or hold exactly the manifest this plan
 * makes, written by a run of the same re-pin that stopped short.
 *
 * `recorded` is the directory `recordRepinned` keeps an earlier run's
 * manifests in: a row that run committed names one of those rather than the
 * backup's, and is planned again from it.
 *
 * Rows of an `unrestorable` session are left out; every other row still
 * refuses the whole plan when one of its objects is missing. An output of
 * `deletedOutputs` is no such object: it stays named as it was, at a version
 * nothing reads. So does one the backup never had, which was gone before it;
 * one it has and the bucket lacks was lost on the way, and refuses the plan.
 */
export async function planRepin(input: {
  codecs: Codecs;
  deletedOutputs?: ReadonlySet<string>;
  objects: CheckpointObjectStore;
  objectsDir: string;
  recorded?: string;
  rows: readonly CheckpointRow[];
  unrestorable?: ReadonlySet<string>;
}): Promise<RepinnedCheckpoint[]> {
  const { codecs, objects, objectsDir, recorded } = input;
  const rows = restorable(input.rows, input.unrestorable);
  const problems: string[] = [];
  const inventory = new Inventory(problems);
  const manifests = new Map<string, string>();
  const pinnedRefs: Array<readonly [string, string]> = [];
  // A key read once is the same current version for every row that pins it.
  const versions = new Map<string, string | undefined>();
  const planned: RepinnedCheckpoint[] = [];

  async function restoredVersion(
    owner: string,
    ref: ObjectRef,
  ): Promise<string | undefined> {
    if (versions.has(ref.key)) return versions.get(ref.key);
    let version: string | undefined;
    const head = await objects.head(ref.key);
    if (head === undefined) {
      problems.push(`${owner}: ${ref.key} is not in the bucket`);
    } else if (head.version === undefined) {
      problems.push(
        `${owner}: ${ref.key} has no version in the bucket; it needs versioning and Object Lock`,
      );
    } else {
      const bytes = await objects.get(ref.key, head.version);
      const found = bytes === undefined ? undefined : sha256Hex(bytes);
      if (
        bytes === undefined ||
        found !== ref.sha256 ||
        bytes.byteLength !== ref.bytes
      ) {
        problems.push(
          `${owner}: ${ref.key} (version ${head.version}) does not match the manifest (${ref.bytes} bytes, ${ref.sha256})`,
        );
      } else {
        version = head.version;
      }
    }
    versions.set(ref.key, version);
    return version;
  }

  async function sourceManifest(
    row: CheckpointRow,
  ): Promise<Uint8Array | undefined> {
    const backed = await readIfPresent(backupPath(objectsDir, row.manifestRef));
    if (
      recorded === undefined ||
      !SHA256_HEX.test(row.manifestSha256) ||
      (backed !== undefined && sha256Hex(backed) === row.manifestSha256)
    ) {
      return backed;
    }
    const kept = await readIfPresent(join(recorded, row.manifestSha256));
    return kept !== undefined && sha256Hex(kept) === row.manifestSha256
      ? kept
      : backed;
  }

  for (const row of rows) {
    const owner = label(row);
    try {
      const bytes = await sourceManifest(row);
      if (bytes === undefined) {
        problems.push(`${owner}: backup has no manifest ${row.manifestRef}`);
        continue;
      }
      if (sha256Hex(bytes) !== row.manifestSha256) {
        problems.push(
          `${owner}: backup manifest ${row.manifestRef} hashes to ${sha256Hex(bytes)}, the row says ${row.manifestSha256}`,
        );
        continue;
      }
      const manifest = decode(codecs, row, bytes);
      manifests.set(row.manifestRef, owner);
      const existing = await objects.head(row.manifestRef);
      let complete = true;
      const pin = async <T extends ObjectRef>(ref: T): Promise<T> => {
        pinnedRefs.push([owner, ref.key]);
        if (!inventory.claim(owner, ref.key, ref.sha256, ref.bytes)) {
          complete = false;
          return ref;
        }
        const version = await restoredVersion(owner, ref);
        if (version === undefined) {
          complete = false;
          return ref;
        }
        return { ...ref, version };
      };
      const lostOutputs = new Set<string>();
      const pinOutput = async (
        output: CheckpointOutput,
      ): Promise<CheckpointOutput> => {
        if ("omitted" in output || input.deletedOutputs?.has(output.key)) {
          return output;
        }
        const { key } = output;
        if (
          (await objects.head(key)) === undefined &&
          !(await Bun.file(backupPath(objectsDir, key)).exists())
        ) {
          lostOutputs.add(key);
          return output;
        }
        return pin(output);
      };
      const pinRevision = async (
        revision: TranscriptRevision,
      ): Promise<TranscriptRevision> => ({
        ...revision,
        parts: await sequential(revision.parts, pin),
      });
      const subagents: Record<string, TranscriptRevision> = {};
      for (const subpath of Object.keys(
        manifest.transcripts.subagents,
      ).sort()) {
        const revision = manifest.transcripts.subagents[subpath];
        if (revision !== undefined)
          subagents[subpath] = await pinRevision(revision);
      }
      const repinned: CheckpointManifest = {
        ...manifest,
        ...(manifest.outputs === undefined
          ? {}
          : {
              outputs: await sequential(manifest.outputs, pinOutput),
            }),
        transcripts: {
          root: await pinRevision(manifest.transcripts.root),
          subagents,
        },
        workspace: {
          ...manifest.workspace,
          ...(manifest.workspace.baseBundles === undefined
            ? {}
            : {
                baseBundles: await sequential(
                  manifest.workspace.baseBundles,
                  pin,
                ),
              }),
          bundle: await pin(manifest.workspace.bundle),
          untracked: await sequential(manifest.workspace.untracked, pin),
        },
      };
      if (!complete) continue;
      const codec = codecs[manifest.engine];
      if (codec === undefined)
        throw new Error(`no codec for ${manifest.engine}`);
      const sealed = codec.encode(repinned);
      // The codec must read its own output back as the same checkpoint, or
      // the restored API would refuse what this wrote.
      decode(codecs, row, sealed.bytes);
      if (existing !== undefined) {
        const written =
          existing.version === undefined
            ? undefined
            : await objects.get(row.manifestRef, existing.version);
        if (written === undefined || sha256Hex(written) !== sealed.sha256) {
          problems.push(
            `${owner}: ${row.manifestRef} already exists in the bucket; the re-pinned manifest must be its first write`,
          );
          continue;
        }
      }
      planned.push({
        lostOutputs,
        manifest: repinned,
        manifestBytes: sealed.bytes,
        manifestSha256: sealed.sha256,
        row,
        ...(existing?.version === undefined
          ? {}
          : { writtenVersion: existing.version }),
      });
    } catch (error) {
      recordCheckpointPinProblem(problems, owner, error);
    }
  }
  checkManifestKeysArePrivate(manifests, pinnedRefs, problems);
  if (problems.length > 0) throw new CheckpointPinError(problems);
  return planned;
}

function restorable<T extends { sessionId: string | null }>(
  rows: readonly T[],
  unrestorable: ReadonlySet<string | null> | undefined,
): readonly T[] {
  return unrestorable === undefined
    ? rows
    : rows.filter((row) => !unrestorable.has(row.sessionId));
}

/**
 * Restore side, writing: the manifests of `unrestorable` sessions' rows that
 * the backup holds, created as they are. The restore leaves every manifest
 * out of its upload for the re-pin to write, and the re-pin writes none of
 * these, so without this the restored bucket would count fewer objects than
 * the backup. A key already there is left. Returns how many it wrote.
 */
export async function carryUnrestorableManifests(input: {
  objects: CheckpointObjectStore;
  objectsDir: string;
  rows: readonly CheckpointRow[];
  unrestorable: ReadonlySet<string>;
}): Promise<number> {
  let written = 0;
  const keys = new Set(
    input.rows
      .filter((row) => input.unrestorable.has(row.sessionId))
      .map((row) => row.manifestRef),
  );
  for (const key of [...keys].sort()) {
    const bytes = await readIfPresent(backupPath(input.objectsDir, key));
    if (bytes === undefined || (await input.objects.head(key)) !== undefined) {
      continue;
    }
    const put = await input.objects.putImmutable(key, bytes);
    if (put.outcome !== "created") {
      throw new Error(`writing ${key} answered ${put.outcome}`);
    }
    written += 1;
  }
  return written;
}

async function sequential<T, R>(
  items: readonly T[],
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) out.push(await map(item));
  return out;
}

/** What the caller writes to the row once every checkpoint is applied. */
export type RepinnedRow = {
  readonly manifestSha256: string;
  readonly manifestVersion: string;
  readonly previousSha256: string;
  readonly revision: number;
  readonly sessionId: string;
};

/**
 * Restore side, writing: creates each re-pinned manifest at its key, reads it
 * back by the version the store answered, and holds every version the
 * checkpoint names. Only after all of that may the row say
 * `versions_held` — the same claim a locked finalize makes, backed by the
 * same work. Throws on the first failure; the caller must then abandon the
 * target, since neither uploads nor holds can be undone.
 */
export async function applyRepin(input: {
  deletedOutputs?: ReadonlySet<string>;
  objects: CheckpointObjectStore;
  planned: readonly RepinnedCheckpoint[];
}): Promise<RepinnedRow[]> {
  const { deletedOutputs, objects, planned } = input;
  const hold = objects.hold?.bind(objects);
  if (hold === undefined) {
    throw new Error("the restored object store cannot hold versions");
  }
  const held = new Set<string>();
  const holdOnce = async (key: string, version: string) => {
    const token = `${key}\u0000${version}`;
    if (held.has(token)) return;
    await hold(key, version);
    held.add(token);
  };
  const rows: RepinnedRow[] = [];
  for (const checkpoint of planned) {
    const { row } = checkpoint;
    let version = checkpoint.writtenVersion;
    if (version === undefined) {
      const put = await objects.putImmutable(
        row.manifestRef,
        checkpoint.manifestBytes,
      );
      if (put.outcome !== "created" || put.version === undefined) {
        throw new Error(
          `${label(row)}: writing ${row.manifestRef} answered ${put.outcome}${put.outcome === "conflict" ? "" : put.version === undefined ? " without a version" : ""}`,
        );
      }
      version = put.version;
    }
    const readBack = await objects.get(row.manifestRef, version);
    if (
      readBack === undefined ||
      sha256Hex(readBack) !== checkpoint.manifestSha256
    ) {
      throw new Error(
        `${label(row)}: ${row.manifestRef} (version ${version}) does not read back as written`,
      );
    }
    const outputs = new Set<ObjectRef>(
      storedOutputs(checkpoint.manifest.outputs),
    );
    for (const ref of refsOf(checkpoint.manifest, deletedOutputs)) {
      if (outputs.has(ref) && checkpoint.lostOutputs.has(ref.key)) continue;
      if (ref.version === undefined) {
        throw new Error(`${label(row)}: ${ref.key} was left without a version`);
      }
      await holdOnce(ref.key, ref.version);
    }
    await holdOnce(row.manifestRef, version);
    rows.push({
      manifestSha256: checkpoint.manifestSha256,
      manifestVersion: version,
      previousSha256: row.manifestSha256,
      revision: row.revision,
      sessionId: row.sessionId,
    });
  }
  return rows;
}

/**
 * Keeps each planned manifest in `dir` under its sha256 before any row names
 * it, for `planRepin`'s `recorded`: a run stopped once the rows were
 * committed finds there the manifests they name.
 */
export async function recordRepinned(
  dir: string,
  planned: readonly RepinnedCheckpoint[],
): Promise<void> {
  for (const { manifestBytes, manifestSha256 } of planned) {
    await writeAtomically(join(dir, manifestSha256), manifestBytes);
  }
}

/**
 * One row of `table`: once what it names left the database the object at
 * that version is its only copy, so a backup and a restore pin it the way
 * they pin a checkpoint's objects.
 */
export type ArchiveRow = {
  readonly table: "session_event_archives" | "model_call_archives";
  /** Null of model calls, which are of a workspace's day. */
  readonly sessionId: string | null;
  readonly objectKey: string;
  readonly versionId: string;
  readonly sha256: string;
  readonly bytes: number;
  /** The UTC day of its calls, or of its last event. */
  readonly day: string;
  /** How many calls or events it holds. */
  readonly count: number;
};

/** Without the files given up as lost: there is nothing of them to pin. */
export const SESSION_ARCHIVE_ROWS_SQL = `SELECT 'session_event_archives' AS "table",
       session_id AS "sessionId", object_key AS "objectKey",
       version_id AS "versionId", sha256, bytes::float8 AS bytes,
       to_char(last_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, event_count AS count
     FROM session_event_archives WHERE version_id <> '${LOST_VERSION}' ORDER BY session_id, from_id`;

/** Run where the table is: an upgrade captures the release before's database. */
export const MODEL_CALL_ARCHIVE_ROWS_SQL = `SELECT 'model_call_archives' AS "table",
       NULL AS "sessionId", object_key AS "objectKey",
       version_id AS "versionId", sha256, bytes::float8 AS bytes,
       day::text AS day, call_count AS count
     FROM model_call_archives WHERE version_id <> '${LOST_VERSION}' ORDER BY workspace_id, day, part`;

/** Parameters: the new version, then the row's key and version. */
export const repinArchiveSql = ({ table }: ArchiveRow) =>
  `UPDATE ${table} SET version_id = $1 WHERE object_key = $2 AND version_id = $3`;

const archiveLabel = (row: ArchiveRow) => `archive of ${row.table}`;

/**
 * Backup side: makes `objectsDir` carry each archived chunk as recorded,
 * read at its version. Throws `CheckpointPinError` for a chunk that is
 * missing or does not hash to its row.
 */
export async function captureArchiveObjects(input: {
  objects: CheckpointObjectStore;
  objectsDir: string;
  rows: readonly ArchiveRow[];
}): Promise<{ replaced: string[] }> {
  const problems: string[] = [];
  const replaced: string[] = [];
  for (const row of input.rows) {
    const bytes = await input.objects.get(row.objectKey, row.versionId);
    if (
      bytes === undefined ||
      bytes.byteLength !== row.bytes ||
      sha256Hex(bytes) !== row.sha256
    ) {
      problems.push(
        `${archiveLabel(row)}: ${row.objectKey} (version ${row.versionId}) is ${bytes === undefined ? "missing" : `${bytes.byteLength} bytes hashing to ${sha256Hex(bytes)}`}; the row says ${row.bytes} bytes, ${row.sha256}`,
      );
      continue;
    }
    const path = backupPath(input.objectsDir, row.objectKey);
    const onDisk = await readIfPresent(path);
    if (onDisk !== undefined && sha256Hex(onDisk) === row.sha256) continue;
    await writeAtomically(path, bytes);
    replaced.push(row.objectKey);
  }
  if (problems.length > 0) throw new CheckpointPinError(problems);
  return { replaced: replaced.sort() };
}

/** An archived chunk's version in the restored bucket. */
export type RepinnedArchive = { readonly row: ArchiveRow; version: string };

/**
 * Restore side, read-only: the version the restored bucket holds each
 * archived chunk's exact bytes under. Rows of an `unrestorable` session are
 * left out, as in `planRepin`.
 */
export async function planArchiveRepin(input: {
  objects: CheckpointObjectStore;
  rows: readonly ArchiveRow[];
  unrestorable?: ReadonlySet<string>;
}): Promise<RepinnedArchive[]> {
  const problems: string[] = [];
  const planned: RepinnedArchive[] = [];
  for (const row of restorable(input.rows, input.unrestorable)) {
    const head = await input.objects.head(row.objectKey);
    if (head?.version === undefined) {
      problems.push(
        `${archiveLabel(row)}: ${row.objectKey} ${head === undefined ? "is not in the bucket" : "has no version in the bucket"}`,
      );
      continue;
    }
    const bytes = await input.objects.get(row.objectKey, head.version);
    if (
      bytes === undefined ||
      bytes.byteLength !== row.bytes ||
      sha256Hex(bytes) !== row.sha256
    ) {
      problems.push(
        `${archiveLabel(row)}: ${row.objectKey} (version ${head.version}) does not match the row (${row.bytes} bytes, ${row.sha256})`,
      );
      continue;
    }
    planned.push({ row, version: head.version });
  }
  if (problems.length > 0) throw new CheckpointPinError(problems);
  return planned;
}

/** Restore side, writing: holds every planned chunk version. */
export async function applyArchiveRepin(input: {
  objects: CheckpointObjectStore;
  planned: readonly RepinnedArchive[];
}): Promise<void> {
  const hold = input.objects.hold?.bind(input.objects);
  if (hold === undefined) {
    throw new Error("the restored object store cannot hold versions");
  }
  for (const { row, version } of input.planned) {
    await hold(row.objectKey, version);
  }
}
