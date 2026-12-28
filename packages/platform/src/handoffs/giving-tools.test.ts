import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { SessionId } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import { type GivingDeps, givingTools } from "./giving-tools.ts";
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
    assistant: false,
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
    { store: { hand: never, answer: never }, agents: { listUsableAgents } },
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
  expect(await answered()).toContain("Say here, once");
  expect(await answered()).toContain("do not say it again");
  expect(asked.map(({ askerUserId }) => askerUserId)).toEqual([
    turn.asker?.userId ?? null,
    turn.asker?.userId ?? null,
  ]);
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
