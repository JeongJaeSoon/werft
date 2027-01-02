/**
 * The checkpoint rows of scripts/verify-restore.sh, in one process: each
 * manifest and every object it pins read back at the version it names, hashed
 * and found held, and the bundles unpacked into an empty repository. Prints
 * `PASS` or `FAIL` lines in the order of the rows, and on stderr how many are
 * done.
 *
 *   bun run scripts/lib/verify-rows.ts <rows-file> [<read-file> [<deleted-outputs-file>]]
 *
 * <rows-file> is what the script's query printed, one row a line:
 * session|revision|manifest key|manifest sha256|manifest version|held (t or f)|pointer (1 or 0)
 *
 * <read-file> keeps what was read (scripts/lib/read-objects.ts). A row judged
 * before whose objects are all listed as they were then passes unread.
 *
 * <deleted-outputs-file> names, one object key a line, the output files that
 * were deleted once their days were over. No row is asked for them.
 *
 * Environment: S3_BUCKET and the AWS_* settings, as object-store-cli.ts.
 * Exit 0 when every row was judged, whatever the verdicts, 2 on usage.
 */

import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCheckpointCodec } from "@werft-ai/runtime-claude-codec";
import {
  type CheckpointManifest,
  type CheckpointObjectStore,
  messageOf,
  type ObjectRef,
} from "@werft-ai/runtime-core";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
} from "@werft-ai/storage";
import { keptOutputs } from "./checkpoint-pins.ts";
import { s3SettingsFromEnv } from "./object-store-cli.ts";
import {
  digestVersion,
  listVersions,
  ReadObjects,
  severalAtOnce,
} from "./read-objects.ts";

const BACKUP_LIB = join(import.meta.dir, "backup-lib.sh");

export type VerifyRow = {
  held: boolean;
  manifestRef: string;
  manifestSha256: string;
  manifestVersion: string;
  pointer: boolean;
  revision: number;
  sessionId: string;
};

export function parseRows(text: string): VerifyRow[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const fields = line.split("|");
      const [sessionId, revision, ref, sha256, version, held, pointer] = fields;
      if (fields.length !== 7 || !sessionId || !/^\d+$/.test(revision ?? "")) {
        throw new Error("a checkpoint row has not the seven fields asked for");
      }
      return {
        held: held === "t",
        manifestRef: ref as string,
        manifestSha256: sha256 as string,
        manifestVersion: version as string,
        pointer: pointer === "1",
        revision: Number(revision),
        sessionId,
      };
    });
}

type Unread = Omit<ObjectRef, "bytes"> & { bytes?: number };

/**
 * One pinned object: named by version, that version exists, hashes to what
 * the manifest says, is that many bytes when a size is stated, and is held.
 * Its bytes go to `out` when given. Answers what is wrong, or null.
 */
async function objectProblem(
  objects: CheckpointObjectStore,
  read: ReadObjects,
  ref: Unread,
  out?: string,
): Promise<string | null> {
  const { bytes, key, sha256, version } = ref;
  if (!version) {
    return `${key} is not pinned by version; the restore did not re-pin it`;
  }
  if (
    out === undefined &&
    bytes !== undefined &&
    read.has({ bytes, key, sha256, version })
  ) {
    return null;
  }
  let found: Awaited<ReturnType<typeof digestVersion>>;
  let held: boolean | undefined;
  try {
    const file = out === undefined ? undefined : await open(out, "w", 0o600);
    try {
      found = await digestVersion(objects, key, version, (chunk) =>
        Promise.resolve(file?.writeFile(chunk)),
      );
    } finally {
      await file?.close();
    }
    if (found === undefined)
      return `object missing ${key} (version ${version})`;
    held = (await objects.head(key, version))?.held;
  } catch (error) {
    return `could not read ${key} (version ${version}): ${messageOf(error)}`;
  }
  if (found.sha256 !== sha256) {
    return `sha256 ${found.sha256} != ${sha256} (${key})`;
  }
  if (bytes !== undefined && found.bytes !== bytes) {
    return `${found.bytes} bytes, manifest says ${bytes} (${key})`;
  }
  if (held !== true) {
    return `${key} (version ${version}) has legal hold 'OFF', not ON`;
  }
  read.add({ bytes: found.bytes, key, sha256, version });
  return null;
}

/** What `unbundle_checkpoint` of backup-lib.sh finds wrong, or null. */
async function bundleProblem(
  dir: string,
  manifest: string,
  bundles: readonly string[],
): Promise<string | null> {
  const child = Bun.spawn(
    [
      "bash",
      "-c",
      'source "$1"; git init --quiet --bare "$2" || { echo "git init failed"; exit 1; }; shift; unbundle_checkpoint "$@"',
      "verify-rows",
      BACKUP_LIB,
      join(dir, "verify.git"),
      manifest,
      ...bundles,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  );
  const [said, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (code === 0) return null;
  return said.trim() || `the bundle check exited ${code}`;
}

async function rowProblems(
  row: VerifyRow,
  tag: string,
  objects: CheckpointObjectStore,
  read: ReadObjects,
  dir: string,
  deletedOutputs: ReadonlySet<string> | undefined,
  /** Takes what is said of the outputs the store lacks. */
  lost: string[],
): Promise<string[]> {
  if (row.manifestRef === "") {
    return [
      `${tag}: sessions.checkpoint_revision names a revision with no checkpoints row`,
    ];
  }
  const problems: string[] = [];
  const manifestFile = join(dir, "manifest.json");
  const unread = await objectProblem(
    objects,
    read,
    {
      key: row.manifestRef,
      sha256: row.manifestSha256,
      version: row.manifestVersion,
    },
    manifestFile,
  );
  if (unread !== null) problems.push(`${tag} manifest: ${unread}`);
  // Only a re-pin that hashed and held every version may say so; a row that
  // does not makes the locked API re-hash on every restore.
  if (!row.held) {
    problems.push(
      `${tag}: versions_held is false; the restore did not re-pin this row`,
    );
  }
  if (problems.length > 0) return problems;

  let manifest: CheckpointManifest;
  try {
    manifest = claudeCheckpointCodec.decode(
      new Uint8Array(await readFile(manifestFile)),
    );
  } catch (error) {
    return [`${tag} manifest: codec rejected it: ${messageOf(error)}`];
  }
  // The product restore path refuses a manifest sealed for another session or
  // revision even when every byte checks out, so the verifier must too.
  if (
    manifest.sessionId !== row.sessionId ||
    manifest.revision !== row.revision
  ) {
    return [
      `${tag} manifest: sealed for ${manifest.sessionId}@${manifest.revision}, not this row`,
    ];
  }

  const { root, subagents } = manifest.transcripts;
  const parts = [
    ...[root, ...Object.values(subagents)].flatMap(({ parts }) => parts),
    ...manifest.workspace.untracked,
    ...keptOutputs(manifest, deletedOutputs),
  ];
  const outputs = new Set<ObjectRef>(keptOutputs(manifest, deletedOutputs));
  for (const ref of parts) {
    const problem = await objectProblem(objects, read, ref);
    if (problem === null) continue;
    // Nothing restores from an output, so the checkpoint is whole without it.
    if (
      outputs.has(ref) &&
      (await objects.head(ref.key, ref.version)) === undefined
    ) {
      lost.push(
        `${tag}: output ${ref.key} is not in the store; nobody can download it, and the session restores without it`,
      );
    } else problems.push(`${tag} part: ${problem}`);
  }
  // Oldest first, as a restore fetches them: an incremental bundle verifies
  // only on top of the ones before it.
  const chain = [
    ...(manifest.workspace.baseBundles ?? []),
    manifest.workspace.bundle,
  ];
  const files: string[] = [];
  let whole = true;
  for (const [index, ref] of chain.entries()) {
    const file = join(dir, `bundle-${index}`);
    files.push(file);
    const problem = await objectProblem(objects, read, ref, file);
    if (problem === null) continue;
    problems.push(`${tag} bundle: ${problem}`);
    whole = false;
  }
  if (whole) {
    const refused = await bundleProblem(dir, manifestFile, files);
    if (refused !== null) {
      problems.push(
        `${tag} bundle: ${refused} (${manifest.workspace.bundle.key})`,
      );
    }
  }
  if (problems.length === 0) {
    read.addPassed(rowId(row), [
      { key: row.manifestRef, version: row.manifestVersion },
      ...parts,
      ...chain,
    ]);
  }
  return problems;
}

const rowId = (row: VerifyRow) =>
  JSON.stringify([
    row.sessionId,
    row.revision,
    row.manifestRef,
    row.manifestSha256,
    row.manifestVersion,
  ]);

/**
 * One entry a row: its `PASS` line, or a `FAIL` line for each problem. Each
 * output the store lacks adds a `NOTE` line, which is no failure.
 */
export async function verifyRows(input: {
  deletedOutputs?: ReadonlySet<string>;
  objects: CheckpointObjectStore;
  read: ReadObjects;
  rows: readonly VerifyRow[];
}): Promise<{ lines: string[]; unchanged: number }> {
  const { deletedOutputs, objects, read, rows } = input;
  const work = await mkdtemp(join(tmpdir(), "verify-rows-"));
  let unchanged = 0;
  try {
    const judged = await severalAtOnce("checkpoints", rows, async (row) => {
      const tag = `${row.sessionId}@${row.revision}${row.pointer ? " pointer" : ""}`;
      let problems: string[];
      const lost: string[] = [];
      if (row.held && read.passed(rowId(row)) !== undefined) {
        unchanged += 1;
        problems = [];
      } else {
        const dir = await mkdtemp(join(work, "row-"));
        problems = await rowProblems(
          row,
          tag,
          objects,
          read,
          dir,
          deletedOutputs,
          lost,
        );
        await rm(dir, { force: true, recursive: true });
      }
      return [
        ...(problems.length === 0
          ? [`PASS ${tag} (${row.manifestSha256})`]
          : problems.map((problem) => `FAIL ${problem.replaceAll("\n", " ")}`)),
        ...lost.map((note) => `NOTE ${note}`),
      ];
    });
    return { lines: judged.flat(), unchanged };
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const [rowsFile, readFileName, deletedFile, ...extra] = argv;
  if (!rowsFile || extra.length > 0) {
    console.error(
      "usage: verify-rows.ts <rows-file> [<read-file> [<deleted-outputs-file>]]",
    );
    return 2;
  }
  const rows = parseRows(await readFile(rowsFile, "utf8"));
  const deletedOutputs = new Set(
    deletedFile === undefined
      ? []
      : (await readFile(deletedFile, "utf8")).split("\n").filter(Boolean),
  );
  const bucket = process.env.S3_BUCKET;
  if (!bucket) throw new Error("S3_BUCKET is required");
  const client = createStorageS3Client({ s3: s3SettingsFromEnv() });
  try {
    const read =
      readFileName === undefined
        ? ReadObjects.none()
        : await ReadObjects.open(readFileName, () =>
            listVersions(client, bucket),
          );
    const { lines, unchanged } = await verifyRows({
      deletedOutputs,
      objects: createCheckpointObjectStore({ bucket, client }),
      read,
      rows,
    });
    if (lines.length > 0) console.log(lines.join("\n"));
    if (unchanged > 0) {
      console.error(
        `verify: ${unchanged} of ${rows.length} checkpoints are as an earlier check read them`,
      );
    }
    if (readFileName !== undefined) await read.save(readFileName);
    return 0;
  } finally {
    client.destroy();
  }
}

if (import.meta.main) {
  let code: number;
  try {
    code = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`verify-rows: ${messageOf(error)}`);
    code = 1;
  }
  process.exit(code);
}
