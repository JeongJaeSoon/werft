import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import type { StartChannelQuestion } from "./ports/session-start-channels.ts";
import { channelNameGate } from "./session-start-channel-reads.ts";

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
