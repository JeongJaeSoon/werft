// Test fixtures only: a session whose thread a person moves to a code channel,
// and which hands work to another agent from either place. The stores, the
// outbox, the checks it sends with and the pass over code channels are the
// real ones; Slack is a stand-in.
import { randomUUID } from "node:crypto";
import {
  type CodeChannelId,
  type HandoffId,
  type SessionId,
  scopesForRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import {
  ASK_GIVER_TOOL,
  callerFor,
  READ_HANDOFFS_TOOL,
  type SessionPlaceObserver,
} from "@werft-ai/platform";
import { slackCodeChannelStep } from "../slack/code-channels.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { wireOutboxReadChecks } from "../wiring/channel-reading.ts";
import {
  type createRowDelivery,
  drainSlackOutbox,
} from "../wiring/chat-slack.ts";
import { wireSlackChannelMembers } from "../wiring/slack-api.ts";
import {
  callTool,
  endLastTurn,
  handIn,
  handoffSessions,
  passOf,
  receiverSessionOf,
} from "./handoffs.ts";
import { threadHandoffs } from "./thread-handoffs.ts";
import { wokenTurnWorld } from "./woken-turns.ts";

export const ORIGIN = FOLLOW_UP_CHANNEL;
export const CODE = "C0CODE";
export const CONSOLE = "https://werft.example";
const SECOND = 1_000;

type RowDelivery = ReturnType<typeof createRowDelivery>;
export type Posted = {
  kind: string;
  channel: string;
  thread: string;
  /** The post it edits; null for a post of its own. */
  edits: string | null;
  text: string;
  link: string | undefined;
  blocks: unknown[];
};
export type CodeChannelHandoffs = Awaited<
  ReturnType<typeof codeChannelHandoffs>
>;

const PEOPLE = [
  { id: "U0ASKER", team_id: FOLLOW_UP_TEAM },
  { id: "U0MATE", team_id: FOLLOW_UP_TEAM },
  { id: "U0ELSE", team_id: FOLLOW_UP_TEAM },
  { id: "U0BOT", team_id: FOLLOW_UP_TEAM, is_bot: true },
  { id: "U0GUEST", team_id: FOLLOW_UP_TEAM, is_restricted: true },
  { id: "U0PARTNER", team_id: "T0PARTNER" },
];

export async function codeChannelHandoffs(
  client: Parameters<typeof wokenTurnWorld>[0],
  origin: "public_channel" | "private_channel",
) {
  const w = await wokenTurnWorld(client);
  const h = await threadHandoffs(w);
  const { workspaceId, agentId } = w.world;
  const receiver = await h.receiver();
  const sql = async <T>(text: string, ...values: unknown[]): Promise<T[]> =>
    (await w.client.query<T>(text, values)).rows;
  await sql(
    `UPDATE surface_bindings SET external_shared = false,
       external_shared_at = now(), surface_kind = $1`,
    origin,
  );
  await sql("UPDATE slack_apps SET bot_scopes = ARRAY['code_channels:manage']");
  const asker = callerFor(
    {
      kind: "user",
      id: w.person.userId,
      workspace_id: workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );

  /** Slack as it stands: who is in each channel, and what it was told to do. */
  const slack = {
    in: {
      [ORIGIN]: ["U0ASKER", "U0MATE", "U0BOT"],
      [CODE]: ["U0ASKER", "U0BOT"],
    } as Record<string, string[]>,
    up: true,
    /** The channels whose people it does not name now. */
    silentOn: [] as string[],
    archived: [] as string[],
    /** Whether it takes an edit of a line. */
    edits: true,
    /** What the api writes down as it asks who shares a session's channels. */
    heard: async (): Promise<unknown> => undefined,
  };
  const answer = async (input: string | URL, init?: RequestInit) => {
    if (!slack.up) return new Response(null, { status: 503 });
    const method = new URL(input).pathname.split("/").at(-1) ?? "";
    const sent = new URLSearchParams(String(init?.body ?? ""));
    if (method.toLowerCase().includes("archive")) {
      slack.archived.push(String(init?.body ?? ""));
    }
    const channel = sent.get("channel") ?? "";
    if (
      method === "conversations.members" &&
      slack.silentOn.includes(channel)
    ) {
      return new Response(null, { status: 503 });
    }
    if (method === "chat.postEphemeral") {
      const line = JSON.parse(String(init?.body));
      w.toldAlone.push({
        channelId: line.channel,
        userId: line.user,
        text: line.text,
      });
    }
    return Response.json({
      ok: true,
      user: PEOPLE.find(({ id }) => id === sent.get("user")),
      messages: [{ ts: sent.get("ts"), user: "U0ASKER", text: "Go on." }],
      members:
        method === "users.list"
          ? PEOPLE
          : (slack.in[sent.get("channel") ?? ""] ?? []),
    });
  };
  w.slackAnswers.fetch = answer as typeof fetch;
  const [app] = await sql<{ id: string }>(
    "SELECT id FROM slack_apps WHERE agent_id = $1",
    agentId,
  );
  await schema.createPostgresSecretStore(w.db, w.secretKey).put(
    {
      workspaceId,
      owner: { kind: "slack_app", id: app?.id ?? "" },
      purpose: "slack_bot_token",
    },
    randomUUID(),
  );
  const deps = {
    db: w.db,
    apiUrl: "http://slack.invalid/api/",
    fetch: answer as typeof fetch,
    appStore: {
      findForAgent: async () => ({ id: randomUUID() }),
    } as never,
    secrets: () => ({ get: async () => randomUUID() }) as unknown as never,
    logger: w.logger,
  };
  const { authorization } = wireAuthorization(deps);
  const sessions = handoffSessions(w.db, { authorization });
  // What was heard is fresh throughout: one that asks of old words alone hears
  // nothing new.
  const place: SessionPlaceObserver = {
    observe: async (_of, { staleOnly }) => {
      if (!staleOnly) await slack.heard();
    },
  };
  /** The api's pass over the handoffs. */
  const apiPass = () => passOf(w.db, sessions, [], place).runOnce();

  let sent = 0;
  /** One pass of the Slack role over the outbox; what it posted, in order. */
  async function pass(): Promise<Posted[]> {
    const posts: Posted[] = [];
    const send = async ({
      row,
      begin,
    }: Parameters<RowDelivery["direct"]>[0]) => {
      const began = await begin();
      if (began === false) return { kind: "lease_lost" as const };
      const edits = (began !== true && began?.progress?.ts) || null;
      if (edits !== null && !slack.edits) {
        return { kind: "failed" as const, code: "refused_here" };
      }
      sent += 1;
      posts.push({
        kind: row.kind,
        channel: row.channelId,
        thread: row.threadTs,
        edits,
        text: row.body.text,
        link: row.body.link_url,
        blocks: (row.body.blocks ?? []) as unknown[],
      });
      return { kind: "sent" as const, ref: edits ?? `950.${100_000 + sent}` };
    };
    const over = new AbortController();
    await drainSlackOutbox({
      outbox: schema.createPostgresSlackOutboxStore(w.db),
      slack: {} as never,
      botToken: async () => randomUUID(),
      delivery: {
        direct: send,
        notifiable: { notify: send },
        approvable: { requestDecision: send },
      } as unknown as RowDelivery,
      sharingOf: async () => "internal",
      members: wireSlackChannelMembers({
        ...deps,
        store: schema.createPostgresChannelMemberStore(w.db),
      }),
      ...wireOutboxReadChecks(deps, over.signal),
      handoffLines: schema.createPostgresHandoffLineStore(w.db),
      logger: w.logger,
      consoleOrigin: CONSOLE,
      batchSize: 30,
      leaseMs: 30_000,
      deadline: Date.now() + 20_000,
    });
    over.abort();
    return posts;
  }

  /** The pass once `ms` went by, and with it the wait between two edits. */
  async function after(ms: number): Promise<Posted[]> {
    await sql("DELETE FROM slack_outbox_rate_blocks");
    await sql(
      `UPDATE slack_outbox SET next_attempt_at = NULL,
         created_at = created_at - $1 * interval '1 millisecond'`,
      ms,
    );
    await sql(
      `UPDATE code_channels
       SET ended_at = ended_at - $1 * interval '1 millisecond'`,
      ms,
    );
    await sql(
      `UPDATE handoff_lines SET look_at = look_at - $1 * interval '1 millisecond',
         judged_at = judged_at - $1 * interval '1 millisecond'`,
      ms,
    );
    return pass();
  }

  /** Says who is in the channel now, as the event of a join or a leave does. */
  async function membersNow(channel: string, ids: string[]): Promise<void> {
    slack.in[channel] = ids;
    await schema
      .createPostgresChannelMemberStore(w.db)
      .forget(w.place.installationId, channel);
  }

  /** Where the session's last turn was asked, as its message's record has it. */
  const askedIn = (sessionId: SessionId, channel: string) =>
    sql(
      `UPDATE turns SET channel = 'slack', slack_message = $2::jsonb
       WHERE session_id = $1 AND sequence = (SELECT max(sequence) FROM turns
         WHERE session_id = $1)`,
      sessionId,
      JSON.stringify({
        team_id: FOLLOW_UP_TEAM,
        channel_id: channel,
        ts: w.nextTs(),
        thread_ts: null,
        permalink: null,
      }),
    );

  const store = schema.createPostgresCodeChannelStore(w.db);

  return {
    w,
    h,
    sql,
    slack,
    slackDeps: { ...deps, sessions, authorization },
    asker,
    receiver,
    pass,
    after,
    /** Past the longest time between two looks at work going on. */
    soon: () => after(31 * SECOND),
    membersNow,

    /** Work the person began in a thread of the channel. */
    async begun(): Promise<{ sessionId: SessionId; threadTs: string }> {
      const threadTs = w.nextTs();
      const { session_id } = await sessions.createSession(asker, {
        idempotencyKey: randomUUID(),
        body: { agent_id: agentId, message: "Get the numbers." },
      });
      const sessionId = session_id as SessionId;
      await sql(
        `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
           installation_id, surface_binding_id, surface_ref, channel_id,
           thread_id, opened_by_ts, agent_id, release_id, report_mode)
         SELECT gen_random_uuid(), $1::uuid, $1::text, s.id, $3, $4,
           $5 || ':' || $6, $5, $6, $6, $7, s.agent_release_id, 'progress'
         FROM sessions s WHERE s.id = $2`,
        workspaceId,
        sessionId,
        w.place.installationId,
        w.place.bindingId,
        ORIGIN,
        threadTs,
        agentId,
      );
      await sql(
        `UPDATE sessions SET parent_conversation_id = (
           SELECT id FROM conversations WHERE channel_id = $2) WHERE id = $1`,
        sessionId,
        ORIGIN,
      );
      await askedIn(sessionId, ORIGIN);
      return { sessionId, threadTs };
    },

    /** The person writes to the work, in either place. */
    async writes(sessionId: SessionId, channel: string): Promise<void> {
      await sessions.appendMessage(asker, sessionId, {
        idempotencyKey: randomUUID(),
        body: { message: "And the plan.", mode: "enqueue" },
      });
      await askedIn(sessionId, channel);
    },

    /** The person moves the work to the code channel, and is told so. */
    async moved(sessionId: SessionId): Promise<CodeChannelId> {
      const answer = await store.ask({
        sessionId,
        requestedBy: w.person.userId,
        slackUserId: "U0ASKER",
        locale: "en",
      });
      if (answer.outcome !== "asked") throw new Error(answer.outcome);
      const isPrivate = origin === "private_channel";
      await store.opened(answer.id, CODE);
      const done = await store.move(answer.id, {
        originPrivate: isPrivate,
        isPrivate,
      });
      if (done !== "moved") throw new Error(done);
      await store.told(answer.id);
      return answer.id;
    },

    /** The session's last turn hands the other agent work. */
    async hands(sessionId: SessionId, title = "The third quarter") {
      const [turn] = await sql<{ sequence: number }>(
        "SELECT max(sequence) AS sequence FROM turns WHERE session_id = $1",
        sessionId,
      );
      const id = await handIn(
        w.db,
        {
          workspaceId,
          giver: { agentId, releaseId: "" },
          receiver: { agentId: receiver, releaseId: "" },
          asker,
          giverSessionId: sessionId,
          sessions,
        },
        {
          title,
          giver: {
            at: "session",
            sessionId,
            turnSequence: turn?.sequence ?? 0,
          },
        },
      );
      await apiPass();
      return id;
    },

    /** The session's last turn ends, having said `text`, or nothing. */
    ends: (sessionId: SessionId, text: string | null) =>
      endLastTurn(w.db, sessionId, "completed", { result: text }),

    /** The other agent is done, and the giver's session is told. */
    async comesBack(id: HandoffId, result = "It came to 412.") {
      await endLastTurn(w.db, await receiverSessionOf(w.db, id), "completed", {
        result,
      });
      await apiPass();
    },

    /** The other agent asks the giver something, and its turn ends. */
    asks: (id: HandoffId, question: string) =>
      receiverSessionOf(w.db, id).then((at) =>
        callTool(w.db, { sessions }, at, ASK_GIVER_TOOL, { question })
          .then(() => endLastTurn(w.db, at, "completed"))
          .then(apiPass),
      ),

    /** What the session's running turn reads of what it handed on. */
    reads: (sessionId: SessionId, id?: HandoffId) =>
      callTool(
        w.db,
        { sessions, place },
        sessionId,
        READ_HANDOFFS_TOOL,
        id === undefined ? {} : { handoff_id: id },
      ).then(({ text }) => text),

    apiPass,

    /** The Slack role's pass over the code channels, a while later. */
    async channels(): Promise<void> {
      await sql(
        "UPDATE code_channels SET next_attempt_at = now() - interval '1 second'",
      );
      await slackCodeChannelStep(
        {
          ...deps,
          secretKey: w.secretKey,
          outbox: schema.createPostgresSlackOutboxStore(w.db),
          botToken: async () => randomUUID(),
          consoleOrigin: CONSOLE,
          leaseMs: 30_000,
        },
        { limit: 10, deadline: Date.now() + 20_000 },
      );
    },

    /** The work closed, as a link whose thread owes nothing more does. */
    closes: (sessionId: SessionId) =>
      sql(
        `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
         WHERE session_id = $1 AND closed_at IS NULL`,
        sessionId,
      ),

    /** Whether the web opens the session for the person now. */
    async opens(sessionId: SessionId): Promise<boolean> {
      const { outcome } = await authorization.authorize({
        subject: asker.subject,
        action: "session.read",
        resource: { kind: "session", id: sessionId, owner_scope: workspaceId },
        request_id: randomUUID(),
      });
      return outcome === "allow";
    },

    lines: () =>
      sql<{ id: string; live: boolean; shown: string[]; version: number }>(
        "SELECT id, live, shown, version FROM handoff_lines ORDER BY created_at",
      ),

    close: () => w.client.close(),
  };
}
