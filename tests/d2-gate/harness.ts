import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type {
  CreateSessionResponse,
  GetSessionResponse,
  GetTurnResponse,
  PendingRequest,
  PostSessionMessageResponse,
} from "@werft-ai/contracts";
import { digestParts } from "@werft-ai/runtime-codec-kit";
import {
  checkpointBundleRefs,
  PEELED_REF_FORMAT,
  peeledCommits,
  readGitBundleHeader,
} from "@werft-ai/runtime-core";
import { Pool } from "pg";
import { firstOwnerCookie } from "../e2e/client.ts";

/**
 * What tests/d2-gate/gate.e2e.test.ts drives the stack with. Everything here
 * talks to the running product from outside — public HTTP, the database,
 * the bucket, the Docker CLI and the gate's own fault injector — so what
 * the gate observes is what an operator could.
 */

export const BUCKET = "claude-sessions";

export type GateEnv = {
  apiImage: string;
  apiKey: string;
  /** The first owner's session cookie, which answers requests: no key does. */
  approveCookie: string;
  apiUrl: string;
  chaosUrl: string;
  command: string;
  databaseUrl: string;
  installation: string;
  messagesUrl: string;
  network: string;
  /** The first owner's seed (E2E_OWNER_SECRET), who sets Slack up. */
  ownerSecret: string;
  out: string;
  project: string;
  /** The gate's agent, which every session runs (`D2_GATE_AGENT_ID`). */
  agentId: string;
  s3Url: string;
  /** Mock Slack (infra/compose.mock-slack.yml), its fake's own routes. */
  slackUrl: string;
  workerImage: string;
};

/**
 * The reasons `main.ts <role> --health` gives for an unhealthy loop
 * (apps/control-host/src/pass-loop/health.ts; health.test.ts keeps them in step).
 */
export const UNHEALTHY =
  /no pass has completed since|failed pass\(es\) since the last completed one|running past its deadline|no status file/;

/** Null unless run.sh started the stack; the gate never starts one itself. */
export function gateEnv(): GateEnv | null {
  const vars = process.env;
  if (vars.D2_GATE !== "1") return null;
  const need = (name: string): string => {
    const value = vars[name];
    if (!value)
      throw new Error(`${name} is not set; run scripts/d2-gate/run.sh`);
    return value;
  };
  return {
    apiImage: need("API_IMAGE"),
    apiKey: need("D2_GATE_API_KEY"),
    approveCookie: need("D2_GATE_APPROVE_COOKIE"),
    apiUrl: need("D2_GATE_API_URL"),
    chaosUrl: need("D2_GATE_CHAOS_URL"),
    command: need("D2_GATE_COMMAND"),
    databaseUrl: need("D2_GATE_DATABASE_URL"),
    installation: need("EXECUTION_INSTALLATION_ID"),
    messagesUrl: need("D2_GATE_MESSAGES_URL"),
    agentId: need("D2_GATE_AGENT_ID"),
    network: need("D2_GATE_NETWORK"),
    out: need("D2_GATE_OUT"),
    ownerSecret: need("D2_GATE_OWNER_SECRET"),
    project: need("D2_GATE_PROJECT"),
    s3Url: need("D2_GATE_S3_URL"),
    slackUrl: need("D2_GATE_SLACK_URL"),
    workerImage: need("WORKER_IMAGE"),
  };
}

// ---------------------------------------------------------------- report

export type CheckStatus = "pass" | "fail" | "skip";

export type Check = {
  actual: string;
  /** Which acceptance criterion of this is evidence for. */
  criterion: string;
  expected: string;
  id: string;
  input: string;
  status: CheckStatus;
  title: string;
};

export class GateReport {
  readonly checks: Check[] = [];
  readonly meta: Record<string, unknown> = {};

  /** Records the outcome and returns whether it passed. */
  check(
    entry: Omit<Check, "actual" | "status"> & {
      actual: unknown;
      pass: boolean;
    },
  ): boolean {
    const { pass, actual, ...rest } = entry;
    this.checks.push({
      ...rest,
      actual: typeof actual === "string" ? actual : JSON.stringify(actual),
      status: pass ? "pass" : "fail",
    });
    return pass;
  }

  skip(entry: Omit<Check, "status" | "actual"> & { reason: string }): void {
    const { reason, ...rest } = entry;
    this.checks.push({ ...rest, actual: reason, status: "skip" });
  }

  failed(): Check[] {
    return this.checks.filter((check) => check.status === "fail");
  }

  async write(directory: string): Promise<void> {
    await writeFile(
      join(directory, "report.json"),
      `${JSON.stringify({ meta: this.meta, checks: this.checks }, null, 2)}\n`,
    );
    const cell = (text: string) =>
      text.replaceAll("|", "\\|").replaceAll("\n", " ").slice(0, 400);
    const lines = [
      "# D2 gate report (94S-247)",
      "",
      "| key | value |",
      "|---|---|",
      ...Object.entries(this.meta).map(
        ([key, value]) =>
          `| ${key} | ${cell(typeof value === "string" ? value : JSON.stringify(value))} |`,
      ),
      "",
      `pass ${this.count("pass")} · fail ${this.count("fail")} · skip ${this.count("skip")}`,
      "",
      "| id | AC | check | input | expected | actual | result |",
      "|---|---|---|---|---|---|---|",
      ...this.checks.map(
        (check) =>
          `| ${check.id} | ${check.criterion} | ${cell(check.title)} | ${cell(check.input)} | ${cell(check.expected)} | ${cell(check.actual)} | ${check.status.toUpperCase()} |`,
      ),
      "",
    ];
    await writeFile(join(directory, "report.md"), lines.join("\n"));
  }

  private count(status: CheckStatus): number {
    return this.checks.filter((check) => check.status === status).length;
  }
}

// ---------------------------------------------------------------- waiting

export async function waitFor<T>(
  label: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  intervalMs = 1000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== null && value !== undefined && value !== false) {
        return value;
      }
    } catch (error) {
      last = error;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(
    `timed out after ${timeoutMs}ms waiting for ${label}${last ? `: ${String(last)}` : ""}`,
  );
}

// ---------------------------------------------------------------- public API

export type ApiResult = { body: unknown; status: number };

const OPEN_TURN = new Set(["queued", "running", "needs_input"]);

export class PublicApi {
  constructor(
    private readonly base: string,
    private readonly key: string,
    private readonly agentId: string,
    // Answers and admin calls go as a signed-in person: no key makes them.
    private readonly approveCookie?: string,
  ) {}

  async call(method: string, path: string, body?: unknown): Promise<ApiResult> {
    const signedIn =
      path.startsWith("/v1/workspace/") ||
      (method === "POST" && path.endsWith("/answers"));
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        ...(signedIn && this.approveCookie !== undefined
          ? { cookie: this.approveCookie, "x-requested-with": "werft-web" }
          : { authorization: `Bearer ${this.key}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(method === "GET" ? {} : { "idempotency-key": crypto.randomUUID() }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { body: parsed, status: response.status };
  }

  async createSession(message: string): Promise<CreateSessionResponse> {
    const created = await this.call("POST", "/v1/sessions", {
      agent_id: this.agentId,
      repository_id: "gate-app",
      message,
    });
    if (created.status !== 201 && created.status !== 202) {
      throw new Error(
        `create ${created.status} ${JSON.stringify(created.body)}`,
      );
    }
    return created.body as CreateSessionResponse;
  }

  postMessage(sessionId: string, message: string): Promise<ApiResult> {
    return this.call("POST", `/v1/sessions/${sessionId}/messages`, { message });
  }

  /** A message the scenario needs accepted; anything else ends it here. */
  async message(sessionId: string, message: string): Promise<string> {
    const posted = await this.postMessage(sessionId, message);
    if (posted.status !== 202) {
      throw new Error(
        `message ${posted.status} ${JSON.stringify(posted.body)}`,
      );
    }
    return (posted.body as PostSessionMessageResponse).turn_id;
  }

  async session(sessionId: string): Promise<GetSessionResponse> {
    return (await this.call("GET", `/v1/sessions/${sessionId}`))
      .body as GetSessionResponse;
  }

  async turn(sessionId: string, turnId: string): Promise<GetTurnResponse> {
    return (await this.call("GET", `/v1/sessions/${sessionId}/turns/${turnId}`))
      .body as GetTurnResponse;
  }

  /** Allows every permission the session asks for now, as a user would. */
  async allowPermissions(sessionId: string): Promise<void> {
    const pending = await this.call(
      "GET",
      `/v1/sessions/${sessionId}/pending-requests`,
    );
    const { items } = pending.body as { items?: PendingRequest[] };
    for (const request of items ?? []) {
      if (request.kind !== "permission") continue;
      await this.call("POST", `/v1/sessions/${sessionId}/answers`, {
        request_id: request.request_id,
        kind: "permission",
        action: "allow",
      });
    }
  }

  /**
   * Waits the turn out, allowing every permission it asks for the way a
   * user would: whatever asks must not be what decides the outcome.
   */
  async settle(
    sessionId: string,
    turnId: string,
    timeoutMs: number,
  ): Promise<GetTurnResponse> {
    return waitFor(
      `turn ${turnId} of ${sessionId} to end`,
      async () => {
        await this.allowPermissions(sessionId);
        const turn = await this.turn(sessionId, turnId);
        return turn?.status && !OPEN_TURN.has(turn.status) ? turn : null;
      },
      timeoutMs,
    );
  }
}

// ---------------------------------------------------------------- database

export function database(url: string): Pool {
  const pool = new Pool({ connectionString: url, max: 4 });
  // A scene that stops PostgreSQL ends the idle clients' backends; pg-pool
  // drops each and its next query connects anew, so the FATAL is no failure.
  pool.on("error", () => {});
  return pool;
}

// ---------------------------------------------------------------- objects

export class Bucket {
  private readonly client: S3Client;

  constructor(endpoint: string) {
    this.client = new S3Client({
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
      endpoint,
      forcePathStyle: true,
      region: "ap-northeast-1",
    });
  }

  async get(key: string, version?: string | null): Promise<Uint8Array> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: BUCKET,
        Key: key,
        ...(version ? { VersionId: version } : {}),
      }),
    );
    return await (
      response.Body as { transformToByteArray(): Promise<Uint8Array> }
    ).transformToByteArray();
  }

  /** Every version of every key under the prefix, oldest first per key. */
  async versions(
    prefix: string,
  ): Promise<Array<{ key: string; version: string }>> {
    const found: Array<{ key: string; version: string }> = [];
    let keyMarker: string | undefined;
    let versionMarker: string | undefined;
    for (;;) {
      const page = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: BUCKET,
          KeyMarker: keyMarker,
          Prefix: prefix,
          VersionIdMarker: versionMarker,
        }),
      );
      for (const entry of page.Versions ?? []) {
        found.push({ key: entry.Key ?? "", version: entry.VersionId ?? "" });
      }
      if (!page.IsTruncated) return found;
      keyMarker = page.NextKeyMarker;
      versionMarker = page.NextVersionIdMarker;
    }
  }
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Ref = { bytes: number; key: string; sha256: string; version?: string };

type Manifest = {
  revision: number;
  sessionId: string;
  transcripts: {
    root: { entryCount: number; parts: Ref[]; sha256: string };
    subagents: Record<
      string,
      { entryCount: number; parts: Ref[]; sha256: string }
    >;
  };
  workspace: {
    bundle: Ref;
    baseBundles?: Ref[];
    gitCommit: string;
    remoteBase?: { commits: string[]; needs: string[] };
    untracked: Array<Ref & { executable?: true; path: string }>;
  };
};

export type CheckpointRow = {
  manifest_ref: string;
  manifest_sha256: string;
  manifest_version: string | null;
  revision: number;
  turn_id: string;
};

export type VerifiedCheckpoint = {
  bundleHeads: string;
  manifest: Manifest;
  problems: string[];
  rootEntries: Array<Record<string, unknown>>;
  subagentEntries: Record<string, Array<Record<string, unknown>>>;
};

/**
 * Reads a committed checkpoint back the way a restore would — by the
 * versions it pins — and lists every digest that does not match. Also
 * opens the workspace bundles, and lists what they lack of what the manifest
 * says they hold.
 */
export async function verifyCheckpoint(
  bucket: Bucket,
  row: CheckpointRow,
): Promise<VerifiedCheckpoint> {
  const problems: string[] = [];
  const manifestBytes = await bucket.get(
    row.manifest_ref,
    row.manifest_version,
  );
  if (sha256(manifestBytes) !== row.manifest_sha256) {
    problems.push(
      `manifest sha256 ${sha256(manifestBytes)} != pointer ${row.manifest_sha256}`,
    );
  }
  const manifest = JSON.parse(
    new TextDecoder().decode(manifestBytes),
  ) as Manifest;
  if (manifest.revision !== row.revision) {
    problems.push(
      `manifest revision ${manifest.revision} != pointer ${row.revision}`,
    );
  }
  const fetchRef = async (label: string, ref: Ref): Promise<Uint8Array> => {
    const bytes = await bucket.get(ref.key, ref.version);
    if (sha256(bytes) !== ref.sha256)
      problems.push(`${label} ${ref.key} sha256 mismatch`);
    if (bytes.byteLength !== ref.bytes)
      problems.push(`${label} ${ref.key} size mismatch`);
    if (!ref.version) problems.push(`${label} ${ref.key} carries no version`);
    return bytes;
  };
  const jsonl = (chunks: Uint8Array[]) =>
    chunks
      .map((chunk) => new TextDecoder().decode(chunk))
      .join("")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const readTranscript = async (
    label: string,
    transcript: { entryCount: number; parts: Ref[]; sha256: string },
  ) => {
    if (digestParts(transcript.parts) !== transcript.sha256) {
      problems.push(`${label} part-list digest mismatch`);
    }
    const chunks: Uint8Array[] = [];
    for (const part of transcript.parts)
      chunks.push(await fetchRef(label, part));
    return jsonl(chunks);
  };
  const rootEntries = await readTranscript(
    "root transcript",
    manifest.transcripts.root,
  );
  const subagentEntries: Record<string, Array<Record<string, unknown>>> = {};
  for (const [subpath, transcript] of Object.entries(
    manifest.transcripts.subagents,
  )) {
    subagentEntries[subpath] = await readTranscript(
      `subagent ${subpath}`,
      transcript,
    );
  }
  for (const file of manifest.workspace.untracked) {
    await fetchRef(`untracked ${file.path}`, file);
  }
  const bundles: Uint8Array[] = [];
  for (const base of manifest.workspace.baseBundles ?? []) {
    bundles.push(await fetchRef("base bundle", base));
  }
  bundles.push(await fetchRef("bundle", manifest.workspace.bundle));
  const opened = await openBundles(bundles, manifest.workspace);
  problems.push(...opened.problems);
  return {
    bundleHeads: opened.heads,
    manifest,
    problems,
    rootEntries,
    subagentEntries,
  };
}

/**
 * Opens a manifest's bundles, base bundles oldest first and its own last, the
 * way `unbundle_checkpoint` (scripts/lib/backup-lib.sh) does with no remote,
 * and answers the last one's heads and what is wrong. The commits the chain
 * lacks must be exactly those `remoteBase.needs` lists, none when the manifest
 * names no remote base.
 */
export async function openBundles(
  bundles: Uint8Array[],
  workspace: Pick<Manifest["workspace"], "gitCommit" | "remoteBase">,
): Promise<{ heads: string; problems: string[] }> {
  const problems: string[] = [];
  const offered = new Set<string>();
  const lacking = new Set<string>();
  let names: string[] = [];
  let heads = "";
  for (const [index, bundle] of bundles.entries()) {
    const header = readGitBundleHeader(bundle);
    if (header === undefined) {
      problems.push(`bundle ${index + 1} of ${bundles.length}: no git bundle`);
      return { heads: "", problems };
    }
    for (const oid of header.prerequisites) {
      if (!offered.has(oid)) lacking.add(oid);
    }
    for (const { oid } of header.refs) offered.add(oid);
    names = header.refs.map(({ name }) => name);
    heads = header.refs.map(({ name, oid }) => `${oid} ${name}`).join("\n");
  }
  const lacked = [...lacking].sort().join(" ");
  const needs = [...(workspace.remoteBase?.needs ?? [])].sort().join(" ");
  if (lacked !== needs) {
    problems.push(
      `the bundles lack the commits [${lacked}], the manifest needs [${needs}]`,
    );
  }

  const directory = await mkdtemp(join(tmpdir(), "d2-gate-bundle-"));
  try {
    const repo = join(directory, "repo.git");
    await run(["git", "init", "--quiet", "--bare", repo]);
    const manifest = join(directory, "manifest.json");
    await writeFile(manifest, JSON.stringify({ workspace }));
    const files: string[] = [];
    for (const [index, bundle] of bundles.entries()) {
      const file = join(directory, `workspace-${index}.bundle`);
      await writeFile(file, bundle);
      files.push(file);
    }
    const opened = await run(
      [
        "bash",
        "-c",
        'source "$1"; shift; unbundle_checkpoint "$@"',
        "bash",
        join(import.meta.dir, "../../scripts/lib/backup-lib.sh"),
        repo,
        manifest,
        ...files,
      ],
      { allowFail: true },
    );
    if (opened.code !== 0) {
      problems.push(`${opened.stdout}${opened.stderr}`.trim());
      return { heads, problems };
    }
    // The rule finalize and a restore apply to the last bundle's refs
    // peeled: a capture that changed nothing tags a commit an
    // earlier bundle carries.
    const last = `refs/chain/${bundles.length}/`;
    const peeled = peeledCommits(
      (
        await run([
          "git",
          "-C",
          repo,
          "for-each-ref",
          `--format=${PEELED_REF_FORMAT}`,
          last,
        ])
      ).stdout,
    );
    const checked = checkpointBundleRefs(
      names.map((name): [string, string | null] => [
        name,
        name.startsWith("refs/")
          ? (peeled.get(`${last}${name.slice("refs/".length)}`) ?? null)
          : null,
      ]),
      workspace.gitCommit,
    );
    if (checked.status === "invalid") problems.push(checked.reason);
    return { heads, problems };
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

// ---------------------------------------------------------------- processes

export async function run(
  command: string[],
  options: { allowFail?: boolean } = {},
): Promise<{ code: number; stderr: string; stdout: string }> {
  const child = Bun.spawn(command, { stderr: "pipe", stdout: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0 && !options.allowFail) {
    throw new Error(`${command.join(" ")} exited ${code}: ${stderr.trim()}`);
  }
  return { code, stderr, stdout };
}

// ---------------------------------------------------------------- docker

export type WorkerContainer = {
  executionId: string;
  generation: number;
  id: string;
  image: string;
  name: string;
  state: string;
};

export type WorkerEvent = { [field: string]: unknown; event: string };

/**
 * The worker's structured log (apps/worker/src/console-logger.ts
 * `createConsoleLogger`): one `{timestamp, level, service, version, event,
 * message, <identity keys>, error, fields}` object per line, read as one flat event with
 * `fields` spread under the record's own keys.
 */
export function workerEvents(text: string): WorkerEvent[] {
  const lines: WorkerEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const { fields, ...top } = JSON.parse(line) as Record<string, unknown>;
      const event = {
        ...(fields !== null && typeof fields === "object" ? fields : {}),
        ...top,
      };
      if (typeof event.event === "string") lines.push(event as WorkerEvent);
    } catch {}
  }
  return lines;
}

/**
 * The egress proxy's lines (apps/egress-proxy/src/logger.ts) that cut a
 * provider call because the session's turn was stopped. The session is an
 * identity key, on top of the record; the purpose stays under `fields`.
 */
export function proxyStopCuts(text: string, sessionId: string): string[] {
  return text.split("\n").filter((line) => {
    if (!line.includes("Credential exchange cut: its turn was stopped")) {
      return false;
    }
    const record = JSON.parse(line) as {
      session_id?: string;
      fields?: { purpose?: string };
    };
    return (
      record.fields?.purpose === "provider" && record.session_id === sessionId
    );
  });
}

export class Workers {
  private readonly following = new Map<
    string,
    { file: string; process: { kill(): void } }
  >();
  private watching: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly installation: string,
    private readonly out: string,
  ) {}

  /** The session's worker containers, newest generation first. */
  async of(sessionId: string): Promise<WorkerContainer[]> {
    const { stdout } = await run([
      "docker",
      "ps",
      "-a",
      "--filter",
      `label=werft.installation=${this.installation}`,
      "--filter",
      `label=werft.session-id=${sessionId}`,
      "--filter",
      "name=ap-worker-",
      "--format",
      '{{.ID}}\t{{.Names}}\t{{.State}}\t{{.Label "werft.generation"}}\t{{.Label "werft.session-execution-id"}}\t{{.Image}}',
    ]);
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [
          id = "",
          name = "",
          state = "",
          generation = "0",
          executionId = "",
          image = "",
        ] = line.split("\t");
        return {
          executionId,
          generation: Number(generation),
          id,
          image,
          name,
          state,
        };
      })
      .sort((a, b) => b.generation - a.generation);
  }

  async running(
    sessionId: string,
    timeoutMs = 180_000,
  ): Promise<WorkerContainer> {
    return waitFor(
      `a running worker for ${sessionId}`,
      async () => {
        const found = (await this.of(sessionId)).find(
          (c) => c.state === "running",
        );
        if (found) this.follow(found.name);
        return found;
      },
      timeoutMs,
      500,
    );
  }

  /**
   * Streams the container's log to a file for as long as it exists: the
   * scheduler removes a container once it has seen it exit, and the log
   * goes with it.
   */
  follow(name: string): string {
    const existing = this.following.get(name);
    if (existing) return existing.file;
    const file = join(this.out, `${name}.log`);
    const process = Bun.spawn(["docker", "logs", "-f", name], {
      stderr: Bun.file(`${file}.stderr`),
      stdout: Bun.file(file),
    });
    this.following.set(name, { file, process });
    return file;
  }

  /**
   * Follows every worker of the installation from the moment it shows up,
   * so a worker that dies before a test looks for it still leaves its log.
   */
  watch(): void {
    if (this.watching) return;
    this.watching = setInterval(async () => {
      const { stdout } = await run(
        [
          "docker",
          "ps",
          "-a",
          "--filter",
          `label=werft.installation=${this.installation}`,
          "--filter",
          "name=ap-worker-",
          "--format",
          "{{.Names}}",
        ],
        { allowFail: true },
      );
      for (const name of stdout.split("\n").filter(Boolean)) this.follow(name);
    }, 500);
  }

  stop(): void {
    if (this.watching) clearInterval(this.watching);
    for (const { process } of this.following.values()) process.kill();
  }

  /** The worker's structured log, as `workerEvents` reads it. */
  async events(name: string): Promise<WorkerEvent[]> {
    const file = this.follow(name);
    const text = (await Bun.file(file).exists())
      ? await Bun.file(file).text()
      : "";
    return workerEvents(text);
  }

  async inspect(
    name: string,
  ): Promise<{ HostConfig?: { Tmpfs?: Record<string, string> } }> {
    const { stdout } = await run(["docker", "inspect", name]);
    const [found] = JSON.parse(stdout) as Array<{
      HostConfig?: { Tmpfs?: Record<string, string> };
    }>;
    if (!found) throw new Error(`docker inspect ${name} returned nothing`);
    return found;
  }

  /**
   * The Claude Code engine process inside the container: its pid and its
   * start time in clock ticks since boot, which together name one process
   * even across pid reuse.
   */
  async engine(
    name: string,
  ): Promise<{ command: string; pid: number; startTicks: string } | null> {
    const script =
      'p=claude-agent-sdk; for d in /proc/[0-9]*; do c=$(tr "\\0" " " < "$d/cmdline" 2>/dev/null); case "$c" in *"$p"-linux*/claude*) echo "$(basename "$d") $(cut -d" " -f22 "$d/stat") $c";; esac; done';
    const { stdout } = await run(["docker", "exec", name, "sh", "-c", script], {
      allowFail: true,
    });
    const line = stdout.split("\n").find(Boolean);
    if (!line) return null;
    const [pid = "0", startTicks = "", ...command] = line.split(" ");
    return { command: command.join(" ").trim(), pid: Number(pid), startTicks };
  }

  /**
   * HEAD, branch, status, file digests and executable bits of the mounted
   * workspace. Only the executable bit: that is the one mode bit a checkpoint
   * carries, and restore writes the rest owner-only (runtime-core
   * workspace-restore.ts, ).
   */
  async workspace(name: string, files: string[]): Promise<string> {
    const script = [
      "cd /workspace",
      "git rev-parse HEAD",
      "git symbolic-ref HEAD",
      "git status --porcelain=v1 -uall",
      `sha256sum ${files.join(" ")}`,
      `for f in ${files.join(" ")}; do if [ -x "$f" ]; then echo "x $f"; else echo "- $f"; fi; done`,
    ].join(" && ");
    return (await run(["docker", "exec", name, "sh", "-c", script])).stdout;
  }
}

// ---------------------------------------------------------------- gate services

export type ChaosRule = {
  action: "corrupt" | "delay" | "fail" | "hold" | "lose_response";
  bodyContains?: string;
  delayMs?: number;
  method?: string;
  path: string;
  times: number;
  upstream: "gateway" | "s3";
};

export type ChaosEntry = {
  at: string;
  /** append-events only: `<attempt_id>:<first>-<last>` and each event's sha256 by source_sequence. */
  batch: { events: Record<string, string>; key: string } | null;
  /** A `corrupt` rule changed a byte of this answer. */
  corrupted?: boolean;
  /** The start of a gateway's 4xx/5xx answer. */
  errorBody?: string;
  /** When the injector sent it on upstream; null while held or never. */
  forwardedAt?: string | null;
  /** Arrival order at the fault injector. */
  index: number;
  method: string;
  path: string;
  rule: string | null;
  sessionId: string | null;
  status: number;
  upstream: "gateway" | "s3";
  upstreamStatus: number | null;
};

export class Chaos {
  constructor(private readonly base: string) {}

  async arm(rule: ChaosRule): Promise<string> {
    const response = await fetch(`${this.base}/rules`, {
      body: JSON.stringify(rule),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    return ((await response.json()) as { id: string }).id;
  }

  /** Lets the requests a `hold` rule is holding go on upstream. */
  async release(id: string): Promise<void> {
    await fetch(`${this.base}/rules/${id}/release`, { method: "POST" });
  }

  async disarm(id: string): Promise<void> {
    await fetch(`${this.base}/rules/${id}`, { method: "DELETE" });
  }

  async log(sessionId?: string): Promise<ChaosEntry[]> {
    const query = sessionId ? `?session=${sessionId}` : "";
    return (await (
      await fetch(`${this.base}/log${query}`)
    ).json()) as ChaosEntry[];
  }
}

export type ModelRequest = {
  at: string;
  /** When the client left before the answer ended. */
  cutAt?: string;
  hasTools: boolean;
  index: number;
  messages: unknown[];
  specId: string | null;
  step: number | null;
};

export class Messages {
  constructor(private readonly base: string) {}

  async requests(specId?: string): Promise<ModelRequest[]> {
    const query = specId ? `?spec=${encodeURIComponent(specId)}` : "";
    return (await (
      await fetch(`${this.base}/requests${query}`)
    ).json()) as ModelRequest[];
  }
}

// ---------------------------------------------------------------- Slack

/** A post the mock took (packages/testkit/src/fakes/slack.ts). */
export type SlackPost = {
  method: string;
  channelId: string;
  threadTs: string | null;
  text: string;
  ts: string;
};

/** A chat.update the mock took. */
export type SlackUpdate = { channelId: string; ts: string; text: string };

/** The gate agent in one Slack channel, set up as an owner would. */
export type SlackPlace = {
  agentId: string;
  appId: string;
  bindingId: string;
  channel: string;
};

/** The Slack user the mock's sign-in and every posted event name. */
export const SLACK_USER = "U0MOCK";
const SLACK_TEAM = "T0MOCK";

/** A Slack ts for `seconds` from now, each one unique. */
let slackTick = 0;
export function slackTs(seconds = 0): string {
  slackTick += 1;
  return `${Math.floor(Date.now() / 1000) + seconds}.${String(slackTick).padStart(6, "0")}`;
}

/**
 * The first owner's console session and mock Slack: what the stop scenes
 * set the gate's agent up in Slack with, as the console and Slack would.
 */
export class Slack {
  private constructor(
    private readonly env: GateEnv,
    private readonly cookie: string,
  ) {}

  static async signIn(env: GateEnv): Promise<Slack> {
    return new Slack(env, await firstOwnerCookie(env.apiUrl, env.ownerSecret));
  }

  /** A console call as the first owner; anything but `status` ends the scene. */
  async web<T>(
    status: number | number[],
    method: string,
    path: string,
    body?: unknown,
    cookie = "",
  ): Promise<T> {
    const response = await fetch(`${this.env.apiUrl}${path}`, {
      method,
      headers: {
        cookie: [this.cookie, cookie].filter(Boolean).join("; "),
        "x-requested-with": "werft-web",
        ...(method === "GET" ? {} : { "idempotency-key": crypto.randomUUID() }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (![status].flat().includes(response.status)) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    }
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  private async mock(path: string, init?: RequestInit) {
    const response = await fetch(`${this.env.slackUrl}${path}`, init);
    if (!response.ok) {
      throw new Error(`mock Slack ${path.split("?")[0]} -> ${response.status}`);
    }
    return response.json() as Promise<Record<string, unknown>>;
  }

  /**
   * The gate agent's app installed, the owner's Slack account linked and the
   * events URL verified; channels are bound with `bindChannel`.
   */
  async install(
    workspaceId: string,
    agentId: string,
  ): Promise<{ agentId: string; appId: string }> {
    const issued = await this.mock("/fake/config-tokens", { method: "POST" });
    await this.web(
      200,
      "PUT",
      `/v1/workspaces/${workspaceId}/slack/config-token`,
      {
        value: issued.refresh_token,
      },
    );
    await this.web(200, "POST", `/v1/agents/${agentId}/slack/app`, {});
    const { slack_app: app } = await this.web<{
      slack_app: { app_id: string };
    }>(200, "GET", `/v1/agents/${agentId}/slack/app`);
    const start = await this.web<{ authorize_url: string }>(
      200,
      "POST",
      `/v1/agents/${agentId}/slack/install/start`,
    );
    const grant = await this.mock(
      `/fake/oauth/authorize${new URL(start.authorize_url).search}`,
    );
    await this.web(200, "POST", "/v1/slack/install/complete", {
      agent_id: agentId,
      state: grant.state,
      code: grant.code,
    });
    await this.link();
    await this.event(agentId, app.app_id, { challenge: "d2-gate" });
    return { agentId, appId: app.app_id };
  }

  /** `channel` bound `on` for the installed agent; the first one bound is its home. */
  async bindChannel(
    installed: { agentId: string; appId: string },
    channel: string,
    home: boolean,
  ): Promise<SlackPlace> {
    const { slack_binding: binding } = await this.web<{
      slack_binding: { id: string };
    }>([200, 201], "PUT", `/v1/agents/${installed.agentId}/slack-bindings`, {
      channel_id: channel,
      channel_kind: "public_channel",
      mode: "on",
      ...(home ? { home: true } : {}),
    });
    return { ...installed, bindingId: binding.id, channel };
  }

  /** Links the owner to SLACK_USER through the mock's Sign in with Slack. */
  private async link(): Promise<void> {
    const response = await fetch(
      `${this.env.apiUrl}/v1/linked-accounts/slack/start`,
      {
        method: "POST",
        headers: {
          cookie: this.cookie,
          "x-requested-with": "werft-web",
          "idempotency-key": crypto.randomUUID(),
        },
      },
    );
    if (response.status !== 200) {
      throw new Error(`Slack link start answered ${response.status}`);
    }
    // Secure, so a client on plain HTTP carries it by hand.
    const linkCookie =
      response.headers
        .getSetCookie()
        .find((value) => value.startsWith("werft_slack_link="))
        ?.split(";")[0] ?? "";
    const { authorize_url: authorizeUrl } = (await response.json()) as {
      authorize_url: string;
    };
    // The issuer is the mock's name inside the stack.
    const consentUrl = new URL(authorizeUrl);
    const consent = await fetch(
      `${this.env.slackUrl}${consentUrl.pathname}${consentUrl.search}&mock_user=${SLACK_USER}`,
      { redirect: "manual" },
    );
    const location = consent.headers.get("location");
    if (consent.status !== 302 || !location) {
      throw new Error(`mock Slack consent answered ${consent.status}`);
    }
    const query = new URL(location).searchParams;
    await this.web(
      201,
      "POST",
      "/v1/linked-accounts/slack/callback",
      { code: query.get("code"), state: query.get("state") },
      linkCookie,
    );
  }

  /** A signed event from Slack to the agent's events URL, as the mock sends it. */
  async event(
    agentId: string,
    appId: string,
    input: { event?: Record<string, unknown>; challenge?: string },
  ): Promise<{ status: number; body: unknown }> {
    const sent = await this.mock("/fake/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: `http://api:3000/v1/slack/events/${agentId}`,
        app_id: appId,
        team_id: SLACK_TEAM,
        ...input,
      }),
    });
    if (sent.status !== 200) {
      throw new Error(
        `the events URL answered ${sent.status}: ${JSON.stringify(sent.body)}`,
      );
    }
    return { status: sent.status as number, body: sent.body };
  }

  /** SLACK_USER's post in the place: a mention opening a thread, or a reply in one. */
  post(
    place: SlackPlace,
    text: string,
    options: { ts: string; threadTs?: string; mention?: boolean },
  ) {
    const mention = options.mention ?? options.threadTs === undefined;
    return this.event(place.agentId, place.appId, {
      event: {
        type: mention ? "app_mention" : "message",
        ...(mention ? {} : { channel_type: "channel" }),
        user: SLACK_USER,
        channel: place.channel,
        ts: options.ts,
        text,
        ...(options.threadTs === undefined
          ? {}
          : { thread_ts: options.threadTs }),
      },
    });
  }

  /** Every chat.postMessage and chat.postEphemeral the mock took, and every chat.update. */
  async posts(): Promise<{ messages: SlackPost[]; updates: SlackUpdate[] }> {
    const [{ messages }, { updates }] = await Promise.all([
      this.mock("/fake/messages"),
      this.mock("/fake/updates"),
    ]);
    return {
      messages: messages as SlackPost[],
      updates: updates as SlackUpdate[],
    };
  }
}

// ---------------------------------------------------------------- scripted turns

export type Step = {
  delayMs?: number;
  /** Streams the call's head at once and the rest this much later. */
  holdMs?: number;
  input: Record<string, unknown>;
  tool: string;
};

/** A prompt the gate's Messages API plays back (scripts/d2-gate/fake-messages.ts). */
export function prompt(
  text: string,
  spec: {
    final: string;
    finalDelayMs?: number;
    id: string;
    steps: Step[];
    usage?: { input_tokens: number; output_tokens: number };
  },
): string {
  return `${text}\nGATE-SPEC ${JSON.stringify(spec)}`;
}

export const write = (path: string, content: string): Step => ({
  input: { content, file_path: path },
  tool: "Write",
});

export const read = (path: string): Step => ({
  input: { file_path: path },
  tool: "Read",
});
