import { describe, expect, test } from "bun:test";
import { restorableOnWire, restorablePlan } from "./restorable-runtimes.ts";

const earlier = { sdkVersion: "0.3.270", cliVersion: "2.1.270" };
const later = {
  engine: "claude",
  sdk_version: "0.3.280",
  cli_version: "2.1.280",
};

describe("the earlier builds a worker's build resumes", () => {
  test("a claim names them for the build the image says, else the one its launch was reserved under", () => {
    const asked: unknown[] = [];
    const of = (build: unknown) => {
      asked.push(build);
      return [earlier];
    };
    const launch = {
      engine: "claude",
      sdkVersion: "0.3.275",
      cliVersion: "2.1.275",
    };
    const wire = {
      restorable_runtimes: [{ sdk_version: "0.3.270", cli_version: "2.1.270" }],
    };
    expect(
      restorableOnWire(of, { image_runtime: later }, { launchRuntime: launch }),
    ).toEqual(wire);
    expect(restorableOnWire(of, {}, { launchRuntime: launch })).toEqual(wire);
    expect(asked).toEqual([
      { engine: "claude", sdkVersion: "0.3.280", cliVersion: "2.1.280" },
      launch,
    ]);
  });

  test("a claim leaves the field out when there are none, so an older worker never sees it", () => {
    expect([
      restorableOnWire(() => [], { image_runtime: later }, {}),
      restorableOnWire(undefined, { image_runtime: later }, {}),
      restorableOnWire(() => [earlier], {}, { launchRuntime: null }),
    ]).toEqual([{}, {}, {}]);
  });

  test("a restore plan carries them only when there are some", () => {
    expect(restorablePlan(() => [earlier], later)).toEqual({
      restorableRuntimes: [earlier],
    });
    expect([
      restorablePlan(() => [], later),
      restorablePlan(undefined, later),
    ]).toEqual([{}, {}]);
  });
});
