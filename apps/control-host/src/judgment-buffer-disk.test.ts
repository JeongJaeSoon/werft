import { describe, expect, test } from "bun:test";
import { judgmentBufferDiskBytesFromEnv } from "./judgment-buffer-disk.ts";

describe("the judgment buffer's disk setting", () => {
  test("unset or blank is 1 GiB", () => {
    expect(judgmentBufferDiskBytesFromEnv({})).toBe(1_073_741_824);
    expect(
      judgmentBufferDiskBytesFromEnv({ JUDGMENT_BUFFER_DISK_MB: " " }),
    ).toBe(1_073_741_824);
  });

  test("a whole number of MiB is that many", () => {
    expect(
      judgmentBufferDiskBytesFromEnv({ JUDGMENT_BUFFER_DISK_MB: "1" }),
    ).toBe(1_048_576);
    expect(
      judgmentBufferDiskBytesFromEnv({ JUDGMENT_BUFFER_DISK_MB: "4096" }),
    ).toBe(4_294_967_296);
  });

  test.each(["0", "-5", "1.5", "1e3", "lots", "99999999999"])(
    "%s is refused, not read as some other size",
    (raw) => {
      expect(() =>
        judgmentBufferDiskBytesFromEnv({ JUDGMENT_BUFFER_DISK_MB: raw }),
      ).toThrow(
        `JUDGMENT_BUFFER_DISK_MB must be a whole number of MiB, at least 1, not ${raw}`,
      );
    },
  );
});
