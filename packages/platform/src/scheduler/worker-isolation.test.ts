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
          lowest: "reduced",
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
          lowest: "reduced",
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
            lowest: "reduced",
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
          lowest: "reduced",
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
        lowest: "reduced",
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
        lowest: "reduced",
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
        lowest: "reduced",
      }),
    ).toThrow("unknown isolation level: HIGHEST");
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
            lowest: "reduced",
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

  // The rule's table with the installation's lowest level (Kiel v3 W12).
  const ROWS: readonly [
    SecurityLevel,
    SecurityLevel,
    boolean,
    boolean,
    ReturnType<typeof chooseWorkerIsolation>,
  ][] = [
    [
      "reduced",
      "standard",
      true,
      false,
      {
        kind: "launch",
        level: "reduced",
        runtime: "standard",
        deviation: null,
        decidedBy: "installation",
      },
    ],
    [
      "reduced",
      "standard",
      false,
      true,
      { kind: "hold", level: "reduced", reason: "standard_unavailable" },
    ],
    [
      "standard",
      "standard",
      false,
      false,
      { kind: "hold", level: "standard", reason: "standard_unavailable" },
    ],
    [
      "standard",
      "standard",
      true,
      true,
      {
        kind: "launch",
        level: "standard",
        runtime: "standard",
        deviation: null,
        decidedBy: "agent_setting",
      },
    ],
    [
      "highest",
      "standard",
      true,
      false,
      {
        kind: "launch",
        level: "highest",
        runtime: "standard",
        deviation: "highest_unavailable",
        decidedBy: "installation",
      },
    ],
    [
      "highest",
      "standard",
      false,
      false,
      { kind: "hold", level: "highest", reason: "standard_unavailable" },
    ],
    [
      "reduced",
      "highest",
      true,
      true,
      {
        kind: "launch",
        level: "reduced",
        runtime: "highest",
        deviation: null,
        decidedBy: "installation",
      },
    ],
    [
      "highest",
      "highest",
      true,
      true,
      {
        kind: "launch",
        level: "highest",
        runtime: "highest",
        deviation: null,
        decidedBy: "agent_setting",
      },
    ],
    [
      "standard",
      "highest",
      true,
      false,
      { kind: "hold", level: "standard", reason: "highest_unavailable" },
    ],
    [
      "highest",
      "highest",
      true,
      false,
      { kind: "hold", level: "highest", reason: "highest_unavailable" },
    ],
  ];

  test("an installation's lowest level raises the agent to it and holds what would land below it", () => {
    for (const [agentLevel, lowest, standard, highest, expected] of ROWS) {
      expect({
        agentLevel,
        lowest,
        standard,
        highest,
        choice: chooseWorkerIsolation({
          installed: { standard, highest },
          agentLevel,
          lowest,
        }),
      }).toEqual({ agentLevel, lowest, standard, highest, choice: expected });
    }
  });

  test("no input launches below the lowest level, and a hold names a level the installation lacks", () => {
    const strength: Record<WorkerRuntime | SecurityLevel, number> = {
      reduced: 0,
      default: 0,
      standard: 1,
      highest: 2,
    };
    let holds = 0;
    for (const standard of BOOLS) {
      for (const highest of BOOLS) {
        for (const agentLevel of SECURITY_LEVEL_VALUES) {
          for (const lowest of SECURITY_LEVEL_VALUES) {
            const choice = chooseWorkerIsolation({
              installed: { standard, highest },
              agentLevel,
              lowest,
            });
            expect(choice.level).toBe(agentLevel);
            if (choice.kind === "launch") {
              expect(strength[choice.runtime]).toBeGreaterThanOrEqual(
                strength[lowest],
              );
              if (strength[choice.runtime] < strength[agentLevel]) {
                expect(choice.deviation).not.toBeNull();
              }
              continue;
            }
            holds += 1;
            const lacking =
              choice.reason === "standard_unavailable" ? standard : highest;
            expect(lacking).toBe(false);
          }
        }
      }
    }
    // 36 inputs. Lowest reduced: highest with neither runtime (1). Lowest
    // standard: no standard runtime (6), less highest launched in its own
    // runtime (1). Lowest highest: no highest runtime (6).
    expect(holds).toBe(12);
  });
});
