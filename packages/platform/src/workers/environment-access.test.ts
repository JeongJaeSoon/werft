import { describe, expect, test } from "bun:test";
import { mint } from "@werft-ai/system";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  environmentObjectKey,
  environmentScope,
  type PreparationRun,
} from "../environments/index.ts";
import { hashToken } from "../token-hash.ts";
import { environmentGrants } from "./environment-access.ts";

const ID = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6d";
const OTHER = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6e";
const TOKEN = mint("environmentToken");
const SESSION_TOKEN = mint("runToken");

type Gateway = Parameters<typeof environmentGrants>[0];

function grants(
  of: { fetched?: boolean; ended?: boolean; mayRead?: boolean } = {},
) {
  const asked: unknown[] = [];
  const session = { session_id: "ses_1", attempt_id: "att_1" };
  const gateway = {
    authorizeEgress: async () => ({ ...session, upstream: {} }),
    authorizePackagesEgress: async () => ({ ...session, upstream: {} }),
    authorizeObjectAccess: async () => ({ ...session, scope: "sessions/1/" }),
  } as unknown as Gateway;
  const run: PreparationRun = {
    id: ID,
    workspaceId: "ws",
    repositoryId: "web",
    commitSha: "c".repeat(40),
    plan: { commands: ["bun install"], env: {}, tools: [], hash: "h" },
    fetched: of.fetched === true,
  };
  const granting = environmentGrants(gateway, {
    runs: {
      run: async (hash) =>
        !of.ended && Buffer.from(hash).equals(hashToken(TOKEN)) ? run : null,
    },
    mayRead: async (which) => {
      asked.push(which);
      return of.mayRead === true;
    },
    catalog: {
      repositories: { web: { url: "https://github.com/acme/web.git" } },
    } as unknown as SessionCatalog,
    github: {
      environmentRead: async () => ({
        username: "x-access-token",
        password: "read-only",
      }),
    },
    minReleaseAgeDays: async () => 7,
  });
  return { granting, asked };
}

const refusal = (asking: Promise<unknown>) =>
  asking.then(
    () => null,
    ({ status }: { status: number }) => status,
  );

describe("a preparation's token", () => {
  test("reaches the public registries, held to the age a release must have", async () => {
    const { granting } = grants();
    expect(
      await granting.authorizePackagesEgress({ token: TOKEN, registry: "npm" }),
    ).toMatchObject({
      session_id: ID,
      upstream: { url: "https://registry.npmjs.org", headers: [] },
      min_release_age_days: 7,
    });
  });

  test("leaves the copy of Maven Central to the proxy's own question", async () => {
    const { granting } = grants();
    const asked = { token: TOKEN, registry: "maven-copy" } as const;
    expect(await refusal(granting.authorizePackagesEgress(asked))).toBe(403);
    expect(
      await refusal(
        granting.authorizePackagesEgress({ ...asked, regrant: true }),
      ),
    ).toBeNull();
  });

  test("reads its own repository, and no other, and pushes to none", async () => {
    const { granting } = grants();
    const ask = (over: object) =>
      granting.authorizeEgress({
        token: TOKEN,
        purpose: "repository",
        ...over,
      });
    expect(await ask({ repository_id: "web" })).toMatchObject({
      upstream: { url: "https://github.com/acme/web.git" },
    });
    expect(await refusal(ask({ repository_id: "api" }))).toBe(403);
    expect(await refusal(ask({ push: true }))).toBe(403);
    expect(await refusal(ask({ purpose: "provider" }))).toBe(403);
  });

  test("does not reach its repository again once that is fetched", async () => {
    const { granting } = grants({ fetched: true });
    expect(
      await refusal(
        granting.authorizeEgress({ token: TOKEN, purpose: "repository" }),
      ),
    ).toBe(403);
  });

  test("reaches its own file's place alone, whatever it asks for", async () => {
    const { granting } = grants();
    for (const key of [environmentObjectKey(OTHER), "sessions/1/manifest"]) {
      expect(
        await granting.authorizeObjectAccess({
          token: TOKEN,
          request: { method: "PUT", target: `/bucket/${key}` },
        }),
      ).toMatchObject({ scope: environmentScope(ID) });
    }
  });

  test("reaches nothing once it ended", async () => {
    const { granting } = grants({ ended: true });
    expect(
      await refusal(
        granting.authorizePackagesEgress({ token: TOKEN, registry: "npm" }),
      ),
    ).toBe(401);
  });
});

describe("a session's token", () => {
  const ask = (
    { granting }: ReturnType<typeof grants>,
    method: string,
    key = environmentObjectKey(ID),
  ) =>
    granting.authorizeObjectAccess({
      token: SESSION_TOKEN,
      request: { method, target: `/bucket/${key}?x-id=GetObject` },
    });

  test("reads a preparation's file only where it may start from it", async () => {
    const may = grants({ mayRead: true });
    expect(await ask(may, "GET")).toMatchObject({
      session_id: "ses_1",
      scope: environmentScope(ID),
    });
    expect(may.asked).toEqual([
      { sessionId: "ses_1", attemptId: "att_1", environmentId: ID },
    ]);
    expect(await refusal(ask(grants(), "GET"))).toBe(403);
  });

  test("writes none, though it may read it", async () => {
    expect(await refusal(ask(grants({ mayRead: true }), "PUT"))).toBe(403);
  });

  test("reaches its own objects as before", async () => {
    expect(await ask(grants(), "PUT", "sessions/1/manifest")).toMatchObject({
      scope: "sessions/1/",
    });
  });
});
