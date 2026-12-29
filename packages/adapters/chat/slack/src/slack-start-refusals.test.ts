import { describe, expect, test } from "bun:test";
import type {
  SurfaceBindingLookup,
  SurfaceBindingRecord,
} from "@werft-ai/platform";
import {
  budgetZeroNoticeTo,
  callerLimitedNotice,
  releaseNotice,
  sessionRefusedNotice,
} from "./slack-start-refusals.ts";

test("a session its asker may not see is not told as one to try again", () => {
  expect(sessionRefusedNotice("NOT_FOUND")).toEqual({ message: "outOfShare" });
  expect(sessionRefusedNotice("CONFLICT")).toEqual({ message: "failed" });
});

const AGENT = {
  workspaceId: "workspace",
  agentId: "agent",
  installationId: "installation",
};
const READER = {
  role: "member",
  owners: ["Owner One", "Owner Two"],
  more_owners: 1,
} as const;

function told(
  asked: Partial<Parameters<typeof budgetZeroNoticeTo>[2]> = {},
  channel: Partial<SurfaceBindingRecord> | null = {
    externalShared: false,
    sharingObservedAt: new Date(),
  },
) {
  const findLiveSlackChannel: SurfaceBindingLookup["findLiveSlackChannel"] =
    async (installationId, channelId) => {
      expect([installationId, channelId]).toEqual(["installation", "C1"]);
      return channel as SurfaceBindingRecord | null;
    };
  return budgetZeroNoticeTo(
    {
      bindings: { findLiveSlackChannel },
      agentDetails: {
        budgetZeroReader: async (workspaceId, agentId, userId) => {
          expect([workspaceId, agentId, userId]).toEqual([
            "workspace",
            "agent",
            "user",
          ]);
          return { ...READER, owners: [...READER.owners] };
        },
      },
    },
    AGENT,
    { channelId: "C1", userKind: "member", userId: "user", ...asked },
  );
}

const WITH_REASON = {
  message: "agentBudgetZeroMember",
  admins: { owners: ["Owner One", "Owner Two"], more_owners: 1 },
} as const;
const WITHOUT_REASON = { message: "agentUnavailable" } as const;

describe("who learns that an agent's budget is 0", () => {
  test("a member learns the reason and whom to ask, in a DM no binding holds too", async () => {
    expect(await told()).toEqual(WITH_REASON);
    expect(await told({ channelId: "D1" }, null)).toEqual(WITH_REASON);
  });

  test("a guest, a person of another organization, and one with no account learn only that it cannot be used", async () => {
    expect(await told({ userKind: "guest" })).toEqual(WITHOUT_REASON);
    expect(await told({ userKind: "external" })).toEqual(WITHOUT_REASON);
    expect(await told({ userKind: undefined })).toEqual(WITHOUT_REASON);
    expect(await told({ userId: undefined })).toEqual(WITHOUT_REASON);
  });

  test("in a channel another organization shares, one never heard not to be, or one no longer connected, a member learns no reason either", async () => {
    expect(
      await told({}, { externalShared: true, sharingObservedAt: new Date() }),
    ).toEqual(WITHOUT_REASON);
    expect(
      await told({}, { externalShared: false, sharingObservedAt: null }),
    ).toEqual(WITHOUT_REASON);
    expect(await told({}, null)).toEqual(WITHOUT_REASON);
  });
});

test("a caller's limit names what it is about, and a tool when it does not say", () => {
  expect(callerLimitedNotice({ dimension: "repository" })).toEqual({
    message: "callerLimitedRepository",
  });
  for (const details of [null, {}, { dimension: 1 }, { dimension: "other" }]) {
    expect(callerLimitedNotice(details)).toEqual({
      message: "callerLimitedTool",
    });
  }
});

test("a release that cannot be read is told apart from a model connection off", () => {
  expect(releaseNotice({ reason_code: "settings_unreadable" })).toEqual({
    message: "releaseUnreadable",
  });
  expect(releaseNotice(undefined)).toEqual({ message: "releaseUnavailable" });
});
