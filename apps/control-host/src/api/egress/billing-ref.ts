import { z } from "zod";

/**
 * A proxy's word that it reads who a grant's use is charged to from the
 * grant's `billing_ref` alone and hands that back as given; one from before
 * says nothing and is answered and heard in the id fields.
 */
export const BILLING_REF = "billing-ref";

/**
 * Whether a proxy that says `billing-ref` is granted in that shape. While
 * off, every grant is in the id fields, as from an API before the word, and
 * refs are only heard: an API pod from before cannot read one, and refuses
 * the reports and ledger opens that hand it back. Turned on by the next
 * release's enabling change, once every API pod of an older release is out.
 */
export const GRANT_BILLING_REF = false;

const MAX_REF_CHARS = 1024;

// A session's attempt, one achievement judgment, or a conversation call.
const chargedSchema = z.union([
  z.object({ session_id: z.string(), attempt_id: z.string() }).strict(),
  z.object({ judgment_id: z.string() }).strict(),
  z.object({ conversation_call_id: z.string() }).strict(),
]);
type Charged = z.infer<typeof chargedSchema>;

const CHARGED_FIELDS = [
  "session_id",
  "attempt_id",
  "judgment_id",
  "conversation_call_id",
];

function refOf(charged: Charged): string {
  return Buffer.from(JSON.stringify(charged), "utf8").toString("base64url");
}

function chargedOf(ref: unknown): Charged | null {
  if (typeof ref !== "string" || ref.length > MAX_REF_CHARS) return null;
  try {
    return chargedSchema.parse(
      JSON.parse(Buffer.from(ref, "base64url").toString("utf8")),
    );
  } catch {
    return null;
  }
}

/**
 * A grant as a proxy that keeps to `billing-ref` reads it. Its id fields
 * become a ref it hands back and fields for its log lines, and what it did
 * by the kind of id is said outright: `ledger`, its billed calls are opened
 * in the exchange ledger; `reserved_call`, it is one call reserved when its
 * token was issued; `purpose`, the one route it is for. Anything that is no
 * grant is left as it is.
 */
export function withBillingRef(outcome: unknown): unknown {
  if (
    typeof outcome !== "object" ||
    outcome === null ||
    outcome instanceof Response
  ) {
    return outcome;
  }
  const { session_id, attempt_id, judgment_id, conversation_call_id, ...rest } =
    outcome as Record<string, unknown>;
  const ids = { session_id, attempt_id, judgment_id, conversation_call_id };
  const charged = chargedSchema.safeParse(
    Object.fromEntries(
      Object.entries(ids).filter(([, value]) => value !== undefined),
    ),
  );
  if (!charged.success) return outcome;
  const reserved = "conversation_call_id" in charged.data;
  return {
    ...rest,
    billing_ref: refOf(charged.data),
    log_fields: charged.data,
    ...(reserved ? { reserved_call: true, purpose: "provider" } : {}),
    ...(reserved ? {} : { ledger: true }),
    ...("judgment_id" in charged.data ? { purpose: "judgment" } : {}),
  };
}

/**
 * A usage report or an exchange request with its `billing_ref` read back
 * into the id fields it stands for, so both are judged as one shape. A ref
 * that cannot be read, or one beside id fields, is left for the schema to
 * refuse.
 */
export function withChargedIds(body: unknown): unknown {
  if (typeof body !== "object" || body === null || !("billing_ref" in body)) {
    return body;
  }
  const { billing_ref, ...rest } = body as Record<string, unknown>;
  const charged = chargedOf(billing_ref);
  if (charged === null || CHARGED_FIELDS.some((field) => field in rest)) {
    return body;
  }
  return { ...rest, ...charged };
}
