import { expect, test } from "bun:test";
import type {
  SurfaceOutboxBody,
  SurfaceOutboxClaim,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";

// A row may carry a line for the company's members alone. Who reads the
// channel is asked as the row is sent, and never holds the row back.

type Deps = Parameters<typeof drainSlackOutbox>[0];
type Outsiders = Awaited<ReturnType<NonNullable<Deps["outsidersIn"]>>>;

const row = (
  id: string,
  body: SurfaceOutboxBody,
  channelId = "C0ROOM",
): SurfaceOutboxClaim => ({
  id,
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "install-1",
  kind: "failure_notice",
  channelId,
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body,
  dedupeKey: id,
});

const PLAIN = { text: "Paused.", locale: "en" } as const;
const NAMED = { ...PLAIN, for_members: "Paused by Kim." };

async function drain(
  batches: SurfaceOutboxClaim[][],
  over: Partial<
    Pick<
      Deps,
      | "sharingOf"
      | "outsidersIn"
      | "readByMembersOnly"
      | "readersUntold"
      | "membersWaitMs"
    >
  > = {},
) {
  const posted: SurfaceOutboxBody[] = [];
  const asked: string[] = [];
  const left = [...batches];
  const send = async (input: Parameters<RowDelivery["direct"]>[0]) => {
    posted.push(input.row.body);
    return { kind: "sent" as const, ref: "1700000000.000200" };
  };
  const none = async () => [];
  const outbox = {
    advanceAnswered: async () => 0,
    unpostedInstructions: none,
    unmirroredInputs: none,
    unansweredTurns: none,
    afterTurnReplies: none,
    unpromptedRequests: none,
    expireSending: none,
    closeFinishedLinks: async () => 0,
    closeUnaddressed: none,
    closeOverdueHeld: async () => 0,
    untoldUncertain: none,
    claim: async () => left.shift() ?? [],
    beginSend: async () => true,
    settle: async () => true,
  } as unknown as SurfaceOutboxStore;
  const { outsidersIn = async () => "absent" as const, ...rest } = over;
  const drained = await drainSlackOutbox({
    outbox,
    slack: {} as Deps["slack"],
    botToken: async () => "bot",
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () => "internal",
    readByMembersOnly: async () => true,
    ...rest,
    outsidersIn: (channel) => {
      asked.push(channel.channelId);
      return outsidersIn(channel);
    },
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 30_000,
  });
  return { posted, asked, drained };
}

const texts = (sent: { posted: SurfaceOutboxBody[] }) =>
  sent.posted.map((body) => body.text);
const never = () => new Promise<Outsiders>(() => {});

test("the line for members goes out where they alone read the channel, under the answer it belongs to", async () => {
  const sent = await drain([
    [
      row("notice", NAMED),
      row("plain", { text: "Nothing to add." }),
      row("answer", {
        text: "done\n\nSome addresses were blocked.",
        tail: "Some addresses were blocked.",
        for_members: "Blocked: `db.internal:5432`.",
      }),
    ],
  ]);
  expect(sent.posted).toEqual([
    { text: "Paused by Kim.", locale: "en" },
    { text: "Nothing to add." },
    {
      text: "done\n\nBlocked: `db.internal:5432`.",
      tail: "Blocked: `db.internal:5432`.",
    },
  ]);
});

test("[보안] it does not wherever anyone else reads the channel, or that is not known", async () => {
  const cases: Record<string, Parameters<typeof drain>[1]> = {
    "an outsider is there": { outsidersIn: async () => "present" },
    "who is there is not known": { outsidersIn: async () => "unknown" },
    "Slack could not be asked": {
      outsidersIn: async () => {
        throw new Error("no answer");
      },
    },
    "another organization shares it": { sharingOf: async () => "external" },
    "its sharing is not known": { sharingOf: async () => null },
    "the stored list is not of members alone": {
      readByMembersOnly: async () => false,
    },
  };
  for (const [name, over] of Object.entries(cases)) {
    const sent = await drain([[row("notice", NAMED)]], over);
    expect({ name, texts: texts(sent), sent: sent.drained.sent }).toEqual({
      name,
      texts: ["Paused."],
      sent: 1,
    });
  }
});

test("a row with no such line asks nothing", async () => {
  const sent = await drain([[row("notice", PLAIN)]], { outsidersIn: never });
  expect(sent.asked).toEqual([]);
  expect(texts(sent)).toEqual(["Paused."]);
});

test("the rows of one channel ask once, and every channel of a batch is asked before the first is sent", async () => {
  let asking = 0;
  const together = Promise.withResolvers<Outsiders>();
  const sent = await drain(
    [
      [
        row("a1", NAMED, "C0A"),
        row("a2", NAMED, "C0A"),
        row("b1", NAMED, "C0B"),
      ],
    ],
    {
      outsidersIn: () => {
        asking += 1;
        if (asking === 2) together.resolve("absent");
        return together.promise;
      },
    },
  );
  expect(sent.asked).toEqual(["C0A", "C0B"]);
  expect(texts(sent)).toEqual([
    "Paused by Kim.",
    "Paused by Kim.",
    "Paused by Kim.",
  ]);
});

test("where no answer comes the rows go out on time, in order and without the line, and the channel is not asked about again for a while", async () => {
  const readersUntold = new Map([["install-1/C0LONGAGO", 0]]);
  const outsidersIn: Deps["outsidersIn"] = ({ channelId }) =>
    channelId === "C0ROOM" ? never() : Promise.resolve("absent");
  const began = Date.now();
  const sent = await drain(
    [
      [
        row("1", NAMED),
        row("2", { ...PLAIN, text: "Next." }),
        row("3", { ...NAMED, text: "Ended." }),
        row("4", NAMED, "C0KNOWN"),
      ],
      [row("5", { ...PLAIN, text: "Last.", for_members: "Last, by Kim." })],
    ],
    { outsidersIn, readersUntold, membersWaitMs: 20 },
  );
  expect(texts(sent)).toEqual([
    "Paused.",
    "Next.",
    "Ended.",
    "Paused by Kim.",
    "Last.",
  ]);
  // One short wait for the one channel that never answered.
  expect(Date.now() - began).toBeLessThan(2_000);
  expect(sent.asked).toEqual(["C0ROOM", "C0KNOWN"]);
  expect([...readersUntold.keys()]).toEqual(["install-1/C0ROOM"]);

  const nextPass = await drain([[row("6", NAMED)]], { readersUntold });
  expect(nextPass.asked).toEqual([]);
  expect(texts(nextPass)).toEqual(["Paused."]);
  // The time over, it is asked again.
  for (const key of readersUntold.keys()) readersUntold.set(key, Date.now());
  const later = await drain([[row("7", NAMED)]], { readersUntold });
  expect(texts(later)).toEqual(["Paused by Kim."]);
});
