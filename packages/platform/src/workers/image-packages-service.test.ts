import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  type ImagePackagesDigest,
  imagePackageListSchema,
  imagePackagesDigestSchema,
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createImagePackagesReadService } from "./image-packages-service.ts";
import type { KeptImagePackages } from "./ports/image-packages.ts";

const WORKSPACE = crypto.randomUUID();

const policy = createAuthorizationPolicy({
  identity: { reread: async (s) => ({ status: "ok", principal: s.principal }) },
});

function person(role: WorkspaceRole) {
  return callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    "r",
  );
}

// An agent's key holding every scope: it reads nothing of the workspace.
const agentKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...SESSION_SCOPE_VALUES],
  },
  { kind: "api" },
  "r",
  { creatorId: null, agentId: crypto.randomUUID() },
);

const digestOf = (text: string): ImagePackagesDigest =>
  imagePackagesDigestSchema.parse(
    createHash("sha256").update(text).digest("hex"),
  );

const NEWER: KeptImagePackages = {
  digest: digestOf(crypto.randomUUID()),
  packages: {
    python: { reportlab: "4.4.4" },
    system: { "poppler-utils": "25.03.0-5" },
    commands: ["pdftotext"],
  },
  reportedAt: new Date("2026-12-15T09:00:00.000Z"),
};
const OLDER: KeptImagePackages = {
  digest: digestOf(crypto.randomUUID()),
  packages: { python: {}, system: { git: "1:2.47.3-0+deb13u1" }, commands: [] },
  reportedAt: new Date("2026-12-01T09:00:00.000Z"),
};

function service(kept: KeptImagePackages[]) {
  let reads = 0;
  const read = createImagePackagesReadService({
    authorization: policy,
    store: {
      list: async () => {
        reads += 1;
        return kept;
      },
    },
  });
  return { read, reads: () => reads };
}

describe("createImagePackagesReadService.list", () => {
  test("an admin and a member read every list, in the store's order, times as ISO", async () => {
    for (const role of ["admin", "member"] as const) {
      const { read } = service([NEWER, OLDER]);
      const list = imagePackageListSchema.parse(await read.list(person(role)));
      expect({ role, list }).toEqual({
        role,
        list: {
          items: [
            {
              digest: NEWER.digest,
              reported_at: "2026-12-15T09:00:00.000Z",
              packages: NEWER.packages,
            },
            {
              digest: OLDER.digest,
              reported_at: "2026-12-01T09:00:00.000Z",
              packages: OLDER.packages,
            },
          ],
        },
      });
    }
  });

  test("before any worker handed a list in, the list is empty", async () => {
    const { read } = service([]);
    expect(await read.list(person("member"))).toEqual({ items: [] });
  });

  test("an agent's key is refused before the store is read", async () => {
    const { read, reads } = service([NEWER]);
    await expect(read.list(agentKey)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(reads()).toBe(0);
  });
});
