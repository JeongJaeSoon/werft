import { describe, expect, test } from "bun:test";
import {
  SECURITY_LEVEL_VALUES,
  type SecurityLevel,
  type WorkerRuntime,
} from "@werft-ai/contracts";
import { chooseWorkerIsolation } from "./worker-isolation.ts";

const BOOLS = [true, false] as const;

describe("chooseWorkerIsolation", () => {
  test("standard with a standard runtime launches it", () => {
    for (const highest of BOOLS) {
      expect(
        chooseWorkerIsolation({
          installed: { standard: true, highest },
          agentLevel: "standard",
        }),
      ).toEqual({
        kind: "launch",
        level: "standard",
        runtime: "standard",
        deviation: null,
        decidedBy: "agent_setting",
      });
    }
  });

  test("standard without a standard runtime launches the default and says why", () => {
    for (const highest of BOOLS) {
      expect(
        chooseWorkerIsolation({
          installed: { standard: false, highest },
          agentLevel: "standard",
        }),
      ).toEqual({
        kind: "launch",
        level: "standard",
        runtime: "default",
        deviation: "standard_unavailable",
        decidedBy: "installation",
      });
    }
  });

  test("reduced launches the default whatever is installed", () => {
    for (const standard of BOOLS) {
      for (const highest of BOOLS) {
        expect(
          chooseWorkerIsolation({
            installed: { standard, highest },
            agentLevel: "reduced",
          }),
        ).toEqual({
          kind: "launch",
          level: "reduced",
          runtime: "default",
          deviation: null,
          decidedBy: "agent_setting",
        });
      }
    }
  });

  test("highest with a highest runtime launches it", () => {
    for (const standard of BOOLS) {
      expect(
        chooseWorkerIsolation({
          installed: { standard, highest: true },
          agentLevel: "highest",
        }),
      ).toEqual({
        kind: "launch",
        level: "highest",
        runtime: "highest",
        deviation: null,
        decidedBy: "agent_setting",
      });
    }
  });

  test("highest without a highest runtime launches the standard one and says why", () => {
    expect(
      chooseWorkerIsolation({
        installed: { standard: true, highest: false },
        agentLevel: "highest",
      }),
    ).toEqual({
      kind: "launch",
      level: "highest",
      runtime: "standard",
      deviation: "highest_unavailable",
      decidedBy: "installation",
    });
  });

  test("highest with neither runtime holds instead of launching the default", () => {
    expect(
      chooseWorkerIsolation({
        installed: { standard: false, highest: false },
        agentLevel: "highest",
      }),
    ).toEqual({
      kind: "hold",
      level: "highest",
      reason: "highest_unavailable",
    });
  });

  test("a level outside the type throws instead of launching", () => {
    expect(() =>
      chooseWorkerIsolation({
        installed: { standard: true, highest: true },
        agentLevel: "HIGHEST" as unknown as SecurityLevel,
      }),
    ).toThrow("unknown isolation level");
  });

  test("no input launches a runtime weaker than the level without a deviation", () => {
    const strength: Record<WorkerRuntime, number> = {
      default: 0,
      standard: 1,
      highest: 2,
    };
    const asked = { reduced: 0, standard: 1, highest: 2 } as const;
    let launches = 0;
    for (const standard of BOOLS) {
      for (const highest of BOOLS) {
        for (const agentLevel of SECURITY_LEVEL_VALUES) {
          const choice = chooseWorkerIsolation({
            installed: { standard, highest },
            agentLevel,
          });
          if (choice.kind === "hold") continue;
          launches += 1;
          if (strength[choice.runtime] < asked[agentLevel]) {
            expect(choice.deviation).not.toBeNull();
          }
        }
      }
    }
    // 12 inputs, of which highest with neither runtime (1) holds.
    expect(launches).toBe(11);
  });
});
