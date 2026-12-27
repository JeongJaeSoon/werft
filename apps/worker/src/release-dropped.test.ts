import { describe, expect, test } from "bun:test";
import type { ReleaseRequest, ReleaseResponse } from "@werft-ai/contracts";
import {
  type WorkerGatewayErrorCode,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { releaseWithDropped } from "./release-dropped.ts";

const plain = { reason: "idle" } as unknown as ReleaseRequest;
const unsaved = {
  turn_id: "3",
  reason: "publish_failed",
} as unknown as NonNullable<ReleaseRequest["unsaved"]>;

/** A gateway that refuses each release carrying one of `unknown`. */
function gatewayWithout(
  unknown: readonly (keyof ReleaseRequest)[],
  code: WorkerGatewayErrorCode = "BAD_REQUEST",
) {
  const sent: string[][] = [];
  return {
    sent,
    release: async (request: ReleaseRequest) => {
      const carried = (["memory_dropped", "unsaved"] as const).filter(
        (field) => request[field] !== undefined,
      );
      sent.push(carried);
      if (carried.some((field) => unknown.includes(field))) {
        throw new WorkerGatewayRequestError(400, code, "refused", false);
      }
      return {} as ReleaseResponse;
    },
  };
}

describe("a release a gateway may be too old for", () => {
  test.each<[string, (keyof ReleaseRequest)[], string[][]]>([
    ["knows both", [], [["memory_dropped", "unsaved"]]],
    [
      "knows no paths",
      ["memory_dropped"],
      [["memory_dropped", "unsaved"], ["unsaved"]],
    ],
    [
      "knows no unsaved turn",
      ["unsaved"],
      [["memory_dropped", "unsaved"], ["unsaved"], ["memory_dropped"]],
    ],
    [
      "knows neither",
      ["memory_dropped", "unsaved"],
      [["memory_dropped", "unsaved"], ["unsaved"], ["memory_dropped"], []],
    ],
  ])("a gateway that %s", async (_name, unknown, sent) => {
    const gateway = gatewayWithout(unknown);
    await releaseWithDropped(gateway, { ...plain, unsaved }, ["a.md"], 0);
    expect(gateway.sent).toEqual(sent);
  });

  test("a release with one of them, or none, is sent again without it only", async () => {
    const both = ["memory_dropped", "unsaved"] as const;
    const paths = gatewayWithout(both);
    await releaseWithDropped(paths, plain, ["a.md"], 0);
    expect(paths.sent).toEqual([["memory_dropped"], []]);

    const turn = gatewayWithout(both);
    await releaseWithDropped(turn, { ...plain, unsaved }, [], 0);
    expect(turn.sent).toEqual([["unsaved"], []]);

    const none = gatewayWithout(both);
    await releaseWithDropped(none, plain, [], 0);
    expect(none.sent).toEqual([[]]);
  });

  test("any other refusal is not tried again", async () => {
    const gateway = gatewayWithout(["unsaved"], "FENCE_LOST" as never);
    await expect(
      releaseWithDropped(gateway, { ...plain, unsaved }, [], 0),
    ).rejects.toThrow("refused");
    expect(gateway.sent).toEqual([["unsaved"]]);
  });
});
