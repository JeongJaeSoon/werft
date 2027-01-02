import {
  type ClassifierLimit,
  classifierLimitSchema,
  type PermissionClassifier,
  pendingQuestionSchema,
  permissionClassifierSchema,
  rememberRuleSchema,
} from "@werft-ai/contracts";
import {
  type AskedRequest,
  mcpConfirmOf,
  mcpConfirmViewOf,
} from "@werft-ai/platform";
import { type ServedTitle, toolSummaryContext } from "../action/index.ts";
import type { Database } from "../queries.ts";

/**
 * A pending request as a surface prompts for it, read from its stored
 * payload: a question with at least one question that parses, or a
 * permission naming its tool, with the context its tool's summary reads.
 * Null for any other payload: no surface prompts for it.
 */
export async function surfacePromptOf(
  db: Database,
  request: {
    sessionId: string;
    requestId: string;
    payload: unknown;
    expiresAt: Date;
  },
  servedTitle: ServedTitle,
): Promise<AskedRequest | null> {
  const { requestId, expiresAt } = request;
  const stored = request.payload as {
    kind?: string;
    tool?: string;
    input?: unknown;
    questions?: unknown;
    remember_offer?: unknown;
    classifier?: unknown;
    classifier_limit?: unknown;
    folder?: unknown;
    connected?: unknown;
    read_whole?: unknown;
  };
  if (stored.kind !== "permission" || typeof stored.tool !== "string") {
    const questions = pendingQuestionSchema
      .array()
      .min(1)
      .safeParse(stored.questions);
    return stored.kind === "question" && questions.success
      ? {
          kind: "question",
          requestId,
          questions: questions.data,
          expiresAt: expiresAt.toISOString(),
        }
      : null;
  }
  const input = stored.input ?? null;
  const confirm = mcpConfirmOf(stored);
  return {
    kind: "permission",
    requestId,
    tool: stored.tool,
    input,
    context: await toolSummaryContext(
      db,
      request.sessionId,
      {
        tool: stored.tool,
        input,
        folder: stored.folder,
        connected: stored.connected,
      },
      servedTitle,
    ),
    ...rememberOfferOf(stored.remember_offer),
    ...classifierOf(stored),
    ...(stored.read_whole === true ? { readWhole: true as const } : {}),
    ...(confirm === undefined ? {} : { confirm: mcpConfirmViewOf(confirm) }),
    expiresAt: expiresAt.toISOString(),
  };
}

// A stored offer that does not parse is no offer: the card then has no
// session button rather than one the answer path would refuse.
function rememberOfferOf(
  stored: unknown,
): { rememberOffer: { toolName: string; ruleContent?: string }[] } | object {
  const parsed = rememberRuleSchema.array().min(1).safeParse(stored);
  if (!parsed.success) return {};
  return {
    rememberOffer: parsed.data.map((rule) => ({
      toolName: rule.tool_name,
      ...(rule.rule_content === undefined
        ? {}
        : { ruleContent: rule.rule_content }),
    })),
  };
}

function classifierOf(stored: {
  classifier?: unknown;
  classifier_limit?: unknown;
}): { classifier?: PermissionClassifier; classifierLimit?: ClassifierLimit } {
  const parsed = permissionClassifierSchema.safeParse(stored.classifier);
  if (!parsed.success) return {};
  const limit = classifierLimitSchema.safeParse(stored.classifier_limit).data;
  return {
    classifier: parsed.data,
    ...(limit === undefined ? {} : { classifierLimit: limit }),
  };
}
