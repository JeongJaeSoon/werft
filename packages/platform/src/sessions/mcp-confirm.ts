import {
  type AuthorizationResource,
  type McpConfirmView,
  mcpChoiceDays,
  mcpChoiceKind,
  mcpConfirmRequestSchema,
  sha256HexSchema,
  userIdSchema,
} from "@werft-ai/contracts";
import { z } from "zod";

/**
 * What an MCP server asked a person about one call, as its request keeps it:
 * the worker's words, and beside them what the platform found for itself.
 */
const storedMcpConfirmSchema = mcpConfirmRequestSchema.extend({
  /** The connection the call uses, and its mark: another's is not this one. */
  account: z.discriminatedUnion("owner", [
    z.object({ owner: z.literal("workspace") }),
    z.object({ owner: z.literal("agent") }),
    z.object({ owner: z.literal("user"), user_id: userIdSchema }),
  ]),
  mark: z.string().min(1),
  /** The server's registered address was one of Google's. */
  google: z.boolean(),
  /** Of the call the card shows (`mcpCallSha256`). */
  call_sha256: sha256HexSchema,
});

export type StoredMcpConfirm = z.infer<typeof storedMcpConfirmSchema>;

/** The confirmation in a stored request's payload; undefined when it is none. */
export function mcpConfirmOf(payload: unknown): StoredMcpConfirm | undefined {
  const confirm = (payload as { confirm?: unknown } | null)?.confirm;
  // One that cannot be read throws: it is no plain permission.
  return confirm === undefined
    ? undefined
    : storedMcpConfirmSchema.parse(confirm);
}

/** Why `choice` cannot be the allow of the request; null when it can. */
export function mcpChoiceMismatch(
  confirm: StoredMcpConfirm | undefined,
  choice: string | undefined,
): string | null {
  if (confirm === undefined) {
    return choice === undefined ? null : "This request offers no choice";
  }
  const chosen = confirm.options.find(({ value }) => value === choice);
  if (chosen === undefined) {
    return "Allowing this request takes one of its options as the choice";
  }
  return mcpChoiceKind(confirm, chosen) === "refusal"
    ? "This option refuses the call; deny the request instead"
    : null;
}

/**
 * What a `session.approve` of the choice is judged with beside the request:
 * nothing for the one call, the account when it goes on past it. A choice
 * the request does not name is taken for one that does.
 */
export function mcpChoiceReach(
  confirm: StoredMcpConfirm | undefined,
  choice: string | undefined,
): Pick<AuthorizationResource, "lasting" | "lasting_account"> {
  if (confirm === undefined || choice === undefined) return {};
  const chosen = confirm.options.find(({ value }) => value === choice);
  return chosen !== undefined && mcpChoiceKind(confirm, chosen) === "once"
    ? {}
    : { lasting: true, lasting_account: confirm.account };
}

export function mcpConfirmViewOf(confirm: StoredMcpConfirm): McpConfirmView {
  const days = mcpChoiceDays(confirm);
  return {
    server: confirm.server,
    message: confirm.message,
    options: confirm.options.map((option) => ({
      ...option,
      kind: mcpChoiceKind(confirm, option),
    })),
    account: { owner: confirm.account.owner },
    ...(days === undefined ? {} : { lasting_days: days }),
  };
}
