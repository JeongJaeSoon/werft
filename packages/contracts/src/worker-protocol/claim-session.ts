import { z } from "zod";
import { userLocaleSchema } from "../access-control/auth.ts";

/**
 * `details.reason_code` of the claim's 404 to a worker started ahead of any
 * session that was given none yet: it keeps asking, where any other worker
 * told there is no session gives up and exits.
 */
export const WAITS_FOR_SESSION_REASON = "waits_for_session";

// A capability for one of the egress proxy's credential routes,
// never an upstream credential: the proxy asks the gateway what it stands
// for on every request and injects the provider key or repository
// credential itself. It lives exactly as long as the attempt's session
// credential and authorizes nothing on the gateway.
export const egressTokenAuthSchema = z
  .object({ kind: z.literal("egress_token"), token: z.string().min(1) })
  .strict();

// Who the session acts for: its owner partition (`AuthorizationContext.
// owner_scope`), copied from the session row. The worker hashes it into the
// checkpoint fingerprint, which is what keeps two partitions on one
// shared provider endpoint from resuming each other's checkpoints. It is an
// identifier, never a credential, and it names a partition rather than the
// caller of the moment so another member of the same partition can resume.
export const claimPrincipalSchema = z
  .object({ owner_scope: z.string().min(1) })
  .strict();

export type ClaimPrincipal = z.infer<typeof claimPrincipalSchema>;

export const sessionEnvironmentSchema = z.array(
  z.strictObject({
    name: z.string(),
    value: z.string(),
    source: z.enum(["repository_file", "api_connection"]),
  }),
);

/**
 * What the engine tells a person who wants their conversation hidden: the
 * words to ask with, in this one language, sent with a `mention` of the agent
 * where Slack puts no other post to it (a channel), and the console's button
 * when the console has a `page` of the conversation.
 */
export const hideAskSchema = z
  .object({ locale: userLocaleSchema, page: z.boolean(), mention: z.boolean() })
  .strict();
export type HideAsk = z.infer<typeof hideAskSchema>;

/** Top-level fields of the claim; an older worker drops those it lacks. */
export const claimSessionShape = {
  session_environment: sessionEnvironmentSchema.optional(),
  // Absent from an older API.
  hide_ask: hideAskSchema.optional(),
};
