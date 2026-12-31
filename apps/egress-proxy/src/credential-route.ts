import {
  type McpConfirmReply,
  mcpConfirmReplyOf,
  namesOnly,
} from "@werft-ai/system/mcp-confirm";
import { ENGINE_QUERY, PROVIDER_PATHS } from "./granted-request.ts";
import { packagePathOf } from "./package-security/package-age.ts";
import { AGED_REGISTRIES } from "./package-security/package-age-registries.ts";
import type { EgressPurpose } from "./purposes.ts";
import { WEB_READ_PATH } from "./web-read.ts";

export type CredentialRoute = {
  purpose: EgressPurpose;
  server?: string;
  /** mcp only: another server the registered one stands for. */
  part?: string;
  /** repository only: the catalog id the path named, for another repository. */
  repository?: string;
  /** repository only: a push, which the API takes and checks itself. */
  push?: true;
  /**
   * repository only: a Git LFS download batch, or one object the proxy
   * fetches from the location a batch answer names.
   */
  lfs?: "batch" | { oid: string; size: number };
  /** The packages route's registry name; the authorizer maps it to a host. */
  registry?: string;
  /**
   * A packages token carried as the `/_token/<token>` segment, already cut
   * from `path`: Go sends no credential to an http proxy in any header.
   */
  pathToken?: string;
  /** Path and query appended to the upstream's base. */
  path: string;
  search: string;
};

// The achievement judge's one call, made by the API with a judgment token.
const JUDGMENT_PATH = "/decisions/v1/decisions";
const PROVIDER_QUERIES = new Set(["", ENGINE_QUERY]);

const OBJECT_STORE_PREFIX = "/object-store";

// The streamable HTTP transport's three methods, on the server's one URL.
const MCP_METHODS = new Set(["POST", "GET", "DELETE"]);
export const MCP_PATH = /^\/mcp\/([a-z0-9](?:[a-z0-9-]|_(?!_)){0,31})$/;
// The parts a registered server may stand for. Which address each one is, and
// whether this server has it, is the authorizer's to say.
const MCP_PART_PATH =
  /^(\/mcp\/[a-z0-9](?:[a-z0-9-]|_(?!_)){0,31})\/(docs|sheets|slides)$/;
/** Where a push grant sends it: a path on the authorizer's own listener. */
export const GIT_PUSH_PATH = /^\/git-push\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// `/repository/...`, the session's own repository, or `/repository/<id>/...`,
// another named by its catalog id. The id is the authorizer's to judge; this
// only keeps it one segment. `/.git` is how a
// `https://github.com/<o>/<r>.git` URL comes out of the worker's `insteadOf`.
const REPOSITORY_PATH =
  /^\/repository(?:\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})(?:\/\.git)?)?\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const GIT_SERVICE_QUERY = /^\?service=(git-upload-pack|git-receive-pack)$/;
// The worker's routes all end in `/.git`, which Git LFS keeps as is when it
// puts its endpoint at the remote URL plus `/info/lfs`. The object path is the
// proxy's own: the batch answer's hrefs are rewritten to it.
const LFS_PATH =
  /^\/repository\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/\.git\/info\/lfs\/objects\/(batch|[0-9a-f]{64})$/;
const LFS_OBJECT_QUERY = /^\?size=(0|[1-9][0-9]{0,15})$/;
export const LFS_MEDIA_TYPE = "application/vnd.git-lfs+json";
// The Git LFS API's own ceiling on objects per batch.
const MAX_LFS_BATCH_OBJECTS = 100;
// A hundred objects with presigned hrefs fit many times over.
export const MAX_LFS_BATCH_ANSWER_BYTES = 1024 * 1024;

// Reads only: a publish, an unpublish or a yank has no route.
const PACKAGES_METHODS = new Set(["GET", "HEAD"]);
const PACKAGES_PATH = /^\/packages\/([a-z][a-z0-9-]{0,31})(\/.*)$/;
// No npm name starts with `_`, a Go module path's first element holds a dot,
// and the checksum database's paths are fixed, so no registry path is this.
const PACKAGES_TOKEN_SEGMENT = /^\/_token\/([A-Za-z0-9_-]{1,256})(\/.*)$/;
export const MAX_PACKAGE_REDIRECTS = 5;
// A 304 answers a cache revalidation and carries no location to follow.
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * A segment the upstream would resolve as `.` or `..` once decoded, which
 * would step out of the registry's base path; `%2f` inside a segment is how
 * npm names a scoped package, and passes.
 */
function climbs(path: string): boolean {
  return path.split("/").some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === "." || decoded === "..";
  });
}

/** The exact operations routed, or null for everything else. */
export function routeOf(
  method: string,
  pathname: string,
  search: string,
): CredentialRoute | null {
  // Every object store request is the authorizer's to judge, so a refused
  // delete answers like S3 would, not as a missing route.
  if (pathname.startsWith(`${OBJECT_STORE_PREFIX}/`)) {
    return {
      purpose: "object_store",
      path: pathname.slice(OBJECT_STORE_PREFIX.length),
      search,
    };
  }
  const [, whole = pathname, part] = MCP_PART_PATH.exec(pathname) ?? [];
  const server = MCP_PATH.exec(whole)?.[1];
  if (server !== undefined) {
    return MCP_METHODS.has(method) && search === ""
      ? {
          purpose: "mcp",
          server,
          ...(part === undefined ? {} : { part }),
          path: "",
          search,
        }
      : null;
  }
  const packages = PACKAGES_PATH.exec(pathname);
  if (packages !== null) {
    const [, registry = "", full = ""] = packages;
    if (full.startsWith("/_token/") && !PACKAGES_TOKEN_SEGMENT.test(full)) {
      return null;
    }
    const [, pathToken, raw = full] = PACKAGES_TOKEN_SEGMENT.exec(full) ?? [];
    if (pathToken !== undefined && raw.startsWith("/_token/")) return null;
    // A registry whose packages are judged is judged on the path as it reads it,
    // and is sent that same path, so no spelling is judged as one file and
    // served as another.
    const path = AGED_REGISTRIES.has(registry) ? packagePathOf(raw) : raw;
    if (path === null) return null;
    // `//` would make the upstream target a protocol-relative URL.
    return PACKAGES_METHODS.has(method) && !path.includes("//") && !climbs(path)
      ? {
          purpose: "packages",
          registry,
          ...(pathToken === undefined ? {} : { pathToken }),
          path,
          search,
        }
      : null;
  }
  if (pathname === JUDGMENT_PATH) {
    return method === "POST" && search === ""
      ? { purpose: "judgment", path: "/v1/decisions", search }
      : null;
  }
  if (pathname === WEB_READ_PATH) {
    return method === "GET" && search === ""
      ? { purpose: "web_read", path: "", search }
      : null;
  }
  if (pathname.startsWith("/provider/")) {
    const path = pathname.slice("/provider".length);
    if (
      method === "POST" &&
      PROVIDER_PATHS.has(path) &&
      PROVIDER_QUERIES.has(search)
    ) {
      return { purpose: "provider", path, search };
    }
    return null;
  }
  const [, repository, operation] = REPOSITORY_PATH.exec(pathname) ?? [];
  if (operation !== undefined) {
    const asked = operation === "info/refs";
    const service = asked ? GIT_SERVICE_QUERY.exec(search)?.[1] : operation;
    return service !== undefined &&
      method === (asked ? "GET" : "POST") &&
      (asked || search === "")
      ? {
          purpose: "repository",
          ...(repository === undefined ? {} : { repository }),
          ...(service === "git-receive-pack" ? { push: true } : {}),
          path: `/${operation}`,
          search,
        }
      : null;
  }
  const [, lfsRepository, lfsOperation] = LFS_PATH.exec(pathname) ?? [];
  if (lfsRepository !== undefined && lfsOperation !== undefined) {
    if (lfsOperation === "batch") {
      return method === "POST" && search === ""
        ? {
            purpose: "repository",
            repository: lfsRepository,
            lfs: "batch",
            path: "/info/lfs/objects/batch",
            search,
          }
        : null;
    }
    const size = LFS_OBJECT_QUERY.exec(search)?.[1];
    return method === "GET" && size !== undefined
      ? {
          purpose: "repository",
          repository: lfsRepository,
          lfs: { oid: lfsOperation, size: Number(size) },
          path: "/info/lfs/objects/batch",
          search: "",
        }
      : null;
  }
  return null;
}

/** What the authorizer is told of a repository route beside its token. */
export function repositoryQuestion({ repository, push }: CredentialRoute) {
  return {
    ...(repository === undefined ? {} : { repository_id: repository }),
    ...(push === undefined ? {} : { push }),
  };
}

/**
 * A worker's LFS batch as it goes upstream: a download, of objects named by
 * a SHA-256 and a size, and nothing else it sent. An upload has no route.
 */
export function lfsDownloadBatch(body: Uint8Array): Uint8Array | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.operation !== "download") return null;
  const { objects } = parsed;
  if (
    !Array.isArray(objects) ||
    objects.length === 0 ||
    objects.length > MAX_LFS_BATCH_OBJECTS
  ) {
    return null;
  }
  const named: Array<{ oid: string; size: number }> = [];
  for (const object of objects) {
    if (
      !isRecord(object) ||
      typeof object.oid !== "string" ||
      !/^[0-9a-f]{64}$/.test(object.oid) ||
      !Number.isSafeInteger(object.size) ||
      (object.size as number) < 0
    ) {
      return null;
    }
    named.push({ oid: object.oid, size: object.size as number });
  }
  return lfsBatchBody(named);
}

export function lfsBatchBody(objects: Array<{ oid: string; size: number }>) {
  return new TextEncoder().encode(
    JSON.stringify({ operation: "download", transfers: ["basic"], objects }),
  );
}

/**
 * A batch answer as the worker gets it: each download pointed at the proxy's
 * own object path under `objectBase`, so the storage location, a capability
 * of its own, never reaches the worker, and nothing else the server offered
 * (an upload, a header) goes along.
 */
export function lfsBatchForWorker(
  answer: unknown,
  objectBase: string,
): Record<string, unknown> | null {
  if (!isRecord(answer) || !Array.isArray(answer.objects)) return null;
  const objects: Array<Record<string, unknown>> = [];
  for (const object of answer.objects) {
    if (
      !isRecord(object) ||
      typeof object.oid !== "string" ||
      !/^[0-9a-f]{64}$/.test(object.oid) ||
      !Number.isSafeInteger(object.size)
    ) {
      return null;
    }
    const kept: Record<string, unknown> = {
      oid: object.oid,
      size: object.size,
    };
    if (isRecord(object.error)) {
      // The server's message is free text that can name anything; the code
      // is what git-lfs acts on.
      kept.error = {
        code: Number.isSafeInteger(object.error.code) ? object.error.code : 500,
        message: "the LFS server refused this object",
      };
    }
    const download = isRecord(object.actions)
      ? object.actions.download
      : undefined;
    if (isRecord(download) && typeof download.href === "string") {
      kept.authenticated = true;
      kept.actions = {
        download: {
          href: `${objectBase}/${object.oid}?size=${object.size}`,
          ...(typeof download.expires_in === "number"
            ? { expires_in: download.expires_in }
            : {}),
          ...(typeof download.expires_at === "string"
            ? { expires_at: download.expires_at }
            : {}),
        },
      };
    }
    objects.push(kept);
  }
  return { transfer: "basic", objects };
}

/** Where a batch answer says to download `oid`, if it says so plainly. */
export function lfsDownloadHref(answer: unknown, oid: string): URL | null {
  if (!isRecord(answer) || !Array.isArray(answer.objects)) return null;
  const object = answer.objects.find(
    (candidate) => isRecord(candidate) && candidate.oid === oid,
  );
  const download =
    isRecord(object) && isRecord(object.actions)
      ? object.actions.download
      : undefined;
  if (!isRecord(download) || typeof download.href !== "string") return null;
  const href = URL.parse(download.href);
  return href !== null &&
    (href.protocol === "https:" || href.protocol === "http:") &&
    href.username === "" &&
    href.password === ""
    ? href
    : null;
}

export type McpCall = { method: string | null; tool: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const REQUEST_NAMES = ["jsonrpc", "id", "method", "params"];
const RESPONSE_NAMES = ["jsonrpc", "id", "result", "error"];
/** What a client answers a ping, a roots listing and a refused question with. */
const RESULT_NAMES = ["_meta", "roots", "action", "content"];

/** A response that gives the server nothing a person has to agree to. */
function answersPlainly(message: Record<string, unknown>): boolean {
  const { result, error } = message;
  if (!namesOnly(message, RESPONSE_NAMES)) return false;
  if (result === undefined) return isRecord(error);
  return (
    error === undefined &&
    isRecord(result) &&
    namesOnly(result, RESULT_NAMES) &&
    (!Object.hasOwn(result, "action") ||
      result.action === "decline" ||
      result.action === "cancel")
  );
}

/**
 * What the authorizer is shown of an MCP POST, and the body sent upstream:
 * re-serialized, so a duplicate key the authorizer's parse dropped never
 * reaches a parser that keeps the other one. One message only; a batch
 * could hide a refused call among allowed ones. A response to the server
 * (no method) passes as nulls, but not one that accepts what the server
 * asked a person: that answer goes only with the call it is for, as
 * `confirm`, where the authorizer can look for who gave it. null for a body
 * that is none of these, or that holds a name not known here.
 */
export function mcpCallOf(
  body: Uint8Array,
): { call: McpCall; confirm?: McpConfirmReply; body: Uint8Array } | null {
  let message: unknown;
  try {
    message = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
  } catch {
    return null;
  }
  if (!isRecord(message)) return null;
  const { method, params } = message;
  const canonical = new TextEncoder().encode(JSON.stringify(message));
  if (!Object.hasOwn(message, "method")) {
    return answersPlainly(message)
      ? { call: { method: null, tool: null }, body: canonical }
      : null;
  }
  if (!namesOnly(message, REQUEST_NAMES)) return null;
  if (typeof method !== "string" || method === "") return null;
  if (method !== "tools/call") {
    return { call: { method, tool: null }, body: canonical };
  }
  if (!isRecord(params)) return null;
  const { name } = params;
  if (typeof name !== "string" || name === "") return null;
  const confirm = mcpConfirmReplyOf(name, params);
  if (confirm === "unreadable") return null;
  return {
    call: { method, tool: name },
    ...(confirm === null ? {} : { confirm }),
    body: canonical,
  };
}
