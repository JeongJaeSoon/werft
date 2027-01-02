import { describe, expect, test } from "bun:test";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { gatewayRetryMs } from "./worker-host-types.ts";

describe("a gateway call tried again", () => {
  const waits = (error: unknown) =>
    [0, 1, 2, 3, 4, 50].map((tries) => gatewayRetryMs(error, tries));

  test("waits longer each time while the server answers that it cannot", () => {
    const answered = new WorkerGatewayRequestError(
      503,
      "BACKEND_UNAVAILABLE",
      "The server's disk is full",
      true,
    );
    expect(waits(answered)).toEqual([500, 1_000, 2_000, 4_000, 5_000, 5_000]);
  });

  test("keeps its pace while no server answers", () => {
    expect(new Set(waits(new Error("connection refused")))).toEqual(
      new Set([500]),
    );
  });
});
