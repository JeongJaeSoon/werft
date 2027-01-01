import { expect, test } from "bun:test";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import {
  SLACK_CARD_SETTLE_TIMING,
  settleSlackCards,
} from "./slack-card-settle.ts";

// The card of a session told of other channels, in a place it may not speak
// in, or not known to be one.

const LAST = SLACK_CARD_SETTLE_TIMING.maxAttempts - 1;

/** What one pass over the card does: what it edits, and how it is deferred. */
async function settled(
  may: "yes" | "no" | "unknown" | undefined,
  waits: boolean,
  attempts = 0,
  codeChannel?: "yes" | "no" | "unknown",
) {
  const claim: SurfaceCardClaim = {
    id: crypto.randomUUID(),
    claimToken: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    appId: "slack-app-1",
    sessionId: crypto.randomUUID(),
    channelId: "C0ROOM1",
    messageTs: "1700000000.000300",
    dedupeKey: "prompt:link-1:toolu_1",
    body: { text: "what was read elsewhere", blocks: [], locale: "en" },
    kind: "input_notice",
    surfaceUserId: null,
    rendered: null,
    uncertainRev: 0,
    uncertain: false,
    inherited: false,
    attempts,
    told: {
      workspaceId: "workspace-1",
      agentId: "agent-1",
      installationId: "install-1",
      channelId: "C0ROOM1",
      dm: false,
      personUserId: null,
      channels: ["C0OTHER"],
    },
  };
  const due = [claim];
  const seen: { edits: string[]; deferred: unknown[] } = {
    edits: [],
    deferred: [],
  };
  await settleSlackCards({
    store: {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => due.splice(0),
      turnWaits: async () => waits,
      standing: async () => ({ standing: "over" }),
      beginSend: async () => new Date(),
      finish: async () => true,
      defer: async (_claim: unknown, as: { failed: boolean }) => {
        seen.deferred.push(as.failed);
        return true;
      },
    } as unknown as SurfaceCardSettleStore,
    slack: {
      updateMessage: async (_token, edit) => {
        seen.edits.push(JSON.stringify(edit));
      },
    },
    botToken: async () => crypto.randomUUID(),
    logger: { info: () => {}, warn: () => {} },
    ...(may !== undefined && { mayTell: async () => may }),
    ...(codeChannel !== undefined && {
      codeChannels: {
        ofRow: () =>
          Promise.resolve({ audience: {} as never, may: codeChannel }),
      },
    }),
    batchSize: 1,
    deadline: Date.now() + 1000,
  });
  return seen;
}

test("[보안] stays as it is while its request waits, or where nothing judges it", async () => {
  const left = { edits: [], deferred: [false] };
  expect(await settled("no", true)).toEqual(left);
  expect(await settled("unknown", true)).toEqual(left);
  expect(await settled(undefined, false)).toEqual(left);
});

test("[보안] is asked about again while Slack does not say, and at last drawn without what was asked", async () => {
  expect(await settled("unknown", false)).toEqual({
    edits: [],
    deferred: [true],
  });
  const { edits, deferred } = await settled("unknown", false, LAST);
  expect(deferred).toEqual([]);
  expect(edits).toHaveLength(1);
  expect(edits[0]).not.toContain("elsewhere");
});

test("[보안] in a code channel someone could not read the origin of, a card is drawn without what was asked, or left while Slack does not say", async () => {
  // Nothing to redraw: its request ended as the card already says.
  expect((await settled("yes", false, 0, "yes")).edits).toEqual([]);
  const held = await settled("yes", false, 0, "no");
  expect(held.edits).toHaveLength(1);
  expect(held.edits[0]).not.toContain("elsewhere");
  expect(await settled("yes", false, 0, "unknown")).toEqual({
    edits: [],
    deferred: [true],
  });
  // What this app may not tell there stays untold, whoever is in the channel.
  expect((await settled("no", false, 0, "yes")).edits[0]).not.toContain(
    "elsewhere",
  );
});
