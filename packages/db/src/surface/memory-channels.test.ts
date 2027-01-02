import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { UserId, WorkspaceId } from "@werft-ai/contracts";
import type { Caller, MemoryFileReader } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemoryFileStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memoryFileShownOn } from "../sessions/receipt-memory.ts";
import { oldMemoryScene, said } from "../testing/old-memory.ts";
import { idOf, joinTeam, person } from "../testing/people.ts";
import {
  cancelAgentPosts,
  cancelWorkspacePosts,
  stopChannelWork,
} from "./channel-stop.ts";
import { closeWaitingOf } from "./gone-bindings.ts";
import { closeSlackApp } from "./slack-app-close.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const everyone = { kind: "everyone" } as const;
const FIRST = "C0FIRST";
const SECOND = "C0SECOND";

let client: PGlite;
let db: Database;
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterEach(() => client.close());

async function scene() {
  const s = await oldMemoryScene(client, db);
  const store = createPostgresMemoryFileStore(db, "disabled");
  const admin = await person(db, s.workspaceId, "owner");
  const channel = (channelId: string) =>
    s.channel(channelId, { kind: "channel", slackTeamId: "T1", channelId });
  const as = (
    who: Caller,
    manages: boolean,
    ...privateChannels: string[]
  ): MemoryFileReader => ({
    principal: who,
    manages,
    userId: idOf(who) as UserId,
    workspaceId: s.workspaceId as WorkspaceId,
    agentId: s.agentId as never,
    viewer: {
      userId: idOf(who),
      apiKeyId: null,
      agentIds: [s.agentId],
      privateChannels,
    },
  });
  const mover = as(admin, true, await channel(FIRST), await channel(SECOND));
  const moved = async (id: string, to: object = everyone) => {
    const files = [{ document_id: id, revision: 1 }];
    const answer = await store.move(mover, to as never, files as never);
    expect(answer?.files.map(({ refused }) => refused)).toEqual([null]);
    return {
      receipt: answer?.files[0]?.receipt_id as string,
      told: answer?.notices.map(({ told }) => told),
    };
  };
  const back = async (receipt: string) => {
    const answer = await store.moveBack(mover, [receipt as never]);
    expect(answer.files.map(({ refused }) => refused)).toEqual([null]);
    return answer.notices.map(({ told }) => told);
  };
  return { ...s, store, admin, as, mover, moved, back };
}
type Scene = Awaited<ReturnType<typeof scene>>;

/** What the receipts of the moves so far keep, `told/off`, oldest first. */
const counts = async () => {
  const { rows } = await client.query<{ result: Record<string, unknown> }>(
    "SELECT result FROM receipts WHERE operation LIKE 'move_memory_file%' ORDER BY created_at, id",
  );
  return rows.map(({ result }) =>
    result.told_channels === undefined
      ? null
      : `${result.told_channels}/${result.posting_off_channels}`,
  );
};
const lines = async () =>
  (
    await client.query<{ status: string }>(
      "SELECT status FROM slack_outbox ORDER BY seq",
    )
  ).rows.map(({ status }) => status);

const STOPS = {
  channel: (s: Scene) =>
    client.query(
      "UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(), emergency_stopped_by = $1, emergency_stop_reason = 'x' WHERE external_surface_id = $2",
      [idOf(s.admin), FIRST],
    ),
  agent: (s: Scene) =>
    client.query(
      "UPDATE agents SET status = 'paused', emergency_stopped_at = now(), emergency_stopped_by = $1, emergency_stop_reason = 'x'",
      [idOf(s.admin)],
    ),
  workspace: () =>
    client.query(
      "UPDATE workspaces SET settings = jsonb_set(settings, '{kill_switch}', 'true')",
    ),
};

describe("a channel that is told of moved memory", () => {
  test.each(Object.entries(STOPS))(
    "while an emergency stop holds (%s) is told nothing, and the window, the answers and the receipts say so",
    async (_of, stop) => {
      const s = await scene();
      const file = await s.file("a.md", {
        by: await s.session(),
        from: [said(FIRST)],
      });
      const texts = async () =>
        (
          await s.store.preview(s.mover, [file] as never, async () => true)
        ).destinations.flatMap(({ kind, notices }) =>
          kind === "everyone" ? notices.map(({ text }) => text) : [],
        );
      expect(await texts()).toEqual([expect.any(String)]);
      await stop(s);
      expect(await texts()).toEqual([null]);
      const { receipt, told } = await s.moved(file);
      expect(told).toEqual([false]);
      expect(await s.back(receipt)).toEqual([false]);
      expect(await counts()).toEqual(["0/0", "0/0"]);
      expect(await lines()).toEqual([]);
    },
  );

  test("is told while another channel alone is stopped", async () => {
    const s = await scene();
    await STOPS.channel(s);
    const file = await s.file("a.md", {
      by: await s.session(),
      from: [said(FIRST), said(SECOND)],
    });
    expect((await s.moved(file)).told?.sort()).toEqual([false, true]);
    expect(await counts()).toEqual(["1/0"]);
    expect(await lines()).toEqual(["pending"]);
  });

  const inTx = <T>(run: (tx: Database) => Promise<T>) =>
    db.transaction((tx) => run(tx as unknown as Database));
  const installation = async () =>
    (await client.query<{ id: string }>("SELECT id FROM slack_installations"))
      .rows[0]?.id as string;
  test.each<[string, string[], (s: Scene) => Promise<unknown>]>([
    [
      "a stop of the channel",
      ["1/0", "0/0"],
      async (s) => {
        const installationId = await installation();
        await inTx((tx) =>
          stopChannelWork(
            tx,
            {
              workspaceId: s.workspaceId,
              agentId: s.agentId,
              installationId,
              channelId: FIRST,
              installationIds: [installationId],
            } as never,
            { now: new Date(), attempt: 0, principal: s.admin },
          ),
        );
      },
    ],
    [
      "a stop of the agent",
      ["0/0", "0/0"],
      (s) => inTx((tx) => cancelAgentPosts(tx, s.agentId)),
    ],
    [
      "a stop of the workspace",
      ["0/0", "0/0"],
      (s) => inTx((tx) => cancelWorkspacePosts(tx, s.workspaceId)),
    ],
    [
      "a stop met as the line is sent",
      ["0/0", "0/0"],
      async (s) => {
        const outbox = createPostgresSlackOutboxStore(db);
        const claimed = await outbox.claim({ limit: 5, leaseMs: 60_000 });
        expect(claimed).toHaveLength(3);
        await STOPS.agent(s);
        for (const row of claimed) {
          expect(await outbox.beginSend(row as never)).toBe(false);
        }
      },
    ],
    [
      "a stop found by the pass that closes what goes nowhere",
      ["0/0", "0/0"],
      async (s) => {
        await STOPS.agent(s);
        const closed =
          await createPostgresSlackOutboxStore(db).closeUnaddressed();
        expect(Object.keys(closed[0] ?? {}).sort()).toEqual([
          "channelId",
          "id",
          "kind",
        ]);
      },
    ],
    [
      "the delete of the Slack app",
      ["0/0", "0/0"],
      async (s) => {
        const { rows } = await client.query<{ id: string }>(
          "SELECT id FROM slack_apps",
        );
        await inTx((tx) =>
          closeSlackApp(tx, {
            workspaceId: s.workspaceId,
            slackAppId: rows[0]?.id as string,
            appId: "A0APP",
            agentId: s.agentId,
            closedBy: null,
          }),
        );
      },
    ],
    [
      "a channel an owner gave up",
      ["1/0", "0/0"],
      async () => {
        const installationId = await installation();
        await closeWaitingOf(db, { installationId, channelId: FIRST });
      },
    ],
  ])(
    "is taken off what the receipts count as told when its line is closed unsent: %s",
    async (_way, left, close) => {
      const s = await scene();
      const by = await s.session();
      const both = await s.file("both.md", {
        by,
        from: [said(FIRST), said(SECOND)],
      });
      const one = await s.file("one.md", { by, from: [said(FIRST)] });
      await s.moved(both);
      await s.moved(one);
      expect(await counts()).toEqual(["2/0", "1/0"]);
      await close(s);
      expect(await counts()).toEqual(left);
    },
  );
});

test("that a file was in no folder is answered by who reads all it is from, wherever it is now", async () => {
  const s = await scene();
  const by = await s.session();
  const learned = await s.file("a.md", { by, from: [said(FIRST)] });
  const open = await s.file("open.md", { by });
  const outside = await person(db, s.workspaceId, "owner");
  const plain = await person(db, s.workspaceId, "member");
  await joinTeam(db, s.admin, s.team, plain);
  const [first, second] = s.mover.viewer.privateChannels ?? [];
  const knows = async (reader: MemoryFileReader, documentId: string) => {
    const read = memoryFileShownOn(db);
    const named = { documentId, folderIds: [] };
    expect((await read(reader as never, named)).folderIds).toEqual(new Set());
    const asked = await read(reader as never, { ...named, folderIds: [null] });
    return asked.folderIds.has(null);
  };
  const inside = s.as(s.admin, true, first as string);
  const others = [
    s.as(outside, true),
    s.as(outside, true, second as string),
    s.as(plain, false),
  ];
  await s.moved(learned);
  expect(await knows(inside, learned)).toBe(true);
  for (const reader of others) {
    expect(await knows(reader, learned)).toBe(false);
  }
  expect(await knows(s.as(outside, true), open)).toBe(true);
});
