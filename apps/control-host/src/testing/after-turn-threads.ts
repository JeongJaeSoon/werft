import { afterAll, beforeAll, beforeEach } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import { createPostgresSlackOutboxStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { drizzle } from "drizzle-orm/pglite";
import {
  type createRowDelivery,
  drainSlackOutbox,
} from "../wiring/chat-slack.ts";

type RowDelivery = ReturnType<typeof createRowDelivery>;

export const WORKSPACE = crypto.randomUUID();
export const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
export const PERSON = crypto.randomUUID();
export const BINDINGS = {
  C0WORK: crypto.randomUUID(),
  D0PERSON: crypto.randomUUID(),
};
type Place = keyof typeof BINDINGS;

export type Work = {
  session: string;
  link: string;
  place: Place;
  thread: string;
};

export const attemptOf = (at: Work, sequence: number) =>
  `att-${at.link}-${sequence}`;
export const said = (text: string) => ["assistant", { text }] as const;
export const inThread = (at: Work, ...texts: string[]) =>
  texts.map((text) => `${at.place}:${at.thread} ${text}`);

/**
 * Slack threads an agent works from, over one stored outbox for the calling
 * file, `open`ed once, and the pass the slack role runs. Each test starts with
 * none.
 */
export function afterTurnThreads(open: () => Promise<PGlite>) {
  let client: PGlite;
  let db: Database;
  let threads = 0;
  let sentAt = 0;
  /** Whether Slack takes a send, and what the passes warned of. */
  const slack = { answers: true, warned: [] as string[] };

  beforeAll(async () => {
    client = await open();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    slack.answers = true;
    slack.warned = [];
    // A pass reads the threads of every workspace there is.
    await client.exec(
      `SET session_replication_role = replica;
       TRUNCATE workspaces, users CASCADE;
       SET session_replication_role = DEFAULT`,
    );
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'after', 'after')",
      [WORKSPACE],
    );
    await fixtureAgent(db, {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: await fixtureTeam(db, WORKSPACE),
      slug: "after",
      name: "After",
    });
    // Only the rows the outbox reads; their foreign keys are not under test.
    await client.exec("SET session_replication_role = replica");
    // Answers when called: a thread that picks no report mode has `progress`.
    await client.query(
      "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
      [AGENT],
    );
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Kim')",
      [PERSON, `${PERSON}@example.invalid`],
    );
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         client_id, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'created', 'A0AFTER', 'A0AFTER.c',
         'https://example.invalid/slack/callback')`,
      [APP, WORKSPACE, AGENT],
    );
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
         bot_user_id, status, verified_at)
       VALUES ($1, $2, 'A0AFTER', 'T0AFTER', 'U0BOT', 'verified', now())`,
      [INSTALL, WORKSPACE],
    );
    // The row that covers every DM names none.
    for (const [place, kind, channel] of [
      ["C0WORK", "public_channel", "C0WORK"],
      ["D0PERSON", "dm", null],
    ] as const) {
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
           installation_id, external_surface_id, surface_kind, status,
           membership, external_shared, external_shared_at, mode,
           ceiling_actions, ceiling_disclosure)
         VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'ready', 'joined', false,
           now(), 'on', '{}', 'full')`,
        [BINDINGS[place], WORKSPACE, AGENT, INSTALL, channel, kind],
      );
    }
  }, 60_000);

  /** A session and its thread, opened an hour ago. */
  async function work(
    mode: string | null = null,
    place: Place = "C0WORK",
  ): Promise<Work> {
    const [session, link] = [crypto.randomUUID(), crypto.randomUUID()];
    threads += 1;
    const thread = `900.${String(threads).padStart(6, "0")}`;
    await client.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
         agent_release_id, created_by_user_id)
       VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1', $3)`,
      [session, WORKSPACE, PERSON],
    );
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
         installation_id, surface_binding_id, surface_ref, channel_id,
         thread_id, opened_by_ts, agent_id, release_id, report_mode, created_at)
       VALUES ($1, $2::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $8, $9, 'rel-1',
         $10, now() - interval '1 hour')`,
      [
        link,
        WORKSPACE,
        session,
        INSTALL,
        BINDINGS[place],
        `${place}:${thread}`,
        place,
        thread,
        AGENT,
        mode,
      ],
    );
    return { session, link, place, thread };
  }

  /** What the session's engine wrote of turn `sequence`, in order. */
  async function write(
    at: Work,
    sequence: number,
    events: readonly (readonly [string, Record<string, unknown>])[],
    neutral: Record<string, unknown> | null,
  ) {
    for (const [type, payload] of events) {
      await client.query(
        `INSERT INTO events (session_id, type, payload, neutral, turn_id,
           attempt_id, source_sequence)
         SELECT $1, $2, $3::jsonb, $4::jsonb, t.id, t.attempt_id,
           (SELECT coalesce(max(e.source_sequence), 0) + 1 FROM events e
            WHERE e.attempt_id = t.attempt_id)
         FROM turns t WHERE t.session_id = $1 AND t.sequence = $5`,
        [
          at.session,
          type,
          JSON.stringify(payload),
          neutral === null ? null : JSON.stringify(neutral),
          sequence,
        ],
      );
    }
  }

  /** A turn asked in the thread; one that completed said `answer`. */
  async function turn(
    at: Work,
    sequence: number,
    status: string,
    answer = `answer ${sequence}`,
  ) {
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id,
         actor_id, sources, created_at)
       VALUES ($1, $2, 'run it', $3, $4, $5, $6::jsonb,
         now() - interval '1 minute')`,
      [
        at.session,
        sequence,
        status,
        attemptOf(at, sequence),
        PERSON,
        JSON.stringify({
          direct: [{ team_id: "T0AFTER", channel_id: at.place, ts: at.thread }],
          inherited: [],
        }),
      ],
    );
    if (status === "completed") {
      await write(at, sequence, [said(answer), ["result", {}]], null);
    }
  }

  /** What the engine said on its own after turn `sequence` ended. */
  const sayAfter = (
    at: Work,
    sequence: number,
    ...events: (readonly [string, Record<string, unknown>])[]
  ) => write(at, sequence, [...events, ["result", {}]], { after_turn: true });

  /** All a pass writes: one that changes none of it leaves the next as it was. */
  const written = async () =>
    (
      await client.query(
        `SELECT (SELECT string_agg(o::text, ';' ORDER BY o.id) FROM slack_outbox o) AS outbox,
           (SELECT string_agg(l::text, ';' ORDER BY l.id) FROM session_links l) AS links`,
      )
    ).rows;

  /** Passes of the slack role until one changes nothing; the answers that went. */
  async function passes(outbox = createPostgresSlackOutboxStore(db)) {
    const posted: string[] = [];
    const send = async ({
      row,
      begin,
    }: Parameters<RowDelivery["direct"]>[0]) => {
      if ((await begin()) === false) return { kind: "lease_lost" as const };
      if (!slack.answers) {
        return {
          kind: "retry" as const,
          code: "http_503",
          retryAfterMs: 60_000,
        };
      }
      if (row.kind === "input_notice") posted.push(`card ${row.threadTs}`);
      if (row.kind === "reply") {
        posted.push(
          `${row.channelId}:${row.threadTs} ${row.body.text.split("\n\n").at(-1)}`,
        );
      }
      sentAt += 1;
      return { kind: "sent" as const, ref: `950.${100_000 + sentAt}` };
    };
    let before = await written();
    for (let pass = 0; pass < 4; pass += 1) {
      await drainSlackOutbox({
        outbox,
        slack: { updateMessage: async () => {} } as unknown as Parameters<
          typeof drainSlackOutbox
        >[0]["slack"],
        botToken: async () => crypto.randomUUID(),
        delivery: {
          direct: send,
          notifiable: { notify: send },
          approvable: { requestDecision: send },
        } as unknown as RowDelivery,
        sharingOf: async () => "internal",
        logger: {
          info: () => {},
          warn: (line) => {
            if (line.startsWith("Slack follow-up")) slack.warned.push(line);
          },
        },
        consoleOrigin: "https://werft.example",
        batchSize: 30,
        leaseMs: 30_000,
        closeLinks: true,
        deadline: Date.now() + 20_000,
      });
      const after = await written();
      if (Bun.deepEquals(after, before)) break;
      before = after;
    }
    return posted;
  }

  return {
    slack,
    store: () => createPostgresSlackOutboxStore(db),
    db: () => db,
    query: <Row>(text: string, values: unknown[] = []) =>
      client.query<Row>(text, values),
    exec: (text: string) => client.exec(text),
    work,
    turn,
    write,
    sayAfter,
    passes,
  };
}
