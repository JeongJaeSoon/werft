import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AuthorizationDecision,
  actionAppliesTo,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import type {
  TimelineEvent,
  TimelinePosition,
  TimelineStore,
} from "./ports/timeline-store.ts";
import { viewerOf } from "./session-viewer.ts";
import { createTimelineService } from "./timeline-service.ts";

const WORKSPACE = randomUUID();
const PERSON = randomUUID();
const NOW = "2026-10-12T09:00:00.000Z";

const event = (
  position: TimelinePosition,
  sessionId: string | null,
): TimelineEvent => ({
  position,
  item: {
    id: position.id,
    kind: position.kind,
    at: position.at,
    agent: null,
    session_id: sessionId,
    outcome: null,
    request_kind: null,
  },
});

function service(
  allow: boolean,
  sessions: TimelineEvent[],
  replies: TimelineEvent[],
  doors: Partial<AuthorizationPolicy> = {},
) {
  const asked: { source: string; window: Record<string, unknown> }[] = [];
  const store: TimelineStore = {
    now: async () => new Date(NOW),
    sessionEvents: async (window) => {
      asked.push({ source: "sessions", window });
      return sessions.slice(0, window.limit);
    },
    conversationReplies: async (window) => {
      asked.push({ source: "replies", window });
      return replies.slice(0, window.limit);
    },
    cursorOf: (position) => JSON.stringify(position),
  };
  const timeline = createTimelineService({
    authorization: {
      // The policy refuses an action asked on a resource it never applies
      // to, whatever the role; a fake that allows it hides that.
      authorize: async (request) =>
        (allow && actionAppliesTo(request.action, request.resource.kind)
          ? { outcome: "allow", reason_code: "ok" }
          : {
              outcome: "deny",
              reason_code: "role",
              effective_scopes: [],
            }) as unknown as AuthorizationDecision,
      ...doors,
    },
    store,
  });
  return { timeline, asked };
}

describe("the timeline service", () => {
  const started = event(
    { at: "2026-10-12T08:00:00.000001Z", kind: "session_started", id: "s1" },
    "s1",
  );
  const replied = event(
    {
      at: "2026-10-12T08:00:00.000001Z",
      kind: "conversation_replied",
      id: "r1",
    },
    null,
  );
  const ended = event(
    { at: "2026-10-12T07:00:00.000000Z", kind: "turn_ended", id: "9" },
    "s1",
  );

  test("merges both sources newest first, kind breaking a tie, and pages after the last item shown", async () => {
    const { timeline } = service(true, [started, ended], [replied]);
    const page = await timeline.read(testCaller(WORKSPACE), PERSON, {
      since: "2026-10-05T09:00:00.000Z",
      limit: 2,
    });
    expect(page.items.map((item) => item.id)).toEqual(["s1", "r1"]);
    expect(page.next_cursor).toBe(JSON.stringify(replied.position));
    expect(page.as_of).toBe(NOW);
    const last = await timeline.read(testCaller(WORKSPACE), PERSON, {
      since: "2026-10-05T09:00:00.000Z",
      limit: 3,
    });
    expect(last.items.map((item) => item.id)).toEqual(["s1", "r1", "9"]);
    expect(last.next_cursor).toBeNull();
  });

  test("asks each source for one more than a page in the same window, the until it was given kept as as_of", async () => {
    const { timeline, asked } = service(false, [], []);
    const until = "2026-10-12T08:30:00.000Z";
    const page = await timeline.read(testCaller(WORKSPACE), PERSON, {
      since: "2026-10-05T09:00:00.000Z",
      until,
      agent_id: "a1",
      outcome: "failed",
      cursor: "c1",
      limit: 10,
    });
    expect(page).toEqual({ items: [], next_cursor: null, as_of: until });
    const shared = {
      workspaceId: WORKSPACE,
      since: "2026-10-05T09:00:00.000Z",
      until,
      agentId: "a1",
      outcome: "failed",
      cursor: "c1",
      limit: 11,
    };
    expect(asked.map(({ source, window }) => [source, window])).toEqual([
      ["sessions", { ...shared, viewer: expect.anything() }],
      [
        "replies",
        {
          ...shared,
          viewer: expect.anything(),
          userId: PERSON,
          everyAgent: false,
        },
      ],
    ]);
  });

  test("replies are asked for as the conversations their reader sees: a guest's own doors, anyone else's agents", async () => {
    const agentIds = ["a1"];
    const asSeen = {
      userId: PERSON,
      agentIds,
      presentIn: [],
      guest: { publicIn: ["c1"], dms: true },
    };
    const viewerWith = async (guest: boolean) => {
      const { timeline, asked } = service(true, [], [], {
        privateChannelsOf: async () => ({
          conversationIds: ["private"],
          agentIds,
          pending: false,
          // Of the channels a session came from: none here.
          ...(guest && { guest: { publicIn: [], dms: true } }),
        }),
        conversationViewerOf: async (_subject, _owner, asked) =>
          asked === agentIds ? asSeen : { ...asSeen, agentIds: [] },
      });
      await timeline.read(testCaller(WORKSPACE), PERSON, {
        since: "2026-10-05T09:00:00.000Z",
        limit: 10,
      });
      return asked.find(({ source }) => source === "replies")?.window.viewer;
    };
    expect(await viewerWith(true)).toEqual(asSeen);
    expect(await viewerWith(false)).toEqual({
      userId: viewerOf(testCaller(WORKSPACE)).userId,
      agentIds,
      presentIn: [],
    });
  });

  test("every agent's replies only where conversation_turn.read on the workspace is allowed", async () => {
    const { timeline, asked } = service(true, [], []);
    await timeline.read(testCaller(WORKSPACE), PERSON, {
      since: "2026-10-05T09:00:00.000Z",
      limit: 10,
    });
    expect(asked.find(({ source }) => source === "replies")?.window).toEqual(
      expect.objectContaining({ everyAgent: true, until: NOW }),
    );
  });
});
