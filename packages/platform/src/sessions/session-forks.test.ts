import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  CreateSessionResponse,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { NOT_FOUND, SessionServiceError } from "../access-control/index.ts";
import type {
  SessionForkRecord,
  SessionForkRequested,
} from "../checkpoints/ports/session-fork-store.ts";
import { createSessionForks, forkNotCopied } from "./session-forks.ts";
import type { SessionService } from "./session-service.ts";

const OWNER = testCaller(randomUUID());
const SOURCE = randomUUID();

function fork(patch: Partial<SessionForkRecord> = {}): SessionForkRecord {
  return {
    failureReason: null,
    firstInput: "do it on v2 too",
    id: randomUUID(),
    origin: null,
    source: {
      attachedRepositoryIds: ["docs"],
      model: "claude-test",
      releaseId: "release-1",
      repositoryId: "sample-app",
    },
    sourceRevision: 3,
    sourceSessionId: SOURCE,
    status: "copied",
    ...patch,
  };
}

function scene(
  options: {
    create?: () => Promise<CreateSessionResponse>;
    found?: SessionForkRecord | null;
    refuse?: string;
    requested?: SessionForkRequested;
  } = {},
) {
  const asked: { action: string; id: string | null }[] = [];
  const requests: unknown[] = [];
  const created: Parameters<SessionService["createSession"]>[1][] = [];
  const refused: string[] = [];
  const found = options.found === undefined ? fork() : options.found;
  const forks = createSessionForks({
    authorization: {
      authorize: async (request: AuthorizationRequest) => {
        asked.push({ action: request.action, id: request.resource.id });
        return (options.refuse === request.action
          ? {
              outcome: "deny",
              reason_code: "not_allowed",
              effective_scopes: [],
            }
          : {
              outcome: "allow",
              reason_code: "ok",
            }) as unknown as AuthorizationDecision;
      },
    },
    forks: {
      async request(input) {
        requests.push(input);
        return (
          options.requested ?? { outcome: "requested", fork: found as never }
        );
      },
      async find() {
        return found;
      },
      async refuseOpen(forkId) {
        refused.push(forkId);
      },
    },
    sessions: {
      async createSession(_actor, input) {
        created.push(input);
        return (
          options.create?.() ??
          ({ session_id: input.fork?.id } as CreateSessionResponse)
        );
      },
    },
  });
  return { asked, created, forks, found, refused, requests };
}

describe("asking for a fork of a session", () => {
  test("needs what sending the session a message needs, and records the request under the caller", async () => {
    const { asked, forks, found, requests } = scene();

    const made = await forks.requestSessionFork(OWNER, SOURCE, {
      message: "do it on v2 too",
      requestKey: "slack-cmd:T1:C1:100.1",
    });

    expect(asked).toEqual([{ action: "session.submit", id: SOURCE }]);
    expect(requests).toEqual([
      {
        firstInput: "do it on v2 too",
        ownerId: OWNER.ownerId,
        // A key's caller: no person is behind it.
        requestedBy: null,
        requestKey: "slack-cmd:T1:C1:100.1",
        sourceSessionId: SOURCE,
      },
    ]);
    expect(made).toEqual({ existing: false, fork: found as SessionForkRecord });
  });

  test("someone who may not write to the session asks for nothing", async () => {
    const { forks, requests } = scene({ refuse: "session.submit" });

    await expect(
      forks.requestSessionFork(OWNER, SOURCE, {
        message: "x",
        requestKey: "k",
      }),
    ).rejects.toBeInstanceOf(SessionServiceError);
    expect(requests).toEqual([]);
  });

  test("a session with no checkpoint to copy answers CHECKPOINT_UNAVAILABLE, one that is not the owner's NOT_FOUND", async () => {
    await expect(
      scene({
        requested: { outcome: "no_checkpoint" },
      }).forks.requestSessionFork(OWNER, SOURCE, {
        message: "x",
        requestKey: "k",
      }),
    ).rejects.toMatchObject({ code: "CHECKPOINT_UNAVAILABLE" });
    await expect(
      scene({ requested: { outcome: "not_found" } }).forks.requestSessionFork(
        OWNER,
        SOURCE,
        { message: "x", requestKey: "k" },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("asked again with the same key says it is the fork there was", async () => {
    const found = fork();
    const { forks } = scene({
      found,
      requested: { outcome: "existing", fork: found },
    });

    expect(
      await forks.requestSessionFork(OWNER, SOURCE, {
        message: "x",
        requestKey: "k",
      }),
    ).toEqual({ existing: true, fork: found });
  });
});

describe("opening a fork's session", () => {
  test("starts it as the source session runs, under the fork's id as the request's key, with the fork's first input", async () => {
    const { created, forks, found, refused } = scene();
    const id = (found as SessionForkRecord).id;

    const opened = await forks.openForkedSession(OWNER, id, {
      linkId: "link-1",
      shareScope: "private",
    });

    expect(opened).toEqual({ session_id: id } as CreateSessionResponse);
    expect(created).toEqual([
      {
        shareScope: "private",
        idempotencyKey: id,
        fork: { id, linkId: "link-1" },
        body: {
          agent_release_id: "release-1",
          message: "do it on v2 too",
          model: "claude-test",
          repository_id: "sample-app",
          attached_repository_ids: ["docs"],
        },
      },
    ]);
    expect(refused).toEqual([]);
  });

  test("a fork the owner has none of, or whose source session is gone, is NOT_FOUND and starts nothing", async () => {
    for (const found of [null, fork({ source: null })]) {
      const { created, forks } = scene({ found });
      await expect(
        forks.openForkedSession(OWNER, randomUUID()),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(created).toEqual([]);
    }
  });

  test("a refusal fails the fork; a fork still being copied, or an error that is no answer, leaves it", async () => {
    const refusedFor = async (thrown: unknown) => {
      const { forks, found, refused } = scene({
        create: () => Promise.reject(thrown),
      });
      await expect(
        forks.openForkedSession(OWNER, (found as SessionForkRecord).id),
      ).rejects.toBe(thrown);
      return refused.length;
    };

    expect(await refusedFor(NOT_FOUND())).toBe(1);
    expect(
      await refusedFor(
        new SessionServiceError("UNSUPPORTED_CAPABILITY", "model gone"),
      ),
    ).toBe(1);
    expect(await refusedFor(forkNotCopied("copying"))).toBe(0);
    expect(await refusedFor(forkNotCopied("requested"))).toBe(0);
    expect(await refusedFor(new Error("connection terminated"))).toBe(0);
  });

  test("a fork that failed or never was answers as one that is not there", () => {
    expect(forkNotCopied("failed").code).toBe("NOT_FOUND");
    expect(forkNotCopied(null).code).toBe("NOT_FOUND");
    expect(forkNotCopied("copying").code).toBe("BACKEND_UNAVAILABLE");
  });
});
