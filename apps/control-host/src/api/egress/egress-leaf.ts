import { timingSafeEqual } from "node:crypto";
import type { ApiErrorCode } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";

/**
 * Where the egress proxy asks for a leaf certificate: one host and the
 * public key of the key pair it made for itself. The authority's key stays
 * with the API; the answer is the signed certificate and when it ends,
 * nothing else. On the authorizer's listener, behind the proxy's bearer.
 */
export const EGRESS_LEAF_PATH = "/leaf";

const MAX_BODY_BYTES = 4096;
// Inside the proxy's wait, so a slow answer is a 503 it can read: the proxy
// holds the worker's CONNECT until the leaf is in hand.
const ANSWER_DEADLINE_MS = 4_000;

const questionSchema = z
  .object({
    host: z.string().min(1).max(253),
    /** The public key's DER (SubjectPublicKeyInfo), base64. */
    public_key: z.base64().min(1).max(512),
  })
  .strict();

type Signed = { certificate: Uint8Array; notAfter: Date };

export function createEgressLeafHandler(deps: {
  /** Null for a host or key no leaf is signed for. */
  sign: (input: {
    host: string;
    publicKey: Uint8Array;
  }) => Promise<Signed | null>;
  logger: StructuredLogger;
  token: string;
  deadlineMs?: number;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const deadlineMs = deps.deadlineMs ?? ANSWER_DEADLINE_MS;
  const problem = (
    status: number,
    code: ApiErrorCode,
    message: string,
    headers?: Record<string, string>,
  ) => listenerProblem(deps.logger, status, code, message, headers);

  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only");
    }
    // Compared as digests, as the authorizer does.
    if (
      !timingSafeEqual(
        hashToken(request.headers.get("authorization") ?? ""),
        expected,
      )
    ) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return problem(400, "BAD_REQUEST", "Body is not JSON");
    }
    const parsed = questionSchema.safeParse(body);
    if (!parsed.success) {
      return problem(400, "BAD_REQUEST", "Not a leaf question");
    }
    const { host } = parsed.data;
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    let signed: Signed | null;
    try {
      signed = await Promise.race([
        deps.sign({
          host,
          publicKey: Buffer.from(parsed.data.public_key, "base64"),
        }),
        late,
      ]);
    } catch (error) {
      // Why, for the operator: a master key that is missing or another one,
      // a database that did not answer. Never a key.
      deps.logger.warn("Leaf not signed", {
        host,
        error: error instanceof Error ? error.message : String(error),
      });
      return problem(
        503,
        "BACKEND_UNAVAILABLE",
        "The certificate could not be signed",
        { "retry-after": "1" },
      );
    } finally {
      clearTimeout(timer);
    }
    if (signed === null) {
      return problem(
        400,
        "BAD_REQUEST",
        "A leaf is signed for one exact DNS name and a P-256 public key",
      );
    }
    deps.logger.info("Leaf signed", {
      host,
      not_after: signed.notAfter.toISOString(),
      answer_ms: Math.round(performance.now() - started),
    });
    return Response.json({
      certificate: Buffer.from(signed.certificate).toString("base64"),
      not_after: signed.notAfter.toISOString(),
    });
  };
}
