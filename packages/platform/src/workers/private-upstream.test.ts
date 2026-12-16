import { describe, expect, test } from "bun:test";
import type { EgressUpstream } from "../catalog/index.ts";
import { registeredUpstream } from "./private-upstream.ts";

const upstream: EgressUpstream = {
  url: "http://llm.corp:4000",
  headers: [["x-api-key", "k"]],
};
const gate = (deny: readonly string[] | null, asked: string[] = []) => ({
  deny: async () => {
    asked.push("deny");
    return deny;
  },
});

describe("registeredUpstream", () => {
  test("a private connection goes to a proxy that reads the mark with the mark and the installation's hosts", async () => {
    expect(
      await registeredUpstream(
        upstream,
        "private",
        true,
        gate(["api", "10.0.0.3"]),
      ),
    ).toEqual({ ...upstream, allow: "private", deny: ["api", "10.0.0.3"] });
  });

  // No operator's list holds a private host for such a proxy any more.
  test("a proxy that does not read the mark gets no private grant", async () => {
    const asked: string[] = [];
    expect(
      await registeredUpstream(
        upstream,
        "private",
        false,
        gate(["api"], asked),
      ),
    ).toBe("egress_proxy_outdated");
    expect(asked).toEqual([]);
  });

  test("hosts that cannot all be told leave no private grant", async () => {
    expect(
      await registeredUpstream(upstream, "private", true, gate(null)),
    ).toBe("private_deny_unavailable");
  });

  test("a deny list that names nothing leaves no private grant either", async () => {
    // A process always holds addresses of its own; none is a collector that
    // told nothing, not an installation with nothing to deny.
    expect(await registeredUpstream(upstream, "private", true, gate([]))).toBe(
      "private_deny_unavailable",
    );
  });

  test("any other connection goes as it is", async () => {
    const asked: string[] = [];
    for (const network of ["public", undefined] as const) {
      for (const reads of [true, false]) {
        expect(
          await registeredUpstream(
            upstream,
            network,
            reads,
            gate(["api"], asked),
          ),
        ).toEqual(upstream);
      }
    }
    expect(
      await registeredUpstream(upstream, "private", true, undefined),
    ).toEqual(upstream);
    expect(asked).toEqual([]);
  });
});
