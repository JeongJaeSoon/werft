import type { ReceiptOperation, ReceiptRead } from "@werft-ai/contracts";

// A receipt names channels, sessions and conversations by id. Who reads the
// receipt is told those ids only as the screens tell them: a private channel's
// to who is in it, a session's or a conversation's to who sees it.

/** The `result` fields that hold a channel's id, or a list of them. */
function channelFieldsOf({ operation, target_ref: target }: ReceiptRead) {
  if (operation === "set_team_managing_channel") return ["from", "to"];
  return "resource" in target &&
    ["surface_binding", "routine"].includes(target.resource.kind)
    ? ["channel_id", "channel_ids_before", "channel_ids_after"]
    : [];
}

const PLACE_FIELDS = [
  ["session_id", "session.read", "session"],
  ["conversation_id", "conversation.view", "conversation"],
] as const;
const WITH_PLACES: ReadonlySet<string> = new Set<ReceiptOperation>([
  "cancel_follow_up",
  "cancel_wait",
  "turn_on_wait",
  "resolve_unknown_budget",
  "adjust_unknown_budget",
]);

export async function withPlacesSeen(
  receipt: ReceiptRead,
  reader: {
    allows(
      action: (typeof PLACE_FIELDS)[number][1],
      on: { kind: (typeof PLACE_FIELDS)[number][2]; id: string },
    ): Promise<boolean>;
    /** Of these channels, those the reader is told of. */
    channels(ids: readonly string[]): Promise<ReadonlySet<string>>;
  },
): Promise<ReceiptRead> {
  const { result } = receipt;
  if (typeof result !== "object" || result === null) return receipt;
  const shown: Record<string, unknown> = { ...result };
  const fields = channelFieldsOf(receipt);
  const named = fields
    .flatMap((field) => shown[field] ?? [])
    .filter((id) => typeof id === "string");
  const told = new Set<unknown>(
    named.length === 0 ? [] : await reader.channels(named),
  );
  for (const field of fields) {
    const value = shown[field];
    if (Array.isArray(value)) {
      shown[field] = value.filter((id) => told.has(id));
    } else if (typeof value === "string" && !told.has(value)) {
      shown[field] = null;
    }
  }
  if (WITH_PLACES.has(receipt.operation)) {
    for (const [field, action, kind] of PLACE_FIELDS) {
      const id = shown[field];
      if (
        typeof id === "string" &&
        !(await reader.allows(action, { kind, id }))
      ) {
        shown[field] = null;
      }
    }
  }
  return { ...receipt, result: shown };
}
