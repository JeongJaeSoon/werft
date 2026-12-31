import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AuthorizationDecision,
  actionAppliesTo,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import { checkedWith } from "@werft-ai/system";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { callerFor } from "../access-control/index.ts";
import { createOverviewService } from "./overview-service.ts";
import type { OverviewReader, OverviewStore } from "./ports/overview-store.ts";

const WORKSPACE = randomUUID();
const PERSON = randomUUID();
const AGENT = randomUUID();
const CHANNEL = randomUUID();
const SINCE = "2026-10-12T00:00:00.000Z";
type Overview = Awaited<ReturnType<OverviewStore["read"]>>;
const OVERVIEW = { agents: [], stopped_routines: [] } as unknown as Overview;

const RULES = companyRules({ name: "Customer", regex: /C-\d+/g });

function service(manager: boolean, answer = OVERVIEW) {
  const readers: OverviewReader[] = [];
  const places: unknown[] = [];
  const reply = (channelId: string | null) => ({
    channelId,
    item: {
      id: randomUUID() as ConversationTurnId,
      at: SINCE,
      agent: { id: AGENT, name: "notes" },
      place: channelId === null ? ("dm" as const) : ("channel" as const),
      requester: { kind: "user" as const, user_id: PERSON },
    },
  });
  const overview = createOverviewService({
    checked: (_owner, run) => checkedWith({ rules: RULES }, run),
    authorization: {
      // A fake that allows an action on a resource it never applies to would
      // hide that the policy refuses it.
      authorize: async (request) =>
        (manager && actionAppliesTo(request.action, request.resource.kind)
          ? { outcome: "allow", reason_code: "ok" }
          : {
              outcome: "deny",
              reason_code: "role",
              effective_scopes: [],
            }) as unknown as AuthorizationDecision,
      privateChannelsOf: async () => ({
        agentIds: [AGENT],
        conversationIds: [CHANNEL],
        pending: false,
      }),
      conversationViewerOf: async (_subject, _owner, agentIds) => ({
        userId: PERSON,
        agentIds,
        presentIn: [CHANNEL],
      }),
    },
    store: {
      read: async (reader) => {
        readers.push(reader);
        return answer;
      },
      replies: async (reader) => {
        readers.push(reader);
        return {
          items: [reply("C0OPEN"), reply(null)],
          nextCursor: "next",
          people: [],
        };
      },
    },
    channels: async (_caller, asked) => {
      places.push(asked);
      return asked.map((place) =>
        place === null ? null : { name: "general", is_private: false },
      );
    },
  });
  const caller = testCaller(WORKSPACE);
  return { overview, caller, readers, places };
}

describe("the overview service", () => {
  test.each([
    [true, "a workspace owner reads every agent's"],
    [false, "anyone else reads those of the agents they administer"],
  ])("everyAgent %p: %s", async (manager) => {
    const { overview, caller, readers } = service(manager);
    expect(await overview.read(caller, PERSON, { since: SINCE })).toEqual(
      OVERVIEW,
    );
    expect(readers).toEqual([
      {
        workspaceId: WORKSPACE,
        userId: PERSON,
        everyAgent: manager,
        viewer: expect.objectContaining({
          agentIds: [AGENT],
          privateChannels: [CHANNEL],
        }),
        conversationViewer: {
          userId: PERSON,
          agentIds: [AGENT],
          presentIn: [CHANNEL],
        },
      },
    ]);
  });

  test("[보안] a stopped routine's name is read as written by whoever wrote it alone", async () => {
    const stopped = [PERSON, null].map((nameShownTo) => ({
      id: randomUUID(),
      name: "C-1234 digest",
      nameShownTo,
    }));
    const { overview, caller } = service(false, {
      ...OVERVIEW,
      stopped_routines: stopped,
    } as unknown as Overview);
    const names = async (by: typeof caller, userId = PERSON) =>
      (await overview.read(by, userId, { since: SINCE })).stopped_routines.map(
        (routine) => {
          expect(routine).not.toHaveProperty("nameShownTo");
          return routine.name;
        },
      );
    const signedIn = (id: string) =>
      callerFor(
        userPrincipal(id, WORKSPACE, "member"),
        { kind: "web" },
        randomUUID(),
      );
    const hidden = "[Hidden value: Customer] digest";
    expect(await names(signedIn(PERSON))).toEqual(["C-1234 digest", hidden]);
    const other = randomUUID();
    expect(await names(signedIn(other), other)).toEqual([hidden, hidden]);
    expect(await names(caller)).toEqual([hidden, hidden]);
  });

  test("a reply names its channel as the reader may be told it, and a DM none", async () => {
    const { overview, caller, readers, places } = service(false);
    const page = await overview.replies(caller, PERSON, {
      since: SINCE,
      limit: 2,
    });
    expect(readers[0]?.everyAgent).toBe(false);
    expect(places).toEqual([[{ agentId: AGENT, channelId: "C0OPEN" }, null]]);
    expect(page.items.map((item) => item.slack_channel)).toEqual([
      { name: "general", is_private: false },
      null,
    ]);
    expect(page.next_cursor).toBe("next");
  });
});
