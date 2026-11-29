import { describe, expect, test } from "bun:test";
import type { SurfaceInboundClaim } from "@werft-ai/platform";
import { createSlackSessionHandler } from "./slack-session-handler.ts";

const WENT_ON = "went on past the event's parse";

// Every dependency records what it was asked and throws: an event read as a
// message reaches one, a dropped event none.
function handlerOf() {
  const asked: string[] = [];
  const warned: { message: string; fields: Record<string, unknown> }[] = [];
  const dependency = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method) => () => {
          asked.push(`${name}.${String(method)}`);
          throw new Error(WENT_ON);
        },
      },
    );
  const deps = new Proxy(
    {
      logger: {
        info() {},
        warn(message: string, fields: Record<string, unknown>) {
          warned.push({ message, fields });
        },
      },
    } as Record<string, unknown>,
    {
      get: (target, name) =>
        name in target ? target[name as string] : dependency(String(name)),
    },
  );
  const handler = createSlackSessionHandler(deps as never);
  const receive = (event: Record<string, unknown>) =>
    handler({
      id: "row-1",
      eventId: "Ev1",
      appId: "A1",
      teamId: "T1",
      agentId: "agent",
      workspaceId: "ws",
      slackAppId: "sa",
      payload: { event },
    } as unknown as SurfaceInboundClaim);
  return { receive, asked, warned };
}

const REPLY = {
  type: "message",
  channel: "C1",
  ts: "1795962866.000001",
  thread_ts: "1795962865.000001",
  user: "U1",
  text: "sounds good",
  channel_type: "channel",
};

describe("a Slack message whose place is in no form Slack gives", () => {
  test.each([
    ["ts", { ts: "1795962866" }, "1795962866"],
    ["thread_ts", { thread_ts: "1795962865.x" }, "1795962865.x"],
    ["channel", { channel: "C1/../C2" }, "C1/../C2"],
  ])(
    "with its %s so is dropped, starting and continuing no session, and said in the log without the value",
    async (field, change, value) => {
      const { receive, asked, warned } = handlerOf();
      expect(await receive({ ...REPLY, ...change })).toBeUndefined();
      expect(asked).toEqual([]);
      expect(warned).toEqual([
        {
          message: "Slack message's place is unreadable; dropped",
          fields: {
            id: "row-1",
            event_id: "Ev1",
            ...(field === "channel" ? {} : { channel: "C1" }),
            fields: [field],
          },
        },
      ]);
      expect(JSON.stringify(warned)).not.toContain(value);
    },
  );

  test("one in those forms is read as a message", async () => {
    const { receive, asked, warned } = handlerOf();
    await expect(receive(REPLY)).rejects.toThrow(WENT_ON);
    expect(asked.length).toBeGreaterThan(0);
    expect(warned).toEqual([]);
  });

  test("what is not a channel message is dropped as before, unsaid", async () => {
    const { receive, asked, warned } = handlerOf();
    expect(
      await receive({ type: "member_joined_channel", channel: "C1" }),
    ).toBeUndefined();
    expect(await receive({ ...REPLY, ts: "" })).toBeUndefined();
    expect(asked).toEqual([]);
    expect(warned).toEqual([]);
  });
});
