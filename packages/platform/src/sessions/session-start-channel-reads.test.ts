import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import type { StartChannelQuestion } from "./ports/session-start-channels.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";
import {
  channelNameGate,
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

const scopes = [...scopesForRole("admin")];

describe("whose channel names a caller is told", () => {
  test("those the namer names to the person; one it withholds or cannot say is left out", async () => {
    const { names, asked } = gate();
    const person = callerFor(
      {
        kind: "user",
        id: PERSON,
        workspace_id: WORKSPACE,
        role: "admin",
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
  const read = async (id: string, slackPlace: TurnRecord["slackPlace"]) => {
    const [turn] = await shownTurnsOf(
      callerFor(
        { kind: "user", id, workspace_id: WORKSPACE, role: "admin", scopes },
        { kind: "web" },
        "r",
      ),
      [
        {
          message: RAW,
          person_message: "<#C0PRIVATE|hiring>",
          brief: { goal: "Read <#C0PRIVATE|hiring>", done_when: null },
          slackPlace,
        } as TurnRecord,
      ],
    );
    return turn;
  };
  const place = { agentId: AGENT, channelId: "C0OPEN" };

  test("names people, channels and links; its private channel's member reads its name", async () => {
    expect(await read(PERSON, place)).toMatchObject({
      message:
        "@Mina and <@U0GONE>: #general then #hiring, the plan (https://example.com/a)",
      person_message: "#hiring",
      brief: { goal: "Read #hiring", done_when: null },
    });
  });

  test("[보안] someone outside the private channel gets its id, not the name Slack wrote beside it", async () => {
    const turn = await read(crypto.randomUUID(), place);
    expect(turn).toMatchObject({
      person_message: "<#C0PRIVATE>",
      brief: { goal: "Read <#C0PRIVATE>" },
    });
    expect(JSON.stringify(turn)).not.toContain("hiring");
  });

  test("leaves what was not written in Slack as it is", async () => {
    expect(await read(PERSON, null)).toMatchObject({ message: RAW });
  });
});
