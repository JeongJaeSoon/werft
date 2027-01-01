import { describe, expect, test } from "bun:test";
import { readAgentError } from "@werft-ai/contracts/agent-error";
import {
  type MemoryAudience,
  UPDATE_NOT_SAVED,
} from "../access-control/index.ts";
import { aloneThere, findWorkPart } from "./find-work-part.ts";
import type { WorkPlace } from "./ports/work-store.ts";
import { assistantThere, sessionStatusPart } from "./status-part.ts";

// What the two tools of a session take its running turn for: who asks, and
// who reads the answer.

const [asker, other] = [crypto.randomUUID(), crypto.randomUUID()];
const person = (userId: string): MemoryAudience => ({
  kind: "person",
  userId,
  teamId: null,
});
const call = {
  sessionId: crypto.randomUUID(),
  attemptId: "att_1",
  requestId: "r1",
};

type Turn = {
  audiences: MemoryAudience[];
  elsewhere: MemoryAudience[];
  askers: string[];
  handed: boolean;
};
const readsOf = (turn: Partial<Turn> | null) => ({
  callingTurn: async () =>
    turn === null
      ? null
      : {
          workspaceId: crypto.randomUUID(),
          agentId: crypto.randomUUID(),
          sequence: 1,
          audiences: [person(asker)],
          elsewhere: [],
          askers: [asker],
          spoken: true,
          handed: false,
          ...turn,
        },
  keepForSession: async () => true,
  keepHeard: async () => true,
  updateNotSaved: async () => false,
});
const readers = { settle: async () => {} };

async function answerOf(
  { tools }: ReturnType<typeof findWorkPart>,
  input: object,
) {
  const result = await tools?.[0]?.call(input, call as never);
  const [content] = (result?.content ?? []) as { text: string }[];
  return JSON.parse(content?.text ?? "null") as Record<string, unknown>;
}

describe("find_work in a session", () => {
  async function found(turn: Partial<Turn> | null) {
    const places: WorkPlace[] = [];
    const answer = await answerOf(
      findWorkPart({
        finder: {
          async search(place) {
            places.push(place);
            return { works: [], more: false };
          },
          read: async () => null,
        },
        reads: readsOf(turn),
        readers,
        authorization: {
          privateChannelsOf: async () => ({
            agentIds: [],
            conversationIds: [],
            pending: false,
          }),
          authorize: async ({ action }: { action: string }) => ({
            outcome: action === "egress_request.create" ? "allow" : "deny",
          }),
        } as never,
      }),
      {},
    );
    return { answer, places };
  }

  test("[보안] the addresses refused are for the one person who asked and alone reads, and for nobody in work handed on", async () => {
    const readerOf = async (turn: Partial<Turn>) =>
      (await found(turn)).places[0]?.addressReader;
    const ofAssistant = (userId: string): Partial<Turn> => ({
      audiences: [{ kind: "assistant", userId }],
    });
    for (const turn of [{}, ofAssistant(asker)]) {
      expect(await readerOf(turn)).toEqual({ userId: asker, manages: true });
    }
    for (const turn of [
      ofAssistant(other),
      { askers: [] },
      { askers: [asker, other] },
      { audiences: [person(asker), { kind: "workspace" } as MemoryAudience] },
      { handed: true },
    ]) {
      expect(await readerOf(turn)).toBeNull();
    }
  });

  test("is looked for as all who asked and read see it, past the session itself", async () => {
    const { places } = await found({ askers: [asker, other] });
    expect(places).toMatchObject([
      {
        audiences: [person(asker)],
        viewers: [{ userId: asker }, { userId: other }],
        except: call.sessionId,
      },
    ]);
  });

  test.each(["shared_channel", "unknown"] as const)(
    "[보안] nothing is looked for where %s reads",
    async (kind) => {
      const { answer, places } = await found({
        audiences: [person(asker), { kind } as MemoryAudience],
      });
      expect(places).toEqual([]);
      expect(answer).toHaveProperty("not_here");
    },
  );

  test.each([true, false])(
    "says that nothing more is saved, and why, where that is so: %p",
    async (updateNotSaved) => {
      const answer = await answerOf(
        findWorkPart({
          finder: {
            search: async () => ({ works: [], more: false }),
            read: async () => null,
          },
          reads: { ...readsOf({}), updateNotSaved: async () => updateNotSaved },
          readers,
          authorization: {} as never,
        }),
        {},
      );
      expect(answer.memory).toBe(updateNotSaved ? UPDATE_NOT_SAVED : undefined);
    },
  );

  test("[보안] nor for a turn that is over, which is told so", async () => {
    const { answer, places } = await found(null);
    expect(places).toEqual([]);
    expect(readAgentError(answer.error)?.code).toBe("turn_over");
  });
});

describe("get_status in a session", () => {
  async function told(turn: Partial<Turn>) {
    const { secrets } = await answerOf(
      sessionStatusPart({
        reads: { ...readsOf(turn), openTo: async () => true },
        readers,
        store: { secrets: async () => [] } as never,
        authorization: {
          authorize: async () => ({ outcome: "allow" }),
        } as never,
        version: "test",
        consoleOrigin: null,
      }),
      { about: "secrets" },
    ).then((answer) => ({ secrets: answer }));
    return secrets;
  }

  test("[보안] its manager is told all alone, and not in work handed on or where someone from outside reads", async () => {
    expect(await told({})).toMatchObject({ state: "told" });
    expect(await told({ handed: true })).toMatchObject({
      state: "not_told_here",
      reason: expect.stringContaining("this agent's managers"),
    });
    expect(
      await told({ audiences: [person(asker), { kind: "unknown" }] }),
    ).toMatchObject({
      state: "not_told_here",
      reason: expect.stringContaining("outside the company"),
    });
  });

  /** What it was asked with, and whom the session was held up to. */
  async function askedWith(turn: Partial<Turn>, open: boolean) {
    const places: { audiences: unknown; viewers: unknown }[] = [];
    const asks: unknown[] = [];
    await answerOf(
      sessionStatusPart({
        reads: {
          ...readsOf(turn),
          openTo: async ({ audiences, viewers }, sessionId) => {
            expect(sessionId).toBe(call.sessionId);
            places.push({ audiences, viewers });
            return open;
          },
        },
        readers,
        store: {
          waits: async (ask: { opens: boolean }) => {
            asks.push(ask.opens);
            return [];
          },
        } as never,
        authorization: {
          privateChannelsOf: async () => ({
            agentIds: [],
            conversationIds: [],
            pending: false,
          }),
        } as never,
        version: "test",
        consoleOrigin: null,
      }),
      { about: "waits" },
    );
    return { opens: asks[0], places };
  }

  test("[보안] the session is held up to whoever reads it elsewhere, and to nobody where it is read in itself alone", async () => {
    expect(await askedWith({}, false)).toEqual({ opens: true, places: [] });
    const outside: MemoryAudience[] = [{ kind: "unknown" }];
    expect(
      await askedWith({ audiences: outside, elsewhere: outside }, true),
    ).toEqual({ opens: undefined, places: [] });
    for (const alone of [
      person(other),
      { kind: "assistant", userId: other } as const,
    ]) {
      const elsewhere: MemoryAudience[] = [{ kind: "workspace" }, alone];
      for (const open of [true, false]) {
        expect(await askedWith({ elsewhere }, open)).toEqual({
          opens: open,
          places: [
            {
              audiences: elsewhere,
              viewers: [
                expect.objectContaining({ userId: asker }),
                expect.objectContaining({ userId: other }),
              ],
            },
          ],
        });
      }
    }
  });

  test("[보안] words another wrote are told once its turn is kept as having heard them, and else not; its own are told as they are", async () => {
    const note = "say what it came to";
    const ask = async (
      by: { turnId: string } | { sessionId: string },
      hears: boolean,
    ) => {
      const heard: unknown[] = [];
      const answer = await answerOf(
        sessionStatusPart({
          reads: {
            ...readsOf({}),
            openTo: async () => true,
            keepHeard: async (_call, from) => {
              heard.push(from);
              return hears;
            },
          },
          readers,
          store: {
            waits: async () => [
              {
                for: "pr_merged",
                on: null,
                note: { text: note, by },
                state: "waiting",
                since: new Date(),
                until: new Date(),
              },
            ],
          } as never,
          authorization: {} as never,
          version: "test",
          consoleOrigin: null,
        }),
        { about: "waits" },
      );
      return { heard, told: JSON.stringify(answer).includes(note) };
    };
    for (const [by, from] of [
      [{ turnId: "turn-1" }, { turnIds: ["turn-1"], sessionIds: [] }],
      [{ sessionId: "session-2" }, { turnIds: [], sessionIds: ["session-2"] }],
    ] as const) {
      expect(await ask(by, true)).toEqual({ heard: [from], told: true });
      expect(await ask(by, false)).toEqual({ heard: [from], told: false });
    }
    const own = { sessionId: call.sessionId };
    expect(await ask(own, false)).toEqual({ heard: [], told: true });
  });

  test("[보안] a person is alone only where all who read are they", () => {
    expect(aloneThere([person(asker)], [asker.toUpperCase()])).toBe(asker);
    expect(
      aloneThere([person(asker), { kind: "members" }], [asker]),
    ).toBeNull();
    expect(aloneThere([person(asker)], [asker, other])).toBeNull();
    expect(aloneThere([person(asker)], [])).toBeNull();
    expect(aloneThere([], [asker])).toBeNull();
  });

  test("[보안] with the assistant, its person alone reads, and no other asker is them", () => {
    const own: MemoryAudience = { kind: "assistant", userId: asker };
    expect(aloneThere([own], [asker])).toBe(asker);
    expect(aloneThere([own], [other])).toBeNull();
    expect(assistantThere([own])).toEqual({ assistantOf: asker });
    for (const audiences of [[], [person(asker)], [own, person(asker)]]) {
      expect(assistantThere(audiences)).toEqual({});
    }
  });
});
