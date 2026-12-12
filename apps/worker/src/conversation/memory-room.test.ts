import { describe, expect, test } from "bun:test";
import { cgroupMemoryBytes, memoryRoom } from "./memory-room.ts";

const MIB = 1024 * 1024;

describe("memoryRoom", () => {
  test.each([
    [
      "the default 2,560 MiB runs 8 turns at once",
      2560 * MIB,
      { turns: 8, memoryBytes: 2560 * MIB },
    ],
    [
      "8 GiB runs 30 turns at once",
      8192 * MIB,
      { turns: 30, memoryBytes: 8192 * MIB },
    ],
    [
      "with no memory bound read, 8",
      null,
      { turns: 8, memoryBytes: null, reason: "memory_unknown" },
    ],
    [
      "600 MiB, too small for one engine beside the runtime, still runs 1",
      600 * MIB,
      { turns: 1, memoryBytes: 600 * MIB, reason: "memory_small" },
    ],
  ] as const)("%s", (_name, memoryBytes, expected) => {
    expect(memoryRoom(memoryBytes)).toEqual(expected);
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

  test.each([
    [
      "reads cgroup v2's bound",
      { "/sys/fs/cgroup/memory.max": "2684354560\n" },
      2684354560,
    ],
    [
      "v2 with no bound is none",
      {
        "/sys/fs/cgroup/memory.max": "max\n",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "2684354560\n",
      },
      null,
    ],
    [
      "reads cgroup v1's bound when there is no v2 file",
      { "/sys/fs/cgroup/memory/memory.limit_in_bytes": "2684354560\n" },
      2684354560,
    ],
    [
      "an empty v2 file is passed over for v1's bound",
      {
        "/sys/fs/cgroup/memory.max": "\n",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1073741824\n",
      },
      1073741824,
    ],
    [
      "v1 with no bound, written as near 2^63, is none",
      {
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
      },
      null,
    ],
    ["neither file, as outside a container, is none", {}, null],
  ])("%s", async (_name, entries, expected) => {
    expect(await cgroupMemoryBytes(files(entries))).toBe(expected);
  });
});
