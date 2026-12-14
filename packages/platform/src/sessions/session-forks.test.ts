import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  CreateSessionResponse,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  AuthorizationUndecidedError,
  type Caller,
  NOT_FOUND,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  SessionForkRecord,
  SessionForkRequested,
} from "../checkpoints/ports/session-fork-store.ts";
import {
  createSessionForks,
  forkExtensionsChanged,
  forkNotCopied,
} from "./session-forks.ts";
import type { SessionService } from "./session-service.ts";

// The owner's key with no person behind it, and a person of that owner.
const KEY = testCaller(randomUUID());
const USER = randomUUID();
const OWNER: Caller = {
  ...KEY,
  actor: {
    principal: { kind: "api_key", id: KEY.ownerId },
    userId: USER,
    workspaceId: null,
    apiKeyId: null,
  },
};
const ASKER = { ownerId: KEY.ownerId, userId: USER };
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
    // The action whose decision the policy could not reach.
    undecided?: { action: string; error: Error };
  } = {},
) {
  const asked: { action: string; id: string | null }[] = [];
  const requests: unknown[] = [];
  const created: Parameters<SessionService["createSession"]>[1][] = [];
  const refused: unknown[] = [];
  const sought: unknown[] = [];
  const found = options.found === undefined ? fork() : options.found;
  const forks = createSessionForks({
    authorization: {
      authorize: async (request: AuthorizationRequest) => {
        asked.push({ action: request.action, id: request.resource.id });
        if (options.undecided?.action === request.action) {
          throw options.undecided.error;
        }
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
      async find(asker, forkId) {
        sought.push({ asker, forkId });
        return found;
      },
      async refuseOpen(asker, forkId, reason) {
        refused.push({ asker, forkId, reason });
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
  return { asked, created, forks, found, refused, requests, sought };
}

describe("asking for a fork of a session", () => {
  test("needs what sending the session a message needs, and records the request under the person who asks", async () => {
    const { asked, forks, found, requests } = scene();

    const made = await forks.requestSessionFork(OWNER, SOURCE, {
      message: "do it on v2 too",
      requestKey: "slack-cmd:T1:C1:100.1",
    });

    expect(asked).toEqual([{ action: "session.submit", id: SOURCE }]);
    expect(requests).toEqual([
      {
        asker: ASKER,
        firstInput: "do it on v2 too",
        requestKey: "slack-cmd:T1:C1:100.1",
        sourceSessionId: SOURCE,
      },
    ]);
    expect(made).toEqual({ existing: false, fork: found as SessionForkRecord });
  });

  test("a caller with no person behind it is FORBIDDEN and asks for nothing: the fork would be nobody's to open", async () => {
    const { forks, requests } = scene();

    await expect(
      forks.requestSessionFork(KEY, SOURCE, { message: "x", requestKey: "k" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      // The refusal says why, and who can ask instead.
      message:
        "Only the person who asked for a fork can open it, so only a caller with a person behind it can ask for one",
    });
    expect(requests).toEqual([]);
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
    const { asked, created, forks, found, refused, sought } = scene();
    const id = (found as SessionForkRecord).id;

    const opened = await forks.openForkedSession(OWNER, id, {
      linkId: "link-1",
      shareScope: "private",
    });

    expect(opened).toEqual({ session_id: id } as CreateSessionResponse);
    // Found as the person who opens it, whose reading of the source session
    // is judged again now.
    expect(sought).toEqual([{ asker: ASKER, forkId: id }]);
    expect(asked).toEqual([{ action: "session.read", id: SOURCE }]);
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

  test("a fork the asker has none of, or whose source session is gone, is NOT_FOUND and starts nothing", async () => {
    for (const found of [null, fork({ source: null })]) {
      const { created, forks, refused } = scene({ found });
      await expect(
        forks.openForkedSession(OWNER, randomUUID()),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(created).toEqual([]);
      expect(refused).toEqual([]);
    }
  });

  test("a caller with no person behind it is answered NOT_FOUND before any fork is looked for", async () => {
    const { asked, created, forks, found, refused, sought } = scene();

    await expect(
      forks.openForkedSession(KEY, (found as SessionForkRecord).id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect({ asked, created, refused, sought }).toEqual({
      asked: [],
      created: [],
      refused: [],
      sought: [],
    });
  });

  test("an asker who may no longer read the source session is answered NOT_FOUND, starts nothing, and their fork is failed", async () => {
    const { created, forks, found, refused } = scene({
      refuse: "session.read",
    });
    const id = (found as SessionForkRecord).id;

    await expect(forks.openForkedSession(OWNER, id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(created).toEqual([]);
    expect(refused).toEqual([
      { asker: ASKER, forkId: id, reason: "open_refused" },
    ]);
  });

  test("when whether the asker may read the source session could not be decided, the open ends as unavailable, starts nothing, and the fork is left to be opened later", async () => {
    const undecided = new AuthorizationUndecidedError(
      new Error("connection terminated"),
    );
    const { created, forks, found, refused } = scene({
      undecided: { action: "session.read", error: undecided },
    });

    await expect(
      forks.openForkedSession(OWNER, (found as SessionForkRecord).id),
    ).rejects.toBe(undecided);
    expect(undecided.code).toBe("BACKEND_UNAVAILABLE");
    expect(created).toEqual([]);
    // Not a refusal: failing the fork would have its copies deleted.
    expect(refused).toEqual([]);
  });

  test("a refusal fails the fork, for the reason it gave; a fork still being copied, or an error that is no answer, leaves it", async () => {
    // The reasons the fork was failed for, by the error its opening ended in.
    const refusedFor = async (thrown: unknown) => {
      const { forks, found, refused } = scene({
        create: () => Promise.reject(thrown),
      });
      const id = (found as SessionForkRecord).id;
      await expect(forks.openForkedSession(OWNER, id)).rejects.toBe(thrown);
      return (
        refused as { asker: unknown; forkId: string; reason: string }[]
      ).map((entry) => {
        expect(entry).toMatchObject({ asker: ASKER, forkId: id });
        return entry.reason;
      });
    };

    expect(await refusedFor(NOT_FOUND())).toEqual(["open_refused"]);
    expect(
      await refusedFor(
        new SessionServiceError("UNSUPPORTED_CAPABILITY", "model gone"),
      ),
    ).toEqual(["open_refused"]);
    // Another refusal under the same code is not that reason.
    expect(
      await refusedFor(
        new SessionServiceError("CHECKPOINT_UNAVAILABLE", "nothing to restore"),
      ),
    ).toEqual(["open_refused"]);
    expect(await refusedFor(forkExtensionsChanged())).toEqual([
      "extensions_changed",
    ]);
    expect(await refusedFor(forkNotCopied("copying"))).toEqual([]);
    expect(await refusedFor(forkNotCopied("requested"))).toEqual([]);
    expect(await refusedFor(new Error("connection terminated"))).toEqual([]);
  });

  test("a fork failed because its agent's extensions changed answers that reason again when opened again, not as one that is not there, and starts nothing", async () => {
    const { asked, created, forks, found, refused } = scene({
      found: fork({
        status: "failed",
        failureReason: "extensions_changed",
        firstInput: null,
      }),
    });
    const id = (found as SessionForkRecord).id;

    for (const _again of [1, 2]) {
      const error = await forks
        .openForkedSession(OWNER, id)
        .catch((thrown: unknown) => thrown);
      expect(error).toMatchObject({
        code: "CHECKPOINT_UNAVAILABLE",
        message: forkExtensionsChanged().message,
      });
    }
    // Any other failed fork is not there.
    const other = scene({
      found: fork({ status: "failed", failureReason: "open_refused" }),
      create: () => Promise.reject(forkNotCopied("failed")),
    });
    await expect(
      other.forks.openForkedSession(OWNER, (other.found as { id: string }).id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect({ asked, created, refused }).toEqual({
      asked: [],
      created: [],
      refused: [],
    });
  });

  test("a fork that failed or never was answers as one that is not there", () => {
    expect(forkNotCopied("failed").code).toBe("NOT_FOUND");
    expect(forkNotCopied(null).code).toBe("NOT_FOUND");
    expect(forkNotCopied("copying").code).toBe("BACKEND_UNAVAILABLE");
  });
});
