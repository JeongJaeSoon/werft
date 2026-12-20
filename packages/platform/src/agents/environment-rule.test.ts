import { describe, expect, test } from "bun:test";
import {
  type AttemptId,
  brandedAttemptIdSchema,
  DEFAULT_ENVIRONMENT_SLOTS,
  type Environment,
  type EnvironmentFailureReason,
  type EnvironmentMoment,
} from "@werft-ai/contracts";
import {
  type EnvironmentRun,
  environmentAttachment,
  environmentHash,
  environmentLine,
  environmentMoment,
  environmentSlot,
  environmentStopped,
} from "./environment-rule.ts";

const attemptA: AttemptId = brandedAttemptIdSchema.parse("attempt-a");
const attemptB: AttemptId = brandedAttemptIdSchema.parse("attempt-b");

const web: Environment = { prepare: ["npm ci"], launch: ["npm run dev"] };

function failed(
  environment: Environment,
  moment: EnvironmentMoment,
  reason: EnvironmentFailureReason,
): EnvironmentRun {
  return {
    environmentHash: environmentHash(environment),
    moment,
    result: { ran: false, reason },
  };
}

function ran(environment: Environment, moment: EnvironmentMoment) {
  return {
    environmentHash: environmentHash(environment),
    moment,
    result: { ran: true },
  } satisfies EnvironmentRun;
}

describe("the four slots and their defaults", () => {
  test("an environment that sets nothing follows the design's table", () => {
    const empty: Environment = { prepare: [], launch: [] };
    expect({
      prepareFirstStart: environmentSlot(empty, "prepare", "first_start"),
      prepareRevival: environmentSlot(empty, "prepare", "revival"),
      launchFirstStart: environmentSlot(empty, "launch", "first_start"),
      launchRevival: environmentSlot(empty, "launch", "revival"),
    }).toEqual({
      prepareFirstStart: true,
      prepareRevival: true,
      launchFirstStart: false,
      launchRevival: true,
    });
    expect(DEFAULT_ENVIRONMENT_SLOTS).toEqual({
      prepare: { first_start: true, revival: true },
      launch: { first_start: false, revival: true },
    });
  });

  test("a slot the admin set wins over the default, in either direction", () => {
    const set: Environment = {
      ...web,
      slots: { prepare: { revival: false }, launch: { first_start: true } },
    };
    expect(environmentSlot(set, "prepare", "revival")).toBe(false);
    expect(environmentSlot(set, "launch", "first_start")).toBe(true);
    expect(environmentSlot(set, "prepare", "first_start")).toBe(true);
    expect(environmentSlot(set, "launch", "revival")).toBe(true);
  });
});

describe("the moment a turn starts", () => {
  test("a new worker's first turn of a session with no saved copy is a first start", () => {
    expect(
      environmentMoment({
        attemptId: attemptA,
        previousTurnAttemptId: null,
        sessionHasSavedCopy: false,
      }),
    ).toBe("first_start");
  });

  test("a new worker's first turn of a session with a saved copy is a revival", () => {
    expect(
      environmentMoment({
        attemptId: attemptB,
        previousTurnAttemptId: attemptA,
        sessionHasSavedCopy: true,
      }),
    ).toBe("revival");
  });

  test("the same worker carrying on gets none, saved copy or not", () => {
    for (const sessionHasSavedCopy of [true, false]) {
      expect(
        environmentMoment({
          attemptId: attemptA,
          previousTurnAttemptId: attemptA,
          sessionHasSavedCopy,
        }),
      ).toBeNull();
    }
  });

  test("a first turn cut off before it was saved is a first start again for the next worker", () => {
    expect(
      environmentMoment({
        attemptId: attemptB,
        previousTurnAttemptId: attemptA,
        sessionHasSavedCopy: false,
      }),
    ).toBe("first_start");
  });
});

describe("what the line says", () => {
  test("a first start tells the setup commands and, once chosen, the launch commands", () => {
    expect(
      environmentLine(
        { prepare: ["npm ci"], launch: ["npm run dev"] },
        "first_start",
      ),
    ).toBe(
      "This is a new session and the folder holds freshly fetched code. Before the request below:\n" +
        "Run this repository's setup commands one after another:\n- npm ci\n" +
        "Say what happened with each command, then carry on with the request.",
    );
    expect(
      environmentLine(
        {
          prepare: ["npm ci", "npm run db:migrate"],
          launch: ["npm run dev"],
          slots: { launch: { first_start: true } },
        },
        "first_start",
      ),
    ).toBe(
      "This is a new session and the folder holds freshly fetched code. Before the request below:\n" +
        "Run this repository's setup commands one after another:\n- npm ci\n- npm run db:migrate\n" +
        "Start these in the background and leave them running:\n- npm run dev\n" +
        "Say what happened with each command, then carry on with the request.",
    );
  });

  test("a revival tells the setup commands to skip what is done, and the launch commands", () => {
    expect(environmentLine(web, "revival")).toBe(
      "This session was restored from a saved copy, and nothing that was running before is still running.\n" +
        "Run this repository's setup commands one after another, skipping whatever is already done:\n- npm ci\n" +
        "Start these in the background and leave them running:\n- npm run dev\n" +
        "Say what happened with each command, then carry on with the request.",
    );
  });

  test("a bundle whose slot is off is left out; both off says nothing", () => {
    const launchOnly: Environment = {
      ...web,
      slots: { prepare: { revival: false } },
    };
    expect(environmentLine(launchOnly, "revival")).toBe(
      "This session was restored from a saved copy, and nothing that was running before is still running.\n" +
        "Start these in the background and leave them running:\n- npm run dev\n" +
        "Say what happened with each command, then carry on with the request.",
    );
    expect(
      environmentLine(
        {
          ...web,
          slots: { prepare: { revival: false }, launch: { revival: false } },
        },
        "revival",
      ),
    ).toBeNull();
  });

  test("an empty bundle says nothing even when every slot is on", () => {
    const allOn: Environment["slots"] = {
      prepare: { first_start: true, revival: true },
      launch: { first_start: true, revival: true },
    };
    for (const moment of ["first_start", "revival"] as const) {
      expect(
        environmentLine({ prepare: [], launch: [], slots: allOn }, moment),
      ).toBeNull();
    }
    expect(
      environmentLine(
        { prepare: ["npm ci"], launch: [], slots: allOn },
        "first_start",
      ),
    ).toBe(
      "This is a new session and the folder holds freshly fetched code. Before the request below:\n" +
        "Run this repository's setup commands one after another:\n- npm ci\n" +
        "Say what happened with each command, then carry on with the request.",
    );
  });
});

describe("the environment's hash", () => {
  test("editing a command or a slot changes it", () => {
    const base = environmentHash(web);
    expect(environmentHash({ ...web, prepare: ["npm install"] })).not.toBe(
      base,
    );
    expect(environmentHash({ ...web, launch: [] })).not.toBe(base);
    expect(
      environmentHash({ ...web, slots: { launch: { first_start: true } } }),
    ).not.toBe(base);
  });

  test.each([
    ["prepare", "first_start"],
    ["prepare", "revival"],
    ["launch", "first_start"],
    ["launch", "revival"],
  ] as const)("flipping only the %s × %s slot changes it", (kind, moment) => {
    const flipped: Environment = {
      ...web,
      slots: { [kind]: { [moment]: !DEFAULT_ENVIRONMENT_SLOTS[kind][moment] } },
    };
    expect(environmentHash(flipped)).not.toBe(environmentHash(web));
  });

  test("setting a slot to its default is not an edit", () => {
    expect(
      environmentHash({ ...web, slots: { launch: { first_start: false } } }),
    ).toBe(environmentHash(web));
  });
});

describe("stopping after the same failure three times", () => {
  test("the third failure of the same shape in a row stops it; the second does not", () => {
    const hash = environmentHash(web);
    const one = failed(web, "revival", "command_failed");
    expect(environmentStopped([one, one], hash)).toBe(false);
    expect(environmentStopped([one, one, one], hash)).toBe(true);
  });

  test("only the last three count, and an earlier different run does not break them", () => {
    const hash = environmentHash(web);
    const bad = failed(web, "revival", "command_failed");
    expect(environmentStopped([ran(web, "revival"), bad, bad, bad], hash)).toBe(
      true,
    );
  });

  test("a run that went through in between starts the count over", () => {
    const hash = environmentHash(web);
    const bad = failed(web, "revival", "command_failed");
    expect(environmentStopped([bad, bad, ran(web, "revival"), bad], hash)).toBe(
      false,
    );
    expect(environmentStopped([bad, ran(web, "revival"), bad, bad], hash)).toBe(
      false,
    );
  });

  test("runs that went through never stop it, however many in a row", () => {
    const hash = environmentHash(web);
    const ok = ran(web, "revival");
    expect(environmentStopped([ok, ok, ok], hash)).toBe(false);
    expect(environmentStopped([ok, ok, ok, ok], hash)).toBe(false);
  });

  test("failures under different environments never make one shape, even when the current one comes back", () => {
    const other: Environment = { ...web, prepare: ["npm install"] };
    const hashWeb = environmentHash(web);
    const hashOther = environmentHash(other);
    const inWeb = failed(web, "revival", "command_failed");
    const inOther = failed(other, "revival", "command_failed");
    expect(environmentStopped([inOther, inWeb, inWeb], hashOther)).toBe(false);
    expect(environmentStopped([inWeb, inOther, inWeb], hashWeb)).toBe(false);
  });

  test("a different reason or a different moment is a different shape", () => {
    const hash = environmentHash(web);
    const bad = failed(web, "revival", "command_failed");
    expect(
      environmentStopped([bad, bad, failed(web, "revival", "refused")], hash),
    ).toBe(false);
    expect(
      environmentStopped(
        [bad, bad, failed(web, "first_start", "command_failed")],
        hash,
      ),
    ).toBe(false);
  });

  test("editing the environment counts again from zero, and three more failures stop it again", () => {
    const edited: Environment = {
      ...web,
      prepare: ["npm ci --prefer-offline"],
    };
    const bad = failed(web, "revival", "command_failed");
    expect(environmentStopped([bad, bad, bad], environmentHash(edited))).toBe(
      false,
    );
    const badAgain = failed(edited, "revival", "command_failed");
    expect(
      environmentStopped(
        [bad, bad, bad, badAgain, badAgain],
        environmentHash(edited),
      ),
    ).toBe(false);
    expect(
      environmentStopped(
        [bad, bad, bad, badAgain, badAgain, badAgain],
        environmentHash(edited),
      ),
    ).toBe(true);
  });
});

describe("what a turn is told", () => {
  const revivalTurn = {
    attemptId: attemptB,
    previousTurnAttemptId: attemptA,
    sessionHasSavedCopy: true,
  };

  test("a revival turn gets the line and what to record about it", () => {
    expect(
      environmentAttachment({
        environment: web,
        shellEnabled: true,
        turn: revivalTurn,
        runs: [],
      }),
    ).toEqual({
      moment: "revival",
      environmentHash: environmentHash(web),
      line:
        "This session was restored from a saved copy, and nothing that was running before is still running.\n" +
        "Run this repository's setup commands one after another, skipping whatever is already done:\n- npm ci\n" +
        "Start these in the background and leave them running:\n- npm run dev\n" +
        "Say what happened with each command, then carry on with the request.",
    });
  });

  test("a turn the same worker carries on gets nothing", () => {
    expect(
      environmentAttachment({
        environment: web,
        shellEnabled: true,
        turn: { ...revivalTurn, attemptId: attemptA },
        runs: [],
      }),
    ).toBeNull();
  });

  test("an agent without a shell tool gets nothing", () => {
    expect(
      environmentAttachment({
        environment: web,
        shellEnabled: false,
        turn: revivalTurn,
        runs: [],
      }),
    ).toBeNull();
  });

  test("an empty environment gets nothing, slots on or not", () => {
    expect(
      environmentAttachment({
        environment: { prepare: [], launch: [] },
        shellEnabled: true,
        turn: revivalTurn,
        runs: [],
      }),
    ).toBeNull();
  });

  test("a session stopped for the current environment gets nothing, until the environment is edited", () => {
    const bad = failed(web, "revival", "command_failed");
    const input = {
      shellEnabled: true,
      turn: revivalTurn,
      runs: [bad, bad, bad],
    };
    expect(environmentAttachment({ ...input, environment: web })).toBeNull();
    expect(
      environmentAttachment({
        ...input,
        environment: { ...web, prepare: ["npm install"] },
      })?.moment,
    ).toBe("revival");
  });
});
