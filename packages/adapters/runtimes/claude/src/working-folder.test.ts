import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "./driver.ts";
import { buildSdkOptions } from "./runtime.ts";
import { TurnLedger } from "./turn-ledger.ts";
import { workingFolder } from "./working-folder.ts";

let base: string;
let workspace: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "working-folder-"));
  workspace = join(base, "workspace");
  await mkdir(join(workspace, "payments", "api"), { recursive: true });
  await mkdir(join(workspace, "..hidden"));
  await mkdir(join(base, "workspace-other"));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("workingFolder", () => {
  test("names a folder of the workspace from its top, never by its whole path", () => {
    expect(workingFolder(workspace, workspace)).toBe(".");
    expect(workingFolder(workspace, `${workspace}/`)).toBe(".");
    expect(workingFolder(workspace, join(workspace, "payments"))).toBe(
      "payments",
    );
    expect(workingFolder(workspace, join(workspace, "payments", "api"))).toBe(
      "payments/api",
    );
    expect(workingFolder(workspace, join(workspace, "..hidden"))).toBe(
      "..hidden",
    );
  });

  test("a place outside the workspace has no name, a neighbour of a like name included", () => {
    for (const outside of [base, join(base, "workspace-other"), "/"]) {
      expect(workingFolder(workspace, outside)).toBeNull();
    }
  });

  test("a link is where it leads, on either side", async () => {
    await symlink(join(base, "workspace-other"), join(workspace, "out"));
    await symlink(workspace, join(base, "link"));
    expect(workingFolder(workspace, join(workspace, "out"))).toBeNull();
    expect(workingFolder(join(base, "link"), join(workspace, "payments"))).toBe(
      "payments",
    );
  });

  test("a folder that is gone keeps the name it had", () => {
    expect(workingFolder("/gone/workspace", "/gone/workspace/a")).toBe("a");
  });
});

describe("the folder a person is asked about", () => {
  /** The gates of a run, and what it asked people. */
  function gates() {
    const asked: PermissionRequest[] = [];
    const options = buildSdkOptions(
      {
        claudeConfigDir: "/tenant/config",
        classifierApproval: true,
        correlationId: "working-folder",
        mode: "new",
        cwd: workspace,
        home: "/tenant/home",
        model: "primary",
        permissionMode: "auto",
        profile: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "api_key", value: "placeholder" },
          principal: { ownerScope: "owner-a" },
        },
        tools: ["Bash"],
      },
      {
        onPermission: async (request) => {
          asked.push(request);
          return { behavior: "deny", message: "no" };
        },
      },
      new TurnLedger("s1"),
      new AbortController(),
    );
    const { signal } = new AbortController();
    const hook = (
      event: "PreToolUse" | "PostToolUse" | "PermissionDenied",
      id: string,
      command: string,
      cwd?: string,
    ) =>
      options.hooks?.[event]?.[0]?.hooks[0]?.(
        {
          hook_event_name: event,
          tool_name: "Bash",
          tool_input: { command },
          tool_use_id: id,
          reason: "Looks risky",
          ...(cwd === undefined ? {} : { cwd }),
        } as never,
        id,
        { signal },
      );
    const ask = (id: string, command: string) =>
      options.canUseTool?.("Bash", { command }, {
        requestId: `request-${id}`,
        signal,
        toolUseID: id,
      } as never);
    return { asked, ask, hook };
  }
  const folders = (asked: PermissionRequest[]) =>
    asked.map(({ toolUseId, folder }) => [toolUseId, folder]);

  test("is the one the call itself was made in, not where another was", async () => {
    const { asked, ask, hook } = gates();
    await hook("PreToolUse", "a", "one", join(workspace, "payments"));
    await hook("PreToolUse", "b", "two", workspace);
    await hook("PreToolUse", "c", "three", base);
    await ask("b", "two");
    await ask("a", "one");
    await ask("c", "three");
    expect(folders(asked)).toEqual([
      ["b", "."],
      ["a", "payments"],
      ["c", null],
    ]);
  });

  test("is named for a call auto mode refused", async () => {
    const { asked, hook } = gates();
    await hook("PermissionDenied", "a", "one", join(workspace, "payments"));
    await hook("PermissionDenied", "b", "two", base);
    expect(folders(asked)).toEqual([
      ["a", "payments"],
      ["b", null],
    ]);
  });

  test("is left out when the engine did not say, and forgotten once the call settled", async () => {
    const { asked, ask, hook } = gates();
    await hook("PreToolUse", "a", "one");
    await ask("a", "one");
    await hook("PermissionDenied", "b", "two");
    await hook("PreToolUse", "c", "three", workspace);
    await hook("PostToolUse", "c", "three", workspace);
    await ask("c", "three");
    expect(asked).toHaveLength(3);
    for (const request of asked) expect(request).not.toHaveProperty("folder");
  });
});
