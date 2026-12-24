import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  openSecret,
  type SecretAadFields,
  SecretKey,
  type SecretOwnerRef,
  sealSecret,
} from "@werft-ai/platform";
import { slackChannelKindOf } from "./channel-kind-sweep.ts";
import { createSlackBotApi } from "./chat-slack.ts";

const APP = randomUUID();
const place = {
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  installationId: randomUUID(),
  teamId: "T0TEAM",
  channelId: "C0CHANNEL",
};
const fields: SecretAadFields = {
  id: randomUUID(),
  workspaceId: place.workspaceId,
  ownerRef: `slack_app:${APP}` as SecretOwnerRef,
  purpose: "slack_bot_token",
  secretVersion: 1,
  keyVersion: 1,
};
const newKey = () => SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST");
const app = async () => ({ id: APP }) as never;

/** Slack answers `channel` to a bot credential that opens. */
const answering = (channel: Record<string, unknown>) => {
  const key = newKey();
  const sealed = sealSecret(key, fields, randomBytes(8).toString("hex"));
  return slackChannelKindOf({
    apps: { findForAgent: app },
    secrets: { get: async () => openSecret(key, fields, sealed) },
    api: createSlackBotApi({
      fetch: (async () =>
        Response.json({ ok: true, channel })) as unknown as typeof fetch,
    }),
  });
};
// For the cases that end before there is anything to ask Slack with.
const unasked = {} as ReturnType<typeof createSlackBotApi>;

describe("slackChannelKindOf", () => {
  test("takes the kind Slack tells", async () => {
    expect(
      await answering({ id: place.channelId, is_private: true })(place),
    ).toEqual({ kind: "private_channel" });
    expect(
      await answering({ id: place.channelId, is_private: false })(place),
    ).toEqual({ kind: "public_channel" });
  });

  test("a conversation Slack calls a direct message is unconfirmed as dm, not taken for a channel kind", async () => {
    expect(await answering({ id: "D0DM", is_im: true })(place)).toEqual({
      unconfirmed: "dm",
    });
  });

  test("a bot credential sealed under another key leaves the channel unread as master_key_mismatch", async () => {
    const sealed = sealSecret(newKey(), fields, "sealed by the API");
    const own = newKey();
    const kindOf = slackChannelKindOf({
      apps: { findForAgent: app },
      secrets: { get: async () => openSecret(own, fields, sealed) },
      api: unasked,
    });
    expect(await kindOf(place)).toEqual({
      unconfirmed: "master_key_mismatch",
    });
  });

  test("an agent with no app is SLACK_NOT_INSTALLED, and an error without a code stays failed", async () => {
    const none = slackChannelKindOf({
      apps: { findForAgent: async () => null },
      secrets: { get: async () => null },
      api: unasked,
    });
    expect(await none(place)).toEqual({ unconfirmed: "SLACK_NOT_INSTALLED" });
    const broken = slackChannelKindOf({
      apps: { findForAgent: app },
      secrets: {
        get: async () => {
          throw new Error("the database went away");
        },
      },
      api: unasked,
    });
    expect(await broken(place)).toEqual({ unconfirmed: "failed" });
  });
});
