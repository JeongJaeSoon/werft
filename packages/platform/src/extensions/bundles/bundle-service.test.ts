import { describe, expect, test } from "bun:test";
import { packBundleTar } from "@werft-ai/runtime-core";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { inProcessSkillGate } from "../../testing/skill-gate.ts";
import type {
  ExtensionBundle,
  ExtensionBundleStore,
  RegisterExtensionBundleResult,
} from "../ports/extension-bundle-store.ts";
import type { SkillRepositoryTrigger } from "../ports/skill-repository-store.ts";
import { plainTextHostExtractor } from "../skills/skill-checks.ts";
import { gateSkillVersion } from "../skills/skill-gate.ts";
import {
  BundleIntegrityError,
  bundleObjectKey,
  createExtensionBundleService,
} from "./bundle-service.ts";
import type { BundleInputFile } from "./bundle-validator.ts";
import type { ScheduledCheck, SecretFinding } from "./secret-scan.ts";

const WS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DENIED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const text = (value: string) => new TextEncoder().encode(value);
const file = (path: string, content: string): BundleInputFile => ({
  path,
  kind: "file",
  mode: 0o644,
  bytes: text(content),
});
const skill = `---\nname: research\ndescription: Use for research\n---\nDo it.\n`;
const clean = () => [file("skills/research/SKILL.md", skill)];
const principal = (ownerId: string) => ({ ownerId });

/** Rows only; the Postgres store's behaviour is in extension-bundles.integration.test.ts. */
function fakeStore() {
  const rows: ExtensionBundle[] = [];
  const store: ExtensionBundleStore = {
    async find(workspaceId, id) {
      return (
        rows.find((r) => r.workspaceId === workspaceId && r.id === id) ?? null
      );
    },
    async findByDigest(workspaceId, digest) {
      return (
        rows.find(
          (r) => r.workspaceId === workspaceId && r.digest === digest,
        ) ?? null
      );
    },
    async list(workspaceId) {
      return rows.filter((r) => r.workspaceId === workspaceId);
    },
    async mayManage({ principal }) {
      return principal.ownerId === DENIED ? "outranked" : "ok";
    },
    async recordRefusal() {},
    async keepDecision() {},
    async register(input): Promise<RegisterExtensionBundleResult> {
      const existing = rows.find(
        (r) => r.workspaceId === input.workspaceId && r.digest === input.digest,
      );
      if (existing) return { outcome: "already_registered", bundle: existing };
      const bundle: ExtensionBundle = {
        id: input.id,
        workspaceId: input.workspaceId,
        name: input.name,
        digest: input.digest,
        label: input.label,
        source: input.source,
        git: null,
        sizeBytes: input.sizeBytes,
        manifest: input.manifest,
        review: "pending",
        registeredBy: "u1",
        registeredAt: new Date(0),
        reviewedBy: null,
        reviewedAt: null,
        version: input.skill === true ? 1 : null,
        archivedAt: null,
        current: false,
        gate: null,
        gateAutoApproved: false,
      };
      rows.push(bundle);
      return { outcome: "registered", bundle, receiptId: input.receiptId };
    },
    async review() {
      return { outcome: "not_found" };
    },
    async recordAttachment() {
      return { outcome: "bundle_not_found" };
    },
    async archive() {
      return { outcome: "not_found" };
    },
    async revert() {
      return { outcome: "not_found" };
    },
    async listAttachments() {
      return [];
    },
    async repositorySkills() {
      return new Map();
    },
    agentsUsing: async () => new Map(),
  };
  return { store, rows };
}

function setup(options: { gate?: boolean } = {}) {
  const { store, rows } = fakeStore();
  const objects = createMemoryCheckpointObjectStore();
  let n = 0;
  const service = createExtensionBundleService({
    store,
    objects,
    hosts: plainTextHostExtractor,
    ...(options.gate === false ? {} : { gate: inProcessSkillGate() }),
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  });
  return { service, rows, objects, store };
}

const register = (
  service: ReturnType<typeof setup>["service"],
  files: BundleInputFile[],
  workspace = WS_A,
) =>
  service.register({
    principal: principal(workspace),
    slug: "acme",
    files,
    label: "Acme research",
    source: "upload",
  });

describe("register", () => {
  test("stores the tar under the workspace's key and the row under its digest", async () => {
    const { service, rows, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const key = bundleObjectKey(WS_A, result.bundle.digest);
    expect(key).toBe(`workspaces/${WS_A}/bundles/${result.bundle.digest}.tar`);
    expect(objects.keys()).toEqual([key]);
    expect(rows).toHaveLength(1);
  });

  test("the version's size is its files' added up, not the archive's", async () => {
    const { service, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const { digest, sizeBytes } = result.bundle;
    const files = (await service.read(WS_A, digest))?.files ?? [];
    expect(files.length).toBeGreaterThan(1);
    expect(sizeBytes).toBe(
      files.reduce((sum, { bytes }) => sum + bytes.byteLength, 0),
    );
    const tar = await objects.get(bundleObjectKey(WS_A, digest));
    expect(tar?.byteLength).toBeGreaterThan(sizeBytes);
  });

  test.each([
    ["hooks/hooks.json", "{}"],
    ["skills/research/hooks/hooks.json", "{}"],
    [".mcp.json", "{}"],
    ["skills/research/.mcp.json", "{}"],
    ["bin/run", "#!/bin/sh\n"],
    ["skills/research/bin/run", "#!/bin/sh\n"],
  ])("a bundle carrying %s cannot be stored", async (path, content) => {
    const { service, rows, objects } = setup();
    const result = await register(service, [...clean(), file(path, content)]);
    expect(result.outcome).toBe("rejected");
    expect(rows).toEqual([]);
    expect(objects.keys()).toEqual([]);
  });

  test("a bundle whose rebuilt tree would pass the file limit is refused, not stored unreadable", async () => {
    const { service, rows, objects } = setup();
    // 256 files in: the validator accepts them, then adds plugin.json.
    const files = [
      ...clean(),
      ...Array.from({ length: 255 }, (_, i) =>
        file(`skills/research/notes-${i}.md`, `n${i}\n`),
      ),
    ];
    const result = await register(service, files);
    expect(result.outcome).toBe("rejected");
    expect(rows).toEqual([]);
    expect(objects.keys()).toEqual([]);
    // One fewer fits, and reads back.
    const fits = await register(service, files.slice(0, 255));
    if (fits.outcome !== "registered") throw new Error(fits.outcome);
    expect((await service.read(WS_A, fits.bundle.digest))?.files).toHaveLength(
      256,
    );
  });

  test("an actor who may not manage bundles leaves no object behind", async () => {
    const { service, rows, objects } = setup();
    const result = await register(service, clean(), DENIED);
    expect(result.outcome).toBe("outranked");
    expect(rows).toEqual([]);
    expect(objects.keys()).toEqual([]);
  });

  test("the same content again is the same version and writes nothing new", async () => {
    const { service, rows, objects } = setup();
    const first = await register(service, clean());
    const second = await register(service, [...clean()].reverse());
    expect(first.outcome).toBe("registered");
    expect(second.outcome).toBe("already_registered");
    expect(rows).toHaveLength(1);
    expect(objects.keys()).toHaveLength(1);
  });

  test("the same content in two workspaces is two objects", async () => {
    const { service, objects } = setup();
    await register(service, clean(), WS_A);
    await register(service, clean(), WS_B);
    expect(objects.keys()).toHaveLength(2);
  });
});

describe("read", () => {
  test("returns the validated bundle for its own workspace only", async () => {
    const { service } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const digest = result.bundle.digest;
    expect((await service.read(WS_A, digest))?.digest).toBe(digest);
    expect(await service.read(WS_B, digest)).toBeNull();
  });

  test("a command slot is refused as a skill is registered, and a version stored with one is still read and handed out", async () => {
    const { service } = setup();
    const files = [
      file(
        "skills/acme/SKILL.md",
        "---\nname: acme\ndescription: Use for acme\n---\n1. Files:\n\n   ```!\n   ls\n   ```\n",
      ),
    ];
    const registering = {
      principal: principal(WS_A),
      slug: "acme",
      files,
      label: "acme",
      source: "upload",
    } as const;
    expect(await service.register({ ...registering, skill: true })).toEqual({
      outcome: "rejected",
      issues: [
        {
          path: "skills/acme/SKILL.md",
          code: "dynamic_context",
          message: expect.stringContaining("Line 7 "),
        },
      ],
    });
    const stored = await service.register(registering);
    if (stored.outcome !== "registered") throw new Error(stored.outcome);
    const { digest } = stored.bundle;
    expect((await service.read(WS_A, digest))?.digest).toBe(digest);
    expect(await service.archive(WS_A, digest)).toBeInstanceOf(Uint8Array);
  });

  test("an object swapped under the digest fails closed", async () => {
    const { service, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const key = bundleObjectKey(WS_A, result.bundle.digest);
    await objects.overwrite(
      key,
      packBundleTar([
        {
          path: "skills/research/SKILL.md",
          mode: 0o644,
          bytes: text(skill.replace("Do it.", "Do something else.")),
        },
      ]),
    );
    await expect(service.read(WS_A, result.bundle.digest)).rejects.toThrow(
      BundleIntegrityError,
    );
  });

  test("a tar that gained hooks after it was stored fails closed", async () => {
    const { service, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    await objects.overwrite(
      bundleObjectKey(WS_A, result.bundle.digest),
      packBundleTar([
        { path: "skills/research/SKILL.md", mode: 0o644, bytes: text(skill) },
        { path: "hooks/hooks.json", mode: 0o644, bytes: text("{}") },
      ]),
    );
    await expect(service.read(WS_A, result.bundle.digest)).rejects.toThrow(
      "no longer validates",
    );
  });

  test("a version whose name changed since it was stored still reads under the slug it was stored with", async () => {
    const { service, rows } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const [row] = rows;
    if (row === undefined) throw new Error("no row");
    row.name = "renamed";
    expect((await service.read(WS_A, result.bundle.digest))?.digest).toBe(
      result.bundle.digest,
    );
  });

  test("a missing object fails closed", async () => {
    const { service, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    objects.remove(bundleObjectKey(WS_A, result.bundle.digest));
    await expect(service.read(WS_A, result.bundle.digest)).rejects.toThrow(
      "missing",
    );
  });

  test("a garbage object fails closed", async () => {
    const { service, objects } = setup();
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    await objects.overwrite(
      bundleObjectKey(WS_A, result.bundle.digest),
      new Uint8Array(512).fill(7),
    );
    await expect(service.read(WS_A, result.bundle.digest)).rejects.toThrow(
      BundleIntegrityError,
    );
  });
});

describe("review", () => {
  test("an approval asks GitHub first: a repository it no longer answers for is refused before anything is written; a rejection is not asked", async () => {
    const { store, rows } = fakeStore();
    const reviewed: string[] = [];
    let access: "readable" | "unreadable" | "not_repository" = "unreadable";
    const asked: string[] = [];
    const service = createExtensionBundleService({
      store: {
        ...store,
        async review(input) {
          reviewed.push(input.review);
          return { outcome: "not_found" };
        },
      },
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
      repositoryAccess: async (_workspaceId, name) => {
        asked.push(name);
        return access;
      },
    });
    const result = await register(service, clean());
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const review = (decision: "approved" | "rejected") =>
      service.review({
        principal: principal(WS_A),
        bundleId: result.bundle.id,
        review: decision,
      });
    expect(await review("approved")).toEqual({
      outcome: "repository_unreadable",
    });
    expect(reviewed).toEqual([]);
    await review("rejected");
    expect(reviewed).toEqual(["rejected"]);
    for (access of ["readable", "not_repository"] as const)
      await review("approved");
    expect(reviewed).toEqual(["rejected", "approved", "approved"]);
    expect(asked).toEqual(Array(3).fill(rows[0]?.name));
  });
});

describe("bundleObjectKey", () => {
  test("refuses an id or digest that could add a path segment", () => {
    const digest = "a".repeat(64);
    expect(() => bundleObjectKey(`${WS_A}/../${WS_B}`, digest)).toThrow();
    expect(() => bundleObjectKey(WS_A.toUpperCase(), digest)).toThrow();
    expect(() => bundleObjectKey(WS_A, `${digest}/../x`)).toThrow();
    expect(() => bundleObjectKey(WS_A, "A".repeat(64))).toThrow();
  });
});

describe("a version of a registered repository's skill", () => {
  const basis = {
    skillRepositoryId: WS_B,
    skillId: WS_B,
    generation: 1,
    leaseToken: "t",
    grantId: WS_B,
    trigger: { kind: "enable" as const, userId: null },
    treeSha: "c".repeat(40),
    rootFiles: ["LICENSE"],
  };

  function gated() {
    const { store, rows } = fakeStore();
    const objects = createMemoryCheckpointObjectStore();
    const seen: Array<Parameters<ExtensionBundleStore["register"]>[0]> = [];
    const write = store.register;
    store.register = async (input) => {
      seen.push(input);
      return write(input);
    };
    const state = {
      runs: 0,
      findings: [] as SecretFinding[],
      answers: true,
      scheduled: [] as Array<ScheduledCheck | undefined>,
    };
    const service = createExtensionBundleService({
      store,
      objects,
      hosts: plainTextHostExtractor,
      gate: {
        runner: {
          async run(input, scheduled) {
            state.runs += 1;
            state.scheduled.push(scheduled);
            return state.answers
              ? { kind: "judged", result: gateSkillVersion(input) }
              : { kind: "failed", reason: "timeout" };
          },
        },
        secrets: {
          async scan(_files, scheduled) {
            state.scheduled.push(scheduled);
            return { kind: "scanned", findings: state.findings };
          },
        },
        allowedHosts: async () => new Set(),
        pythonModules: async () => null,
      },
    });
    const check = (
      body = "Do it.",
      trigger: SkillRepositoryTrigger = basis.trigger,
    ) =>
      service.register({
        principal: principal(WS_A),
        slug: "research",
        files: [
          file("skills/research/SKILL.md", skill.replace("Do it.", body)),
        ],
        label: "research",
        source: "github",
        skill: true,
        git: {
          location: {
            repositoryId: 7,
            path: "skills/research",
            ref: "main",
            commit: "a".repeat(40),
          },
          trigger: { kind: "register", deliveryId: null, userId: null },
          checkedAt: new Date(0),
          repository: { ...basis, trigger },
        },
      });
    return { rows, objects, seen, state, check };
  }

  test("is judged before anything is stored: what the gate blocks leaves no object and no row", async () => {
    const { rows, objects, seen, state, check } = gated();
    state.findings = [
      { rule: "generic-api-key", path: "skills/research/SKILL.md", line: 5 },
    ];
    expect(await check()).toEqual({
      outcome: "blocked",
      blocks: [
        {
          rule: "secret",
          paths: ["skills/research/SKILL.md:5"],
          samples: ["generic-api-key"],
        },
      ],
    });
    expect(objects.keys()).toEqual([]);
    expect(rows).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("only the push's and the daily check wait behind the rest for the gate and the scan, each as its own", async () => {
    const { state, check } = gated();
    expect(
      (await check("Daily.", { kind: "daily", userId: null })).outcome,
    ).toBe("registered");
    expect(state.scheduled).toEqual(["daily", "daily"]);
    state.scheduled = [];
    await check("By push.", { kind: "push", userId: null });
    expect(state.scheduled).toEqual(["push", "push"]);
    for (const kind of ["register", "manual", "enable", "ref"] as const) {
      state.scheduled = [];
      await check(`By ${kind}.`, { kind, userId: null });
      expect(state.scheduled).toEqual([undefined, undefined]);
    }
  });

  test("a gate with no answer is no pass, and nothing is stored", async () => {
    const { rows, objects, state, check } = gated();
    state.answers = false;
    expect(await check()).toEqual({
      outcome: "gate_unavailable",
      detail: "gate timeout",
    });
    expect(objects.keys()).toEqual([]);
    expect(rows).toEqual([]);
  });

  test("what passes is written with what it was judged against and what the gate noted", async () => {
    const { rows, seen, check } = gated();
    expect((await check()).outcome).toBe("registered");
    expect(seen[0]?.git?.repository).toEqual({
      skillRepositoryId: WS_B,
      skillId: WS_B,
      generation: 1,
      leaseToken: "t",
      grantId: WS_B,
      trigger: { kind: "enable", userId: null },
      treeSha: "c".repeat(40),
      gate: {
        baselineId: null,
        warnings: [expect.objectContaining({ rule: "license_missing" })],
        notices: [],
      },
    });
    // The next content is judged against the last approved version.
    const [first] = rows;
    if (!first) throw new Error("no row");
    first.review = "approved";
    expect((await check("Do more.")).outcome).toBe("registered");
    expect(seen[1]?.git?.repository?.gate?.baselineId).toBe(first.id);
  });

  test("content a version holds is judged again only while that version waits", async () => {
    const { rows, seen, state, check } = gated();
    await check();
    const [row] = rows;
    if (!row) throw new Error("no row");
    // Waiting, as a host from before repositories leaves one.
    await check();
    expect(state.runs).toBe(2);
    expect(seen[1]?.git?.repository?.gate).not.toBeNull();
    // Approved by the gate alone on an earlier host and no longer current:
    // judged again, for it waits for a manager once more.
    row.review = "approved";
    row.gateAutoApproved = true;
    await check();
    expect(state.runs).toBe(3);
    expect(seen.at(-1)?.git?.repository?.gate).not.toBeNull();
    row.gateAutoApproved = false;
    row.reviewedBy = "u1";
    row.gate = {
      digest: row.digest,
      baselineId: null,
      generation: 1,
      grantId: WS_B,
      treeSha: "c".repeat(40),
      commit: "a".repeat(40),
      at: new Date(0),
      warnings: [],
      notices: [],
    };
    for (const review of ["approved", "rejected"] as const) {
      row.review = review;
      await check();
      expect(state.runs).toBe(3);
      expect(seen.at(-1)?.git?.repository?.gate).toBeNull();
    }
    row.review = "pending";
    row.archivedAt = new Date(0);
    await check();
    expect(state.runs).toBe(3);
    expect(seen.at(-1)?.git?.repository?.gate).toBeNull();
  });

  describe("judged against its own workspace's hosts", () => {
    const ALLOWED: Record<string, string[]> = {
      [WS_A]: ["api.example.com"],
      [WS_B]: ["docs.example.com"],
    };

    function perWorkspace() {
      const { store, rows } = fakeStore();
      const seen: Array<Parameters<ExtensionBundleStore["register"]>[0]> = [];
      const write = store.register;
      store.register = async (input) => {
        seen.push(input);
        return write(input);
      };
      const given: string[][] = [];
      const service = createExtensionBundleService({
        store,
        objects: createMemoryCheckpointObjectStore(),
        hosts: plainTextHostExtractor,
        gate: {
          runner: {
            async run(input) {
              given.push([...input.allowedHosts]);
              return { kind: "judged", result: gateSkillVersion(input) };
            },
          },
          secrets: {
            async scan() {
              return { kind: "scanned", findings: [] };
            },
          },
          allowedHosts: async (workspaceId) => {
            const hosts = ALLOWED[workspaceId];
            if (hosts === undefined) throw new Error("no such workspace");
            return new Set(hosts);
          },
          pythonModules: async () => null,
        },
      });
      return { service, rows, seen, given };
    }

    test("an upload, and its approval while it waits", async () => {
      const { service, given } = perWorkspace();
      for (const workspace of [WS_A, WS_B]) {
        const result = await register(service, clean(), workspace);
        if (result.outcome !== "registered") throw new Error(result.outcome);
        // Judged again on approval; the fake store then finds no row.
        expect(
          await service.review({
            principal: principal(workspace),
            bundleId: result.bundle.id,
            review: "approved",
          }),
        ).toEqual({ outcome: "not_found" });
      }
      expect(given).toEqual([
        ALLOWED[WS_A],
        ALLOWED[WS_A],
        ALLOWED[WS_B],
        ALLOWED[WS_B],
      ] as string[][]);
    });

    test("a repository version: a script's host passes in the workspace that allows it and is flagged in the one that does not", async () => {
      const { service, seen, given } = perWorkspace();
      for (const workspace of [WS_A, WS_B]) {
        const result = await service.register({
          principal: principal(workspace),
          slug: "research",
          files: [
            file("skills/research/SKILL.md", skill),
            file(
              "skills/research/scripts/fetch.sh",
              "#!/bin/sh\ncurl https://api.example.com/v1\n",
            ),
          ],
          label: "research",
          source: "github",
          skill: true,
          git: {
            location: {
              repositoryId: 7,
              path: "skills/research",
              ref: "main",
              commit: "a".repeat(40),
            },
            trigger: { kind: "register", deliveryId: null, userId: null },
            checkedAt: new Date(0),
            repository: basis,
          },
        });
        expect(result.outcome).toBe("registered");
      }
      expect(given).toEqual([ALLOWED[WS_A], ALLOWED[WS_B]] as string[][]);
      expect(
        seen.map((input) =>
          (input.git?.repository?.gate?.warnings ?? [])
            .filter((warning) => warning.rule === "host_not_allowlisted")
            .flatMap((warning) => warning.samples),
        ),
      ).toEqual([[], ["api.example.com"]]);
    });
  });

  test("is refused by a service that was given no gate, and so is an upload", async () => {
    const { service, rows } = setup({ gate: false });
    await expect(register(service, clean())).rejects.toThrow("needs the gate");
    await expect(
      service.register({
        principal: principal(WS_A),
        slug: "research",
        files: clean(),
        label: "research",
        source: "github",
        skill: true,
        git: {
          location: {
            repositoryId: 7,
            path: "skills/research",
            ref: "main",
            commit: "a".repeat(40),
          },
          trigger: { kind: "register", deliveryId: null, userId: null },
          checkedAt: new Date(0),
          repository: basis,
        },
      }),
    ).rejects.toThrow("needs the gate");
    expect(rows).toEqual([]);
  });
});
