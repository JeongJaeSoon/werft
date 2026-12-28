import { describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import {
  createGitHubWebhookDeliveries,
  type GitHubInstallationChange,
  type GitHubPush,
  type GitHubWebhookLog,
} from "./webhook-delivery.ts";

const SECRET = "s".repeat(32);
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function setup() {
  const asked: number[] = [];
  const pushed: GitHubPush[] = [];
  const installations: GitHubInstallationChange[] = [];
  const deliveries = createGitHubWebhookDeliveries({
    webhookSecrets: async (appId) => {
      asked.push(appId);
      return appId === 1234
        ? [
            {
              workspaceId: "w-2",
              connectionId: "c-2",
              secret: "o".repeat(32),
            },
            { workspaceId: "w-1", connectionId: "c-1", secret: SECRET },
          ]
        : [];
    },
    installationChanged: (change) => {
      installations.push(change);
    },
    pushed: async (push) => {
      pushed.push(push);
    },
    gate: {
      lookup: () => ({ ok: true }),
      admit: async () => ({ ok: true }),
    },
    log: { received: async () => {}, mismatched: async () => {} },
    logFailed: () => {},
  });
  const deliver = (
    body: string,
    headers: {
      appId?: string | null;
      signature?: string | null;
      event?: string;
    } = {},
  ) =>
    deliveries.receive({
      appId: headers.appId === undefined ? "1234" : headers.appId,
      event: headers.event ?? "push",
      deliveryId: "d-1",
      signature:
        headers.signature === undefined ? sign(body) : headers.signature,
      body: new TextEncoder().encode(body),
    });
  return { asked, pushed, installations, deliver };
}

describe("a GitHub App delivery", () => {
  test("one stored secret of the App it names verifies it: accepted", async () => {
    const { asked, deliver } = setup();
    expect(await deliver('{"ref":"refs/heads/main"}')).toBe("accepted");
    expect(asked).toEqual([1234]);
  });

  test("no App id, no stored secret, no signature or a wrong one is unauthorized", async () => {
    const { asked, deliver } = setup();
    const body = "{}";
    expect(await deliver(body, { appId: null })).toBe("unauthorized");
    expect(await deliver(body, { appId: "0" })).toBe("unauthorized");
    expect(await deliver(body, { appId: "x" })).toBe("unauthorized");
    expect(await deliver(body, { appId: "999" })).toBe("unauthorized");
    expect(await deliver(body, { signature: null })).toBe("unauthorized");
    expect(await deliver(body, { signature: sign(body, "x".repeat(32)) })).toBe(
      "unauthorized",
    );
    expect(asked).toEqual([999, 1234]);
  });
});

describe("installation deliveries", () => {
  test.each(["suspend", "unsuspend", "deleted"] as const)(
    "a verified %s only reaches connections whose secret signed it",
    async (action) => {
      const { deliver, installations, pushed } = setup();
      const body = JSON.stringify({ action, installation: { id: 60 } });
      expect(
        await deliver(body, {
          event: "installation",
          signature: sign(body, "x".repeat(32)),
        }),
      ).toBe("unauthorized");
      expect(installations).toEqual([]);
      expect(await deliver(body, { event: "installation" })).toBe("accepted");
      expect(installations).toEqual([
        { connectionIds: ["c-1"], appId: 1234, installationId: 60, action },
      ]);
      expect(pushed).toEqual([]);
    },
  );

  test.each([
    { action: "created", installation: { id: 60 } },
    { action: "suspend", installation: { id: "60" } },
  ])("an unsupported installation event has no effect: %j", async (body) => {
    const { deliver, installations } = setup();
    expect(await deliver(JSON.stringify(body), { event: "installation" })).toBe(
      "accepted",
    );
    expect(installations).toEqual([]);
  });
});

const PUSH_BODY = JSON.stringify({
  ref: "refs/heads/main",
  repository: { id: 7, full_name: "acme/skills" },
  installation: { id: 60 },
});

describe("a push delivery", () => {
  test("hands on its installation, repository and ref, with the connections whose secret verified it", async () => {
    const { pushed, deliver } = setup();
    expect(await deliver(PUSH_BODY)).toBe("accepted");
    expect(pushed).toEqual([
      {
        connectionIds: ["c-1"],
        workspaceIds: ["w-1"],
        installationId: 60,
        repositoryId: 7,
        repository: "acme/skills",
        ref: "refs/heads/main",
        deliveryId: "d-1",
      },
    ]);
  });

  test("a signature no stored secret verifies hands nothing on, nor does a body changed after signing", async () => {
    const { pushed, deliver } = setup();
    expect(
      await deliver(PUSH_BODY, { signature: sign(PUSH_BODY, "x".repeat(32)) }),
    ).toBe("unauthorized");
    expect(
      await deliver(PUSH_BODY.replace('"id":60', '"id":61'), {
        signature: sign(PUSH_BODY),
      }),
    ).toBe("unauthorized");
    expect(pushed).toEqual([]);
  });

  test("another event, or a push without an installation, a repository or a ref, is accepted and hands nothing on", async () => {
    const { pushed, deliver } = setup();
    expect(await deliver(PUSH_BODY, { event: "ping" })).toBe("accepted");
    for (const body of [
      "not json",
      "null",
      JSON.stringify({ ref: "refs/heads/main", repository: { id: 7 } }),
      JSON.stringify({ ref: "refs/heads/main", installation: { id: 60 } }),
      JSON.stringify({ repository: { id: 7 }, installation: { id: 60 } }),
      JSON.stringify({
        ref: "refs/heads/main",
        repository: { id: "7" },
        installation: { id: 60 },
      }),
      JSON.stringify({
        ref: "refs/heads/main",
        repository: { id: 7 },
        installation: { id: 0 },
      }),
    ]) {
      expect(await deliver(body)).toBe("accepted");
    }
    expect(pushed).toEqual([]);
  });
});

describe("the counters a delivery meets", () => {
  type Logged = Parameters<GitHubWebhookLog["received"]>[0];
  function counted(
    options: {
      lookupOk?: boolean;
      admitOk?: boolean;
      pushFails?: Error;
      logFails?: Error;
    } = {},
  ) {
    const secret = randomBytes(24).toString("hex");
    /** The same App, connected in another workspace. */
    const otherSecret = randomBytes(24).toString("hex");
    const logged: Logged[] = [];
    const mismatched: string[][] = [];
    const logErrors: unknown[] = [];
    const calls: string[] = [];
    const pushed: GitHubPush[] = [];
    const installations: GitHubInstallationChange[] = [];
    const deliveries = createGitHubWebhookDeliveries({
      webhookSecrets: async (appId) => {
        calls.push(`read:${appId}`);
        return appId === 1234
          ? [
              { workspaceId: "w-1", connectionId: "c-1", secret },
              { workspaceId: "w-2", connectionId: "c-2", secret: otherSecret },
            ]
          : [];
      },
      pushed: async (push) => {
        if (options.pushFails) throw options.pushFails;
        pushed.push(push);
      },
      installationChanged: (change) => {
        installations.push(change);
      },
      log: {
        received: async (delivery) => {
          if (options.logFails) throw options.logFails;
          logged.push(delivery);
        },
        mismatched: async (connectionIds) => {
          if (options.logFails) throw options.logFails;
          mismatched.push(connectionIds);
        },
      },
      logFailed: (error) => logErrors.push(error),
      gate: {
        lookup: () => {
          calls.push("lookup");
          return options.lookupOk === false
            ? { ok: false, retryAfter: 7 }
            : { ok: true };
        },
        admit: async (appId) => {
          calls.push(`admit:${appId}`);
          return options.admitOk === false
            ? { ok: false, retryAfter: 9 }
            : { ok: true };
        },
      },
    });
    const deliver = (
      appId: string,
      signer = secret,
      event = "push",
      body = PUSH_BODY,
    ) =>
      deliveries.receive({
        appId,
        event,
        deliveryId: "d-1",
        signature: sign(body, signer),
        body: new TextEncoder().encode(body),
      });
    return {
      calls,
      pushed,
      installations,
      logged,
      mismatched,
      logErrors,
      otherSecret,
      deliver,
    };
  }

  const FROM = [{ workspaceId: "w-1", connectionId: "c-1" }];

  test("a delivery is logged for the connection whose secret signed it alone", async () => {
    for (const options of [{}, { admitOk: false }]) {
      const { logged, otherSecret, deliver } = counted(options);
      await deliver("1234");
      await deliver("1234", otherSecret);
      expect(logged.map((one) => one.connections)).toEqual([
        FROM,
        [{ workspaceId: "w-2", connectionId: "c-2" }],
      ]);
    }
  });

  test("a verified delivery is logged with its event, repository and what came of it, and nothing else", async () => {
    const { logged, deliver } = counted();
    await deliver("1234");
    await deliver("1234", undefined, "ping", '{"zen":"x"}');
    await deliver("1234", undefined, "push", "payload=%7B%7D");
    // Neither goes on a screen as sent.
    await deliver(
      "1234",
      undefined,
      "<b>push</b>",
      '{"repository":{"full_name":"acme/<b>"}}',
    );
    expect(logged).toEqual([
      {
        connections: FROM,
        event: "push",
        repository: "acme/skills",
        failure: null,
      },
      { connections: FROM, event: "ping", repository: null, failure: null },
      {
        connections: FROM,
        event: "push",
        repository: null,
        failure: "body_unreadable",
      },
      { connections: FROM, event: null, repository: null, failure: null },
    ]);
  });

  test("a delivery past the App's rate, or one this server fails on, is logged as failed", async () => {
    const limited = counted({ admitOk: false });
    await limited.deliver("1234");
    expect(limited.logged.map((one) => one.failure)).toEqual(["rate_limited"]);
    const pushFails = new Error("database down");
    const failing = counted({ pushFails });
    expect(await failing.deliver("1234").catch((error) => error)).toBe(
      pushFails,
    );
    expect(failing.logged).toEqual([
      {
        connections: FROM,
        event: "push",
        repository: "acme/skills",
        failure: "processing_failed",
      },
    ]);
  });

  test("a wrong signature is noted on the App's connections only, and never as a delivery", async () => {
    const { logged, mismatched, deliver } = counted();
    await deliver("1234", randomBytes(24).toString("hex"));
    await deliver("999");
    expect(mismatched).toEqual([["c-1", "c-2"]]);
    expect(logged).toEqual([]);
  });

  test("a log that cannot be written changes no answer", async () => {
    const logFails = new Error("database down");
    const { pushed, logErrors, deliver } = counted({ logFails });
    expect(await deliver("1234")).toBe("accepted");
    expect(await deliver("1234", randomBytes(24).toString("hex"))).toBe(
      "unauthorized",
    );
    await Bun.sleep(0);
    expect(pushed).toHaveLength(1);
    expect(logErrors).toEqual([logFails, logFails]);
  });

  test("a forged delivery is counted nowhere, and an unknown App's read is counted once before it", async () => {
    const { calls, deliver } = counted();
    expect(await deliver("1234", randomBytes(24).toString("hex"))).toBe(
      "unauthorized",
    );
    expect(await deliver("999")).toBe("unauthorized");
    expect(calls).toEqual(["lookup", "read:1234", "lookup", "read:999"]);
  });

  test("an App found once is read again without counting", async () => {
    const { calls, deliver } = counted();
    await deliver("1234");
    calls.length = 0;
    await deliver("1234", randomBytes(24).toString("hex"));
    expect(calls).toEqual(["read:1234"]);
  });

  test("past the secret-read cap an unknown App is refused before anything is read", async () => {
    const { calls, pushed, deliver } = counted({ lookupOk: false });
    expect(await deliver("1234")).toEqual({
      kind: "rate_limited",
      retryAfter: 7,
    });
    expect(calls).toEqual(["lookup"]);
    expect(pushed).toEqual([]);
  });

  test("a verified delivery past the App's rate hands nothing on", async () => {
    const { calls, pushed, deliver } = counted({ admitOk: false });
    expect(await deliver("1234")).toEqual({
      kind: "rate_limited",
      retryAfter: 9,
    });
    expect(calls).toEqual(["lookup", "read:1234", "admit:1234"]);
    expect(pushed).toEqual([]);
  });

  test("a signed installation event past the App rate limit does not change any installation", async () => {
    const { calls, installations, deliver } = counted({ admitOk: false });
    const body = JSON.stringify({
      action: "suspend",
      installation: { id: 60 },
    });
    expect(await deliver("1234", undefined, "installation", body)).toEqual({
      kind: "rate_limited",
      retryAfter: 9,
    });
    expect(calls).toEqual(["lookup", "read:1234", "admit:1234"]);
    expect(installations).toEqual([]);
  });
});
