import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  HandoffId,
  ListUsableAgentsResponse,
  SessionId,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type GivingDeps,
  givingTools,
  type ShownHandoff,
} from "./giving-tools.ts";
import type { GivingTurn } from "./ports/handoff-calls.ts";

const turn: GivingTurn = {
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  giver: {
    at: "session",
    sessionId: randomUUID() as SessionId,
    turnSequence: 1,
  },
  facts: {
    handed: false,
    assistantTalk: false,
    begunByPerson: true,
    personLinked: true,
    wokenBy: "person",
    place: "other",
    readers: "company",
    readsOpen: true,
  },
  asker: { userId: randomUUID(), auth: null },
  personWroteAt: new Date(),
  toldChannels: null,
};

const listing = (error: Error) => {
  const never = async (): Promise<never> => {
    throw new Error("nothing is written");
  };
  const listUsableAgents: GivingDeps["agents"]["listUsableAgents"] =
    async () => {
      throw error;
    };
  return givingTools(
    {
      store: { hand: never, split: never, answer: never },
      agents: { listUsableAgents },
    },
    {
      turnOf: async () => turn,
      givenBy: async () => null,
      requestIdOf: () => randomUUID(),
    },
  ).listAgents.call({}, null);
};

test("an answer goes by the person whose turn it is, and a turn of another's is told once to say who is waited for", async () => {
  const asked: Parameters<GivingDeps["store"]["answer"]>[1][] = [];
  let first = true;
  const { answer } = givingTools(
    {
      store: {
        hand: async () => {
          throw new Error("nothing is handed on");
        },
        split: async () => {
          throw new Error("nothing is split");
        },
        answer: async (_id, by) => {
          asked.push(by);
          const outcome = { outcome: "not_asker", first } as const;
          first = false;
          return outcome;
        },
      },
      agents: {
        listUsableAgents: async () => {
          throw new Error("no agent is looked for");
        },
      },
    },
    {
      turnOf: async () => turn,
      givenBy: async () => null,
      requestIdOf: () => randomUUID(),
    },
  );
  const answered = async () =>
    JSON.stringify(
      await answer.call({ handoff_id: randomUUID(), answer: "Net." }, null),
    );
  expect(await answered()).not.toContain("said here before");
  expect(await answered()).toContain("said here before");
  expect(asked.map(({ askerUserId }) => askerUserId)).toEqual([
    turn.asker?.userId ?? null,
    turn.asker?.userId ?? null,
  ]);
});

test("the agents to hand work to and the work handed on are told twenty at a time, and the rest is read on", async () => {
  const agents = Array.from({ length: 21 }, (_, index) => ({
    id: randomUUID(),
    name: `Agent ${index}`,
    description: null,
  }));
  const given = agents.map(
    ({ name }): ShownHandoff => ({
      id: randomUUID() as HandoffId,
      title: null,
      receiverAgentName: name,
      state: "working",
      endReason: null,
      cutOff: null,
      unconfirmed: false,
      titleSources: null,
      toldChannels: null,
      word: null,
    }),
  );
  const never = async (): Promise<never> => {
    throw new Error("nothing is written");
  };
  const { listAgents, readHandoffs } = givingTools(
    {
      store: { hand: never, split: never, answer: never },
      agents: {
        listUsableAgents: async () =>
          ({ items: agents }) as unknown as ListUsableAgentsResponse,
      },
    },
    {
      turnOf: async () => turn,
      givenBy: async () => given,
      requestIdOf: () => randomUUID(),
    },
  );
  for (const [tool, ids] of [
    [listAgents, agents.map(({ id }) => id)],
    [readHandoffs, given.map(({ id }) => id as string)],
  ] as const) {
    const read = async (args: Record<string, unknown>) =>
      JSON.stringify(await tool.call(args, null));
    const toldIn = (text: string) => ids.filter((id) => text.includes(id));
    const first = await read({});
    expect(toldIn(first)).toEqual(ids.slice(0, 20));
    expect(first).toContain(`\`next\` ${ids[19]}`);
    const rest = await read({ next: ids[19] });
    expect(toldIn(rest)).toEqual(ids.slice(20));
    expect(rest).not.toContain("There are more");
  }
});

test("only the policy's refusal is told as one: a fault is no word on what the person may do", async () => {
  expect(
    await listing(new SessionServiceError("FORBIDDEN", "not here")),
  ).toMatchObject({ isError: true });
  for (const fault of [
    new SessionServiceError("BACKEND_UNAVAILABLE", "the database is away"),
    new Error("the connection was lost"),
  ]) {
    await expect(listing(fault)).rejects.toBe(fault);
  }
});
