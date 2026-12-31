import {
  classifierLimitSchema,
  type PendingQuestion,
  type PendingRememberRule,
  type PendingRequest,
  permissionClassifierSchema,
  rememberRuleSchema,
  THREAD_POST_REQUEST_TOOL,
  writesToAgent,
} from "@werft-ai/contracts";
import { mcpConfirmOf, mcpConfirmViewOf } from "@werft-ai/platform";

export type StoredPayload =
  | {
      kind: "permission";
      tool: string;
      input: NonNullable<unknown> | null;
      /** The rules the run offered to keep for the session. */
      remember_offer?: PendingRememberRule[];
      /** Auto mode refused the call; listed as it is. */
      classifier?: unknown;
      /** Allowed only where all of its input is shown; listed as it is. */
      read_whole?: true;
      classifier_limit?: unknown;
      /** An MCP server asked about the call (`mcpConfirmOf`). */
      confirm?: unknown;
    }
  | { kind: "question"; questions: PendingQuestion[] };

export function publicPendingRequest(row: {
  requestId: string;
  turnSequence: number;
  attemptId: string;
  payload: unknown;
  createdAt: Date;
  expiresAt: Date;
  parkAt: Date | null;
  parkedAt: Date | null;
}): PendingRequest {
  const payload = row.payload as StoredPayload;
  const base = {
    request_id: row.requestId,
    turn_id: String(row.turnSequence),
    attempt_id: row.attemptId,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
    state: row.parkedAt === null ? ("waiting" as const) : ("parked" as const),
    park_at: row.parkAt?.toISOString() ?? null,
    group: String(row.turnSequence),
  };
  if (payload.kind !== "permission") {
    return { ...base, kind: "question", questions: payload.questions };
  }
  const classifier = permissionClassifierSchema.safeParse(
    payload.classifier,
  ).data;
  const limit = classifierLimitSchema.safeParse(payload.classifier_limit).data;
  const confirm = mcpConfirmOf(payload);
  const offer = rememberRuleSchema
    .array()
    .min(1)
    .safeParse(payload.remember_offer).data;
  // A call auto mode refused is allowed once; what is written to an agent or
  // to the thread is read each time; how far an MCP server's question reaches
  // is one of its own options.
  const lasts =
    classifier === undefined &&
    confirm === undefined &&
    !writesToAgent(payload.tool) &&
    payload.tool !== THREAD_POST_REQUEST_TOOL;
  return {
    ...base,
    kind: "permission",
    tool: payload.tool,
    input: payload.input,
    ...(classifier === undefined ? {} : { classifier }),
    ...(payload.read_whole === true ? { read_whole: true as const } : {}),
    ...(limit === undefined ? {} : { classifier_limit: limit }),

    ...(confirm === undefined ? {} : { confirm: mcpConfirmViewOf(confirm) }),
    ...(offer !== undefined && lasts ? { session_allow: offer } : {}),
  };
}
