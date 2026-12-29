import { describe, expect, test } from "bun:test";
import type {
  AuthorizationRequest,
  PendingRequest,
  StoppedWaitItem,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import { createPendingRequestService } from "./pending-service.ts";
import type { PendingRequestStore } from "./ports/pending-requests.ts";

const SESSION = "019a0000-0000-7000-8000-0000000000c1";

const request = (request_id: string): PendingRequest => ({
  request_id,
  kind: "permission",
  turn_id: "1",
  attempt_id: "att_1",
  tool: "Bash",
  input: { command: "ls" },
  created_at: "2026-11-30T00:00:00.000Z",
  expires_at: "2026-11-30T00:30:00.000Z",
});

function service(open: string[], answers: (id: string) => boolean) {
  const asked: unknown[] = [];
  const authorization = {
    async authorize(input: { resource: { pending_request_id?: string } }) {
      asked.push(input.resource);
      const id = input.resource.pending_request_id;
      return {
        outcome: id !== undefined && answers(id) ? "allow" : "deny",
        decision_id: "d",
      };
    },
  } as unknown as AuthorizationPolicy;
  const store = {
    listOpenAcross: async (_owner: string, _viewer: unknown, limit: number) =>
      open.slice(0, limit).map((id) => ({
        sessionId: SESSION,
        sessionTitle: "Fix README",
        agentName: null,
        agentHidden: true,
        request: request(id),
      })),
  } as unknown as PendingRequestStore;
  return {
    asked,
    list: createPendingRequestService({ authorization, store }).listAnswerable({
      ownerId: "w",
      requestId: "r",
      subject: {},
    } as unknown as Caller),
  };
}

describe("listAnswerable", () => {
  test("lists only the requests the caller may answer, each judged with its own id", async () => {
    const { list, asked } = service(["req_a", "req_b"], (id) => id === "req_a");
    expect(await list).toEqual({
      items: [
        {
          session_id: SESSION,
          session_title: "Fix README",
          agent_name: null,
          agent_hidden: true,
          request: { ...request("req_a"), answerable: true },
        },
      ],
      more: false,
    });
    expect(asked).toEqual([
      expect.objectContaining({ pending_request_id: "req_a" }),
      expect.objectContaining({ pending_request_id: "req_b" }),
    ]);
  });

  test("lists the caller's stopped waits beside the requests", async () => {
    const caller = { ownerId: "w", subject: {} } as unknown as Caller;
    const stopped = [{ wait_id: "w1" }] as unknown as StoppedWaitItem[];
    const asked: Caller[] = [];
    const read = await createPendingRequestService({
      authorization: {} as AuthorizationPolicy,
      store: {
        listOpenAcross: async () => [],
      } as unknown as PendingRequestStore,
      stoppedWaits: {
        list: async (who) => {
          asked.push(who);
          return stopped;
        },
      },
    }).listAnswerable(caller);
    expect(read).toEqual({ items: [], more: false, stopped_waits: stopped });
    expect(asked).toEqual([caller]);
  });

  test("looks through the oldest 100 and says when more are open", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `req_${i}`);
    const { list, asked } = service(ids, () => true);
    const read = await list;
    expect(read.items).toHaveLength(100);
    expect(read.more).toBe(true);
    expect(asked).toHaveLength(100);
  });
});

describe("an allow for the whole session", () => {
  const rules = [{ tool_name: "Bash", rule_content: "ls:*" }];
  const listed = async (may: {
    once: boolean;
    lasting: boolean;
  }): Promise<unknown[]> => {
    const authorization = {
      async authorize({ action, resource }: AuthorizationRequest) {
        const allowed =
          action === "session.read" ||
          ("lasting" in resource && resource.lasting === true
            ? may.lasting
            : may.once);
        return { outcome: allowed ? "allow" : "deny", decision_id: "d" };
      },
    } as unknown as AuthorizationPolicy;
    const { items } = await createPendingRequestService({
      authorization,
      store: {
        listOpen: async () => [{ ...request("req_a"), session_allow: rules }],
        listStopCancelled: async () => [],
        listSettled: async () => [],
      } as unknown as PendingRequestStore,
    }).listPendingRequests(
      { ownerId: "w", subject: {} } as unknown as Caller,
      SESSION,
    );
    return items;
  };

  test("is offered to whoever may give it", async () => {
    expect(await listed({ once: true, lasting: true })).toEqual([
      { ...request("req_a"), answerable: true, session_allow: rules },
    ]);
  });

  test("is not told to someone who may allow only this call, nor to one who may not answer", async () => {
    expect(await listed({ once: true, lasting: false })).toEqual([
      { ...request("req_a"), answerable: true },
    ]);
    expect(await listed({ once: false, lasting: true })).toEqual([
      { ...request("req_a"), answerable: false },
    ]);
  });
});
