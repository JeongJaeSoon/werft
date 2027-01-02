import { createHash } from "node:crypto";
import { OutsideError } from "@werft-ai/platform";
import { githubRetryAt } from "./retry-at.ts";

/** GitHub answered other than it promises. */
export const unexpected = (message: string) =>
  new OutsideError("github", message);

/** Requests a skill reader sends at once. */
export const SKILL_BLOB_READS = 4;
/**
 * Blobs one GraphQL query reads. A listing's SKILL.md files are 4 MiB
 * together at most, so no answer passes that; 20,000 skills take 200 queries.
 */
const SKILL_BLOBS_PER_QUERY = 100;

type Request = (
  route: string,
  parameters: Record<string, unknown>,
) => Promise<{ data: unknown }>;

/** git's own name of a blob: the bytes the tree named by it. */
function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex");
}

/** GitHub's GraphQL root beside a REST base: `/api/v3` on GHES is `/api`. */
export function graphqlBaseOf(apiBase: string): string {
  return apiBase.replace(/\/+$/, "").replace(/\/api\/v3$/, "/api");
}

/** One repository node with `count` blobs, each by its own oid variable. */
function blobsQuery(count: number): string {
  const oids = Array.from(
    { length: count },
    (_, n) => `$o${n}: GitObjectID!`,
  ).join(", ");
  const blobs = Array.from(
    { length: count },
    (_, n) =>
      `b${n}: object(oid: $o${n}) { ... on Blob { oid text isTruncated } }`,
  ).join(" ");
  return `query($repository: ID!, ${oids}) { node(id: $repository) { ... on Repository { databaseId ${blobs} } } }`;
}

/** Null for a token GitHub does not let in; a rate limit still throws. */
async function orRefused<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (
      (status === 401 || status === 403 || status === 404) &&
      githubRetryAt(error, new Date()) === null
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * The bytes of `shas` in one repository, by sha: GraphQL queries of
 * SKILL_BLOBS_PER_QUERY after one read of the repository's node id. A blob
 * GitHub cut short is read whole by REST instead; a blob GitHub holds as
 * binary, text whose bytes git does not name by its sha, and a blob that is
 * not there are left out. `orNull` turns a REST answer of "not there" into
 * null. With `restToo`, for a token GitHub may not serve by GraphQL, what
 * GraphQL gave nothing of is read by REST with the same token.
 */
export async function readSkillBlobs(
  request: Request,
  headers: Record<string, string>,
  of: { apiBase: string; repositoryId: number; shas: readonly string[] },
  orNull: <T>(read: () => Promise<T>) => Promise<T | null>,
  restToo: boolean,
): Promise<Map<string, Uint8Array>> {
  const read = new Map<string, Uint8Array>();
  const repository = await orNull(async () => {
    const { data } = await request("GET /repositories/{id}", {
      id: of.repositoryId,
      headers,
    });
    const answered = data as { id?: unknown; node_id?: unknown };
    if (
      Number(answered.id) !== of.repositoryId ||
      typeof answered.node_id !== "string" ||
      answered.node_id === ""
    ) {
      throw unexpected("GitHub answered another repository, or no node");
    }
    return answered.node_id;
  });
  if (repository === null) return read;
  const whole: string[] = [];
  const query = async (asked: readonly string[]) => {
    const sent = request("POST /graphql", {
      baseUrl: graphqlBaseOf(of.apiBase),
      query: blobsQuery(asked.length),
      variables: {
        repository,
        ...Object.fromEntries(asked.map((sha, n) => [`o${n}`, sha])),
      },
      headers,
    });
    const answered = ((await (restToo ? orRefused(sent) : sent))?.data ??
      {}) as {
      data?: { node?: Record<string, unknown> | null } | null;
      errors?: unknown;
    };
    const node = answered.data?.node;
    if (restToo && (answered.errors !== undefined || node == null)) {
      whole.push(...asked);
      return;
    }
    if (
      answered.errors !== undefined ||
      node === null ||
      node === undefined ||
      node.databaseId !== of.repositoryId
    ) {
      throw unexpected("GitHub answered no blobs of the repository");
    }
    asked.forEach((sha, n) => {
      const blob = node[`b${n}`] as {
        oid?: unknown;
        text?: unknown;
        isTruncated?: unknown;
      } | null;
      if (blob === null || blob === undefined) {
        if (restToo) whole.push(sha);
        return;
      }
      if (blob.oid !== sha) {
        throw unexpected("GitHub answered another blob than asked");
      }
      if (blob.isTruncated !== false) {
        whole.push(sha);
        return;
      }
      // Binary: GitHub gives no text. Reading each again by REST would
      // spend the installation's hourly requests one blob at a time.
      if (typeof blob.text !== "string") return;
      const bytes = Buffer.from(blob.text, "utf8");
      // Text GitHub decoded other than as stored is left out, unread.
      if (gitBlobSha(bytes) === sha) read.set(sha, Uint8Array.from(bytes));
    });
  };
  const rest = async (sha: string) => {
    const blob = await orNull(async () => {
      const { data } = await request("GET /repositories/{id}/git/blobs/{sha}", {
        id: of.repositoryId,
        sha,
        headers,
      });
      return data as { content?: string; encoding?: string };
    });
    if (blob === null) return;
    if (blob.encoding !== "base64" || typeof blob.content !== "string") {
      throw unexpected("GitHub answered a blob that is not base64");
    }
    const bytes = Buffer.from(blob.content, "base64");
    if (gitBlobSha(bytes) !== sha) {
      throw unexpected("GitHub answered another blob than asked");
    }
    // Binary, which GraphQL gives no text of.
    if (bytes.includes(0)) return;
    read.set(sha, Uint8Array.from(bytes));
  };
  const queries: string[][] = [];
  for (let at = 0; at < of.shas.length; at += SKILL_BLOBS_PER_QUERY) {
    queries.push(of.shas.slice(at, at + SKILL_BLOBS_PER_QUERY));
  }
  for (let at = 0; at < queries.length; at += SKILL_BLOB_READS) {
    await Promise.all(queries.slice(at, at + SKILL_BLOB_READS).map(query));
  }
  for (let at = 0; at < whole.length; at += SKILL_BLOB_READS) {
    await Promise.all(whole.slice(at, at + SKILL_BLOB_READS).map(rest));
  }
  return read;
}
