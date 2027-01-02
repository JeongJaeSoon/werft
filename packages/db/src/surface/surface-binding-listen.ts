import { randomUUID } from "node:crypto";
import {
  type BindingListen,
  type ConversationTurnId,
  listenChangedText,
  listenUndoneText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type Principal,
  type SurfaceOutboxBody,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { lockAgentToChange } from "../agents/index.ts";
import { dropUnlistenedBuffer } from "../conversations/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents, slackOutbox, surfaceBindings } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { taskProposalDedupeKey } from "./conversation-proposals.ts";
import {
  bindingColumns,
  channelOf,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

/** The key of the line telling a thread its channel was set to mentions only. */
export const listenChangeKey = (bindingId: string, changedAt: Date) =>
  `listen_change:${bindingId}:${changedAt.getTime()}`;

export type ListenPress =
  /** The second button of a proposal's post. */
  | { kind: "mention_only"; proposalId: string }
  /** [Undo] on the line a change left. */
  | { kind: "undo"; bindingId: string };

export type ListenChangeInput = {
  workspaceId: string;
  agentId: string;
  /** Where the press was: the post's channel and its ts. */
  channelId: string;
  messageTs: string;
  /** The presser, as the policy decided them. */
  principal: Principal;
  slackUserId: string;
  locale: UserLocale;
  press: ListenPress;
};

export type ListenChangeResult =
  | { outcome: "changed" }
  /** The line's row says who undid it; its post's redraw shows that. */
  | { outcome: "undone" }
  /** The channel does not suggest first already; nothing was written. */
  | { outcome: "already" }
  | { outcome: "shared" }
  /** The presser lost the right to manage the agent's channels. */
  | { outcome: "refused" }
  /** The agent is gone. */
  | { outcome: "over" }
  | { outcome: "unbound" }
  /** The setting is no longer what the line's own change left. */
  | { outcome: "elsewhere" }
  | { outcome: "unavailable" };

type Thread = { ts: string; installationId: string; slackAppId: string };

// The binding of the pressed post, locked, when every id the press names is
// one the stored rows agree on: the agent, the workspace, the channel and,
// for a proposal, the ts its post went up at. `unbound` when no binding of the
// agent's is ready in the channel; null for a press that names another post.
async function pressedBinding(tx: Database, input: ListenChangeInput) {
  const { press, workspaceId, agentId, channelId } = input;
  const place = and(
    eq(surfaceBindings.workspaceId, workspaceId),
    eq(surfaceBindings.agentId, agentId),
    eq(surfaceBindings.externalSurfaceId, channelId),
    eq(surfaceBindings.status, "ready"),
    isNull(surfaceBindings.revokedAt),
  );
  if (press.kind === "undo") {
    const [binding] = await tx
      .select(bindingColumns)
      .from(surfaceBindings)
      .where(and(eq(surfaceBindings.id, press.bindingId), place))
      .for("update");
    return binding === undefined ? "unbound" : { binding, thread: null };
  }
  const [proposal] = rowsOf<{ turn_id: ConversationTurnId }>(
    await tx.execute(sql`
      SELECT turn_id FROM task_proposals
      WHERE id = ${press.proposalId}::uuid
        AND workspace_id = ${workspaceId}::uuid
        AND agent_id = ${agentId}::uuid`),
  );
  if (proposal === undefined) return null;
  const [post] = rowsOf<{
    thread_ts: string;
    installation_id: string;
    slack_app_id: string;
  }>(
    await tx.execute(sql`
      SELECT thread_ts, installation_id, slack_app_id FROM slack_outbox
      WHERE dedupe_key = ${taskProposalDedupeKey(proposal.turn_id)}
        AND kind = 'task_proposal' AND status = 'sent'
        AND workspace_id = ${workspaceId}::uuid
        AND agent_id = ${agentId}::uuid
        AND channel_id = ${channelId} AND slack_ts = ${input.messageTs}`),
  );
  if (post === undefined) return null;
  const [binding] = await tx
    .select(bindingColumns)
    .from(surfaceBindings)
    .where(and(channelOf(post.installation_id, channelId), place))
    .for("update");
  const thread: Thread = {
    ts: post.thread_ts,
    installationId: post.installation_id,
    slackAppId: post.slack_app_id,
  };
  return binding === undefined ? "unbound" : { binding, thread };
}

/**
 * What a press of a proposal's "only answer when mentioned" button, or of
 * [Undo] on the line it left, does to the channel's `listen`: `free` to
 * `mention` and back, in one transaction. The presser's right to manage the
 * agent's channels is read again under the agent's lock, as the console's
 * save reads it; the press changes only the channel its own post is in.
 * A change stamps who, when and where, writes the binding's receipt, and
 * going to `mention` drops what was held for judgment and queues the line
 * that tells the thread. Asking for what the channel has writes nothing.
 */
export function changeBindingListen(
  db: Database,
  input: ListenChangeInput,
): Promise<ListenChangeResult> {
  return db.transaction(async (tx): Promise<ListenChangeResult> => {
    const userId = input.principal.actor?.userId;
    if (!userId) return { outcome: "refused" };
    const locked = await lockAgentToChange(tx, input, input.agentId);
    if ("outcome" in locked) {
      return locked.outcome === "not_found"
        ? { outcome: "over" }
        : { outcome: "refused" };
    }
    const pressed = await pressedBinding(tx, input);
    if (pressed === null) return { outcome: "unavailable" };
    if (pressed === "unbound") return { outcome: "unbound" };
    const { binding, thread } = pressed;
    if (thread !== null) {
      if (binding.listen !== "free") return { outcome: "already" };
      const at = await setListen(tx, input, userId, binding, "mention");
      await dropUnlistenedBuffer(tx, {
        agentId: input.agentId,
        channelId: input.channelId,
      });
      await queueMentionOnlyLine(tx, input, binding.id, at, thread);
      return { outcome: "changed" };
    }
    if (binding.listen !== "mention") return { outcome: "already" };
    // Only the line its own change left: its key names the change.
    const { listenChangedAt, listenChangedVia } = binding;
    if (listenChangedAt === null || listenChangedVia !== "slack") {
      return { outcome: "elsewhere" };
    }
    const [line] = rowsOf<{ id: string; body: SurfaceOutboxBody }>(
      await tx.execute(sql`
        SELECT id, body FROM slack_outbox
        WHERE dedupe_key = ${listenChangeKey(binding.id, listenChangedAt)}
          AND kind = 'listen_change' AND status = 'sent'
          AND workspace_id = ${input.workspaceId}::uuid
          AND agent_id = ${input.agentId}::uuid
          AND channel_id = ${input.channelId}
          AND slack_ts = ${input.messageTs}`),
    );
    if (line === undefined) return { outcome: "elsewhere" };
    if (binding.externalShared) return { outcome: "shared" };
    await setListen(tx, input, userId, binding, "free");
    const [agent] = await tx
      .select({ speaksFirst: agents.proactiveEnabled })
      .from(agents)
      .where(eq(agents.id, input.agentId));
    const body: SurfaceOutboxBody = {
      ...line.body,
      over: listenUndoneText(line.body.locale ?? input.locale, {
        person: `<@${input.slackUserId}>`,
        agentOff: agent?.speaksFirst !== true,
      }),
      mention_user_ids: [
        ...(line.body.mention_user_ids ?? []),
        input.slackUserId,
      ],
    };
    await tx
      .update(slackOutbox)
      .set({ body })
      .where(eq(slackOutbox.id, line.id));
    await wakeSlack(tx, "outbox");
    return { outcome: "undone" };
  });
}

// Writes the new `listen` with who, when and where, and the binding's
// receipt; returns the time written, which names the change.
async function setListen(
  tx: Database,
  input: ListenChangeInput,
  userId: string,
  binding: { id: string; listen: BindingListen },
  to: BindingListen,
): Promise<Date> {
  const at = await dbNow(tx);
  await tx
    .update(surfaceBindings)
    .set({
      listen: to,
      listenChangedAt: at,
      listenChangedBy: userId,
      listenChangedVia: "slack",
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, binding.id));
  const [after] = await tx
    .select(bindingColumns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, binding.id));
  if (!after) throw new Error(`surface binding ${binding.id} vanished`);
  await writeReceipt(
    tx,
    input.principal,
    recordOf(after),
    "set_surface_binding",
    { listen_change: { before: binding.listen, after: to, via: "slack" } },
  );
  return at;
}

// The line in the proposal's thread: who set the channel to mentions only,
// and the bot to mention to be answered as before.
async function queueMentionOnlyLine(
  tx: Database,
  input: ListenChangeInput,
  bindingId: string,
  at: Date,
  thread: Thread,
): Promise<void> {
  const [installation] = rowsOf<{ bot_user_id: string }>(
    await tx.execute(sql`
      SELECT bot_user_id FROM slack_installations
      WHERE id = ${thread.installationId}::uuid`),
  );
  if (installation === undefined) throw new Error("the install vanished");
  const bot = installation.bot_user_id;
  await tx.insert(slackOutbox).values({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    slackAppId: thread.slackAppId,
    installationId: thread.installationId,
    ...surfaceOutboxSaid({
      kind: "listen_change",
      body: {
        tells: "listenChanged",
        text: listenChangedText(input.locale, {
          person: `<@${input.slackUserId}>`,
          bot: `<@${bot}>`,
        }),
        locale: input.locale,
        under_stop: "goes",
        mention_user_ids: [input.slackUserId, bot],
        binding_id: bindingId,
      },
    }),
    channelId: input.channelId,
    threadTs: thread.ts,
    slackUserId: null,
    sessionId: null,
    sessionLinkId: null,
    dedupeKey: listenChangeKey(bindingId, at),
  });
  await wakeSlack(tx, "outbox");
}
