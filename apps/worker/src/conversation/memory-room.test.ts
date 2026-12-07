import { describe, expect, test } from "bun:test";
import { cgroupMemoryBytes, memoryRoom } from "./memory-room.ts";

const MIB = 1024 * 1024;

describe("memoryRoom", () => {
  test("the default 2,560 MiB runs 8 turns at once", () => {
    expect(memoryRoom(2560 * MIB)).toEqual({
      turns: 8,
      memoryBytes: 2560 * MIB,
    });
  });

  test("8 GiB runs 30 turns at once", () => {
    expect(memoryRoom(8192 * MIB)).toEqual({
      turns: 30,
      memoryBytes: 8192 * MIB,
    });
  });

  test("with no memory bound read, 8", () => {
    expect(memoryRoom(null)).toEqual({
      turns: 8,
      memoryBytes: null,
      reason: "memory_unknown",
    });
  });

  test("600 MiB, too small for one engine beside the runtime, still runs 1", () => {
    expect(memoryRoom(600 * MIB)).toEqual({
      turns: 1,
      memoryBytes: 600 * MIB,
      reason: "memory_small",
    });
  });
});

describe("cgroupMemoryBytes", () => {
  const files =
    (entries: Record<string, string>) =>
    async (path: string): Promise<string> => {
      const body = entries[path];
      if (body === undefined) throw new Error(`ENOENT: ${path}`);
      return body;
    };

  test("reads cgroup v2's bound", async () => {
    expect(
      await cgroupMemoryBytes(
        files({ "/sys/fs/cgroup/memory.max": "2684354560\n" }),
      ),
    ).toBe(2684354560);
  });

  test("v2 with no bound is none", async () => {
    expect(
      await cgroupMemoryBytes(
        files({
          "/sys/fs/cgroup/memory.max": "max\n",
          "/sys/fs/cgroup/memory/memory.limit_in_bytes": "2684354560\n",
        }),
      ),
    ).toBeNull();
  });

  test("reads cgroup v1's bound when there is no v2 file", async () => {
    expect(
      await cgroupMemoryBytes(
        files({
          "/sys/fs/cgroup/memory/memory.limit_in_bytes": "2684354560\n",
        }),
      ),
    ).toBe(2684354560);
  });

  test("an empty v2 file is passed over for v1's bound", async () => {
    expect(
      await cgroupMemoryBytes(
        files({
          "/sys/fs/cgroup/memory.max": "\n",
          "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1073741824\n",
        }),
      ),
    ).toBe(1073741824);
  });

  test("v1 with no bound, written as near 2^63, is none", async () => {
    expect(
      await cgroupMemoryBytes(
        files({
          "/sys/fs/cgroup/memory/memory.limit_in_bytes":
            "9223372036854771712\n",
        }),
      ),
    ).toBeNull();
  });

  test("neither file, as outside a container, is none", async () => {
    expect(await cgroupMemoryBytes(files({}))).toBeNull();
  });
});
