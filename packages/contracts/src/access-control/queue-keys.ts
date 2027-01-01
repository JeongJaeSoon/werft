import { z } from "zod";
import { requesterAuthSchema } from "./turn-requester.ts";

/**
 * Whose share of the execution slots a turn counts against. Not
 * `sessions.owner_id` or `api_keys.owner_id`, which name a principal of the
 * installation's partition. Stored as text with no CHECK: a release in the
 * support window writes the same column.
 */
export const queueOwnerKeySchema = z
  .string()
  .regex(/^(user|agent|key|session):[0-9a-zA-Z-]{1,64}$/)
  .brand<"QueueOwnerKey">();
export type QueueOwnerKey = z.infer<typeof queueOwnerKeySchema>;

/** Which of its owner's lines a turn waits in: chat, one API key, one routine. */
export const queueSourceKeySchema = z
  .string()
  .regex(/^(chat|key:[0-9a-f-]{36}|routine:[0-9a-zA-Z-]{1,64})$/)
  .brand<"QueueSourceKey">();
export type QueueSourceKey = z.infer<typeof queueSourceKeySchema>;

export type QueueKeys = { owner: QueueOwnerKey; source: QueueSourceKey };

const CHAT = queueSourceKeySchema.parse("chat");

const ownerKey = (text: string): QueueOwnerKey | null => {
  const parsed = queueOwnerKeySchema.safeParse(text);
  return parsed.success ? parsed.data : null;
};
const keySource = (apiKeyId: string | null): QueueSourceKey | null => {
  const parsed = queueSourceKeySchema.safeParse(`key:${apiKeyId}`);
  return apiKeyId !== null && parsed.success ? parsed.data : null;
};

/**
 * The one place a turn's owner and source are made, from what the turn
 * stores of who asked. What no person and no agent key asked for (an
 * operator key, a Slack bot, a call with no login) is the session's agent's;
 * with no agent, a key is an owner of its own, and with no key either, the
 * session is. A routine's run is its agent's, in the routine's line. A
 * requester it cannot read is its session's own, never an error: the input
 * is still taken.
 */
export function queueKeysOf(input: {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
  sessionId: string;
  sessionAgentId: string | null;
}): QueueKeys {
  const own: QueueKeys = {
    owner: queueOwnerKeySchema.parse(`session:${input.sessionId}`),
    source: CHAT,
  };
  // Read before the credential: whatever a later release stores there, a
  // routine's run stays its agent's.
  if (input.requesterKind === "routine") {
    const source = queueSourceKeySchema.safeParse(
      `routine:${input.requesterId}`,
    );
    const owner =
      input.sessionAgentId === null
        ? null
        : ownerKey(`agent:${input.sessionAgentId}`);
    return input.requesterId !== null && source.success && owner !== null
      ? { owner, source: source.data }
      : own;
  }
  const auth =
    input.requesterAuth === null || input.requesterAuth === undefined
      ? null
      : requesterAuthSchema.safeParse(input.requesterAuth);
  if (auth !== null && !auth.success) return own;
  const credential = auth?.data ?? null;
  const agentsOr = (fallback: QueueOwnerKey | null) =>
    (input.sessionAgentId === null
      ? null
      : ownerKey(`agent:${input.sessionAgentId}`)) ??
    fallback ??
    own.owner;
  const id = input.requesterId;
  switch (input.requesterKind) {
    case "user": {
      const owner = ownerKey(`user:${id}`);
      if (id === null || owner === null) return own;
      if (credential?.method !== "personal_key") return { owner, source: CHAT };
      const source = keySource(credential.api_key_id);
      return source === null ? own : { owner, source };
    }
    case "api_key": {
      const source = keySource(id);
      if (source === null) return own;
      if (credential?.method === "agent_key") {
        const owner = ownerKey(`agent:${credential.agent_id}`);
        return owner === null ? own : { owner, source };
      }
      if (credential?.method === "service_key") {
        return { owner: agentsOr(ownerKey(`key:${id}`)), source };
      }
      return own;
    }
    case "slack_bot":
      return { owner: agentsOr(null), source: CHAT };
    case "agent": {
      // A push follow-up is the work of the turn that asked for the push, and
      // what a comment on GitHub asked for a person waits on.
      if (
        (credential?.method === "push_decision" ||
          credential?.method === "github_mention") &&
        credential.root
      ) {
        return queueKeysOf({
          requesterKind: credential.root.requester_kind,
          requesterId: credential.root.requester_id,
          requesterAuth: credential.root.requester_auth,
          sessionId: input.sessionId,
          sessionAgentId: input.sessionAgentId,
        });
      }
      // A turn a wait woke is the agent's own, not its root's: it stands in
      // the agent's line, after the work a person waits on.
      const owner = id === null ? null : ownerKey(`agent:${id}`);
      if (owner === null) return own;
      // A person's routine is a line of its own there, as a channel's is.
      return credential?.method === "person_routine"
        ? {
            owner,
            source: queueSourceKeySchema.parse(
              `routine:${credential.routine_id}`,
            ),
          }
        : { owner, source: CHAT };
    }
    case null:
      return credential?.method === "unauthenticated"
        ? { owner: agentsOr(null), source: CHAT }
        : own;
    default:
      return own;
  }
}
