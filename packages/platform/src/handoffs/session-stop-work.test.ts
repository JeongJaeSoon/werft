import { describe, expect, test } from "bun:test";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { type Caller, callerFor } from "../access-control/index.ts";
import { jsonResult, type WerftMcpCall } from "../extensions/index.ts";
import type { MemoryAudience } from "../memory/index.ts";
import { sessionStopWorkPart } from "./session-stop-work.ts";

const workspaceId = crypto.randomUUID();
const agentId = crypto.randomUUID();
const [ada, ben] = [crypto.randomUUID(), crypto.randomUUID()];
const CALL: WerftMcpCall = {
  sessionId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  requestId: "r1",
};
const OUTSIDERS: MemoryAudience = {
  kind: "shared_channel",
  slackTeamId: "T0ACME",
  channelId: "C0SHARED",
};

/** One call in a turn of `askers`, and as whom the work was to be stopped. */
async function called(
  askers: readonly string[],
  audiences: MemoryAudience[] = [{ kind: "workspace" }],
  spoken = true,
) {
  const stoppedAs: (string | null | undefined)[] = [];
  const { tools = [] } = sessionStopWorkPart({
    stops: {
      stopHandoff: async (caller: Caller) => {
        stoppedAs.push(caller.actor?.userId);
        return jsonResult({ state: "stopped" });
      },
    },
    handoffs: {
      isHanded: async () => false,
      isThreadAttached: async () => false,
    },
    reads: {
      callingTurn: async () => ({
        workspaceId,
        agentId,
        sequence: 1,
        audiences,
        elsewhere: [],
        askers: [...askers],
        spoken,
        handed: false,
      }),
    },
    readers: { settle: async () => {} },
    callerOf: (workspace, userId, requestId) =>
      callerFor(
        userPrincipal(userId, workspace, "member"),
        { kind: "web" },
        requestId,
      ),
  });
  const result = await tools[0]?.call({ id: crypto.randomUUID() }, CALL);
  return { stoppedAs, refused: result?.isError === true };
}

describe("[보안] stop_work in a session is for the one person who asked", () => {
  test("as whom the work is stopped, however many of their messages the turn has", async () => {
    expect(await called([ada])).toEqual({ stoppedAs: [ada], refused: false });
    expect(await called([ada, ada])).toEqual({
      stoppedAs: [ada],
      refused: false,
    });
  });

  test.each([
    ["nobody asked", [], undefined],
    ["more than one person asked", [ada, ben], undefined],
    ["outsiders read it, who may have asked too", [ada], [OUTSIDERS]],
    ["no new message started the turn", [ada], undefined, false],
  ] as const)(
    "not when %s",
    async (_when, askers, audiences, spoken = true) => {
      expect(await called(askers, audiences && [...audiences], spoken)).toEqual(
        {
          stoppedAs: [],
          refused: true,
        },
      );
    },
  );
});
