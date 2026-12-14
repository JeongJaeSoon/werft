import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PTRACE_SCOPE_PATH,
  ptraceScopeWarningFor,
  readPtraceScope,
} from "./ptrace-scope.ts";

const docker = { backend: "local_docker" } as const;

function reading(text: string | null): () => string | null {
  return () => text;
}

describe("ptraceScopeWarningFor", () => {
  test("ptrace_scope 1 and above warn of nothing", () => {
    for (const text of ["1\n", "2\n", "3\n", "1"]) {
      expect(ptraceScopeWarningFor(docker, "linux", reading(text))).toBe(
        undefined,
      );
    }
  });

  test("ptrace_scope 0 names the exposure and the setting that ends it", () => {
    expect(ptraceScopeWarningFor(docker, "linux", reading("0\n"))).toBe(
      "kernel.yama.ptrace_scope is 0 on this host: a command an agent runs can read the memory of the engine that started it, model token included. Set it to 1 or higher (sysctl kernel.yama.ptrace_scope=1)",
    );
  });

  test("a kernel without Yama warns as unrestricted", () => {
    expect(ptraceScopeWarningFor(docker, "linux", reading(null))).toBe(
      `Yama is not active on this host (no ${PTRACE_SCOPE_PATH}): a command an agent runs can read the memory of the engine that started it, model token included. Enable Yama with ptrace_scope 1 or higher`,
    );
  });

  test("a value that is not a number warns rather than passing", () => {
    for (const text of ["", "\n", "one", "-1", "1.5"]) {
      expect(ptraceScopeWarningFor(docker, "linux", reading(text))).toStartWith(
        `${PTRACE_SCOPE_PATH} reads `,
      );
    }
  });

  test("a read that fails warns with the reason", () => {
    const warning = ptraceScopeWarningFor(docker, "linux", () => {
      throw new Error("EACCES: permission denied");
    });
    expect(warning).toBe(
      `Could not read ${PTRACE_SCOPE_PATH} (EACCES: permission denied): if ptrace is unrestricted on this host, a command an agent runs can read the memory of the engine that started it, model token included`,
    );
  });

  test("Kubernetes and a scheduler off Linux read nothing", () => {
    let reads = 0;
    const counted = () => {
      reads += 1;
      return "0";
    };
    expect(
      ptraceScopeWarningFor({ backend: "kubernetes" }, "linux", counted),
    ).toBe(undefined);
    expect(ptraceScopeWarningFor(docker, "darwin", counted)).toBe(undefined);
    expect(reads).toBe(0);
  });
});

describe("readPtraceScope", () => {
  const dir = mkdtempSync(join(tmpdir(), "ptrace-scope-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("a missing file is a kernel without Yama", () => {
    expect(readPtraceScope(join(dir, "missing"))).toBe(null);
  });

  test("a file present is read as it is", () => {
    const path = join(dir, "ptrace_scope");
    writeFileSync(path, "0\n");
    expect(readPtraceScope(path)).toBe("0\n");
  });

  test("any other failure is thrown, not taken for a missing file", () => {
    expect(() => readPtraceScope(dir)).toThrow("EISDIR");
  });
});
