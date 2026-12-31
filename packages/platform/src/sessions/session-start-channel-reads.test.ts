import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { type Caller, callerFor } from "../access-control/policy.ts";
import type { StartChannelQuestion } from "./ports/session-start-channels.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";
import {
  channelNameGate,
  conversationChannels,
  startChannelReads,
} from "./session-start-channel-reads.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const PERSON = crypto.randomUUID();

function gate() {
  const asked: StartChannelQuestion[] = [];
  const names = channelNameGate({
    async named(question) {
      asked.push(question);
      if (question.channelId === "CDOWN") throw new Error("Slack is away");
      return question.channelId === "CTOLD"
        ? { name: "told", is_private: true }
        : { name: null, is_private: true };
    },
    botName: async () => null,
  });
  return { names, asked };
}

const scopes = [...scopesForRole("owner")];

describe("whose channel names a caller is told", () => {
  test("those the namer names to the person; one it withholds or cannot say is left out", async () => {
    const { names, asked } = gate();
    const person = callerFor(
      {
        kind: "user",
        id: PERSON,
        workspace_id: WORKSPACE,
        role: "owner",
        scopes,
      },
      { kind: "web" },
      "r",
    );
    const told = await names(person, AGENT, ["CDOWN", "CHELD", "CTOLD"]);
    expect([...told]).toEqual(["CTOLD"]);
    expect(asked[2]).toEqual({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: "CTOLD",
      viewerUserId: PERSON,
    });
  });

  test("[보안] a key asks as no one, whoever made it", async () => {
    const { names, asked } = gate();
    const key = callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes,
      },
      { kind: "api" },
      "r",
      { creatorId: PERSON },
    );
    await names(key, AGENT, ["CTOLD"]);
    expect(asked.map(({ viewerUserId }) => viewerUserId)).toEqual([null]);
  });

  test("given a time to wait, a channel Slack has not named by then is not known, and the rest are", async () => {
    const channels = conversationChannels({
      named: ({ channelId }) =>
        channelId === "CSLOW"
          ? new Promise(() => {})
          : Promise.resolve({ name: "told", is_private: false }),
      botName: async () => null,
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes,
      },
      { kind: "api" },
      "r",
    );
    const places = ["CSLOW", "CTOLD"].map((channelId) => ({
      agentId: AGENT,
      channelId,
    }));
    expect(await channels(key, places, 20)).toEqual([
      null,
      { name: "told", is_private: false },
    ]);
  });
});

describe("what a person wrote in Slack, as the reader of a turn sees it", () => {
  const { shownTurnsOf } = startChannelReads({
    // As Slack's namer answers: a private channel's name for its member alone.
    async named({ channelId, viewerUserId }) {
      if (channelId === "C0OPEN") return { name: "general", is_private: false };
      return viewerUserId === PERSON
        ? { name: "hiring", is_private: true }
        : { name: null, is_private: true };
    },
    botName: async () => null,
    personName: async ({ userId }) => (userId === "U0KNOWN" ? "Mina" : null),
  });
  const RAW =
    "<@U0KNOWN> and <@U0GONE>: <#C0OPEN|> then <#C0PRIVATE|hiring>, <https://example.com/a|the plan>";
  const personOf = (id: string) =>
    callerFor(
      { kind: "user", id, workspace_id: WORKSPACE, role: "owner", scopes },
      { kind: "web" },
      "r",
    );
  const read = async (caller: Caller, turn: Partial<TurnRecord>) => {
    const [shown] = await shownTurnsOf(caller, [
      {
        message: RAW,
        person_message: "<#C0PRIVATE|hiring>",
        brief: { goal: "Read <#C0PRIVATE|hiring>", done_when: null },
        agentId: AGENT,
        ...turn,
      } as TurnRecord,
    ]);
    return shown;
  };
  const place = {
    channel: "slack",
    slackPlace: { agentId: AGENT, channelId: "C0OPEN" },
  } as const;
  // A Slack message run again: its turn names no message of its own there.
  const runAgain = { channel: "slack", slackPlace: null } as const;
  // Any other turn, which may quote what was written in Slack.
  const quoting = { channel: "web", slackPlace: null } as const;

  test("names people, channels and links; its private channel's member reads its name", async () => {
    for (const turn of [place, runAgain]) {
      const shown = await read(personOf(PERSON), turn);
      expect(shown).toMatchObject({
        message:
          "@Mina and <@U0GONE>: #general then #hiring, the plan (https://example.com/a)",
        person_message: "#hiring",
        brief: { goal: "Read #hiring", done_when: null },
      });
      expect(shown).not.toHaveProperty("agentId");
    }
  });

  const key = callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes,
    },
    { kind: "api" },
    "r",
    { creatorId: PERSON },
  );
  test.each([
    ["someone outside the channel", personOf(crypto.randomUUID())],
    ["a key, whoever made it", key],
  ])(
    "[보안] a private channel's name is told to its members alone, in whatever turn it stands: %s",
    async (_, caller) => {
      for (const turn of [place, runAgain, quoting, { agentId: null }]) {
        const shown = await read(caller, turn);
        expect(shown).toMatchObject({
          message: expect.stringContaining("<#C0PRIVATE>"),
          person_message: "<#C0PRIVATE>",
          brief: { goal: "Read <#C0PRIVATE>" },
        });
        expect(JSON.stringify(shown)).not.toContain("hiring");
      }
    },
  );

  test("leaves all else of what was not written in Slack as it is", async () => {
    expect(await read(personOf(PERSON), quoting)).toMatchObject({
      message:
        "<@U0KNOWN> and <@U0GONE>: <#C0OPEN> then <#C0PRIVATE>, <https://example.com/a|the plan>",
    });
  });
});
