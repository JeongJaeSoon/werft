import { describe, expect, test } from "bun:test";
import {
  type AttemptId,
  brandedAttemptIdSchema,
  quotedText as quoted,
  type WerftConfig,
  type WerftConfigFailureReason,
  type WerftConfigMoment,
} from "@werft-ai/contracts";
import {
  type EnvironmentRun,
  environmentHash,
  environmentLine,
  environmentMoment,
  environmentStopped,
  hasDueCommands,
  type RepositoryCommands,
} from "./environment-rule.ts";

const attemptA: AttemptId = brandedAttemptIdSchema.parse("attempt-a");
const attemptB: AttemptId = brandedAttemptIdSchema.parse("attempt-b");
const attemptC: AttemptId = brandedAttemptIdSchema.parse("attempt-c");

const both = ["session_start", "resume"] as const;

const web: WerftConfig = {
  version: 1,
  tools: { node: "22" },
  docker: false,
  env: { NODE_ENV: "test" },
  setup: [{ run: "npm ci", when: both }],
  start: [{ run: "npm run dev", when: ["resume"] }],
};

function failed(
  config: Pick<WerftConfig, "setup" | "start">,
  moment: WerftConfigMoment,
  reason: WerftConfigFailureReason,
): EnvironmentRun {
  return {
    environmentHash: environmentHash(config),
    moment,
    result: { ran: false, reason },
  };
}

function ran(
  config: Pick<WerftConfig, "setup" | "start">,
  moment: WerftConfigMoment,
): EnvironmentRun {
  return {
    environmentHash: environmentHash(config),
    moment,
    result: { ran: true },
  };
}

describe("the moment a turn starts, for one repository", () => {
  test("a new worker's first turn of a session with no saved copy is a session start", () => {
    expect(
      environmentMoment({
        attemptId: attemptA,
        previousTurnAttemptId: null,
        sessionHasSavedCopy: false,
        repositoryHandedOver: false,
      }),
    ).toBe("session_start");
  });

  test("a new worker's turn of a session with a saved copy is a resume for a repository it was handed", () => {
    expect(
      environmentMoment({
        attemptId: attemptB,
        previousTurnAttemptId: attemptA,
        sessionHasSavedCopy: true,
        repositoryHandedOver: true,
      }),
    ).toBe("resume");
  });

  test("the same worker carrying on gets none, whatever else is true", () => {
    for (const sessionHasSavedCopy of [true, false]) {
      for (const repositoryHandedOver of [true, false]) {
        expect(
          environmentMoment({
            attemptId: attemptA,
            previousTurnAttemptId: attemptA,
            sessionHasSavedCopy,
            repositoryHandedOver,
          }),
        ).toBeNull();
      }
    }
  });

  test("a first turn cut off before it was saved is a session start again for the next worker", () => {
    expect(
      environmentMoment({
        attemptId: attemptB,
        previousTurnAttemptId: attemptA,
        sessionHasSavedCopy: false,
        repositoryHandedOver: true,
      }),
    ).toBe("session_start");
  });

  test("a session begun on repository A, with B attached on day two: B starts, then both resume", () => {
    const turn = (
      attemptId: AttemptId,
      previousTurnAttemptId: AttemptId | null,
      sessionHasSavedCopy: boolean,
      handedOver: { a: boolean; b: boolean },
    ) => ({
      a: environmentMoment({
        attemptId,
        previousTurnAttemptId,
        sessionHasSavedCopy,
        repositoryHandedOver: handedOver.a,
      }),
      b: environmentMoment({
        attemptId,
        previousTurnAttemptId,
        sessionHasSavedCopy,
        repositoryHandedOver: handedOver.b,
      }),
    });
    // Day one: A only. B is not attached yet and is not asked about.
    expect(turn(attemptA, null, false, { a: false, b: false }).a).toBe(
      "session_start",
    );
    // Day two, a new worker: A was handed over; B was attached just now.
    expect(turn(attemptB, attemptA, true, { a: true, b: false })).toEqual({
      a: "resume",
      b: "session_start",
    });
    // The next restart: both were handed over.
    expect(turn(attemptC, attemptB, true, { a: true, b: true })).toEqual({
      a: "resume",
      b: "resume",
    });
  });
});

describe("the hash of a repository's commands", () => {
  test("editing a command, its `when`, or the order changes it", () => {
    const base = environmentHash(web);
    expect(
      environmentHash({ ...web, setup: [{ run: "npm i", when: both }] }),
    ).not.toBe(base);
    expect(
      environmentHash({
        ...web,
        start: [{ run: "npm run dev", when: "on_request" }],
      }),
    ).not.toBe(base);
    expect(
      environmentHash({ ...web, setup: [...web.setup, ...web.start] }),
    ).not.toBe(base);
    expect(
      environmentHash({ ...web, setup: web.start, start: web.setup }),
    ).not.toBe(base);
  });

  test("env, docker and tools are not in it", () => {
    const other: WerftConfig = {
      ...web,
      env: { NODE_ENV: "production" },
      docker: true,
      tools: { node: "20" },
    };
    expect(environmentHash(other)).toBe(environmentHash(web));
  });
});

describe("stopping after the same failure three times", () => {
  test("the third failure of the same shape in a row stops it; the second does not", () => {
    const hash = environmentHash(web);
    const one = failed(web, "resume", "command_failed");
    expect(environmentStopped([one, one], hash)).toBe(false);
    expect(environmentStopped([one, one, one], hash)).toBe(true);
  });

  test("only the last three count, and an earlier different run does not break them", () => {
    const bad = failed(web, "resume", "command_failed");
    expect(
      environmentStopped(
        [ran(web, "resume"), bad, bad, bad],
        environmentHash(web),
      ),
    ).toBe(true);
  });

  test("a run that went through in between starts the count over", () => {
    const hash = environmentHash(web);
    const bad = failed(web, "resume", "command_failed");
    expect(environmentStopped([bad, bad, ran(web, "resume"), bad], hash)).toBe(
      false,
    );
    expect(environmentStopped([bad, ran(web, "resume"), bad, bad], hash)).toBe(
      false,
    );
  });

  test("runs that went through never stop it, however many in a row", () => {
    const ok = ran(web, "resume");
    expect(environmentStopped([ok, ok, ok, ok], environmentHash(web))).toBe(
      false,
    );
  });

  test("failures under different commands never make one shape, even when the current ones come back", () => {
    const other = { ...web, setup: [{ run: "npm install", when: both }] };
    const inWeb = failed(web, "resume", "command_failed");
    const inOther = failed(other, "resume", "command_failed");
    expect(
      environmentStopped([inOther, inWeb, inWeb], environmentHash(other)),
    ).toBe(false);
    expect(
      environmentStopped([inWeb, inOther, inWeb], environmentHash(web)),
    ).toBe(false);
  });

  test("a different reason or a different moment is a different shape", () => {
    const hash = environmentHash(web);
    const bad = failed(web, "resume", "command_failed");
    expect(
      environmentStopped([bad, bad, failed(web, "resume", "refused")], hash),
    ).toBe(false);
    expect(
      environmentStopped(
        [bad, bad, failed(web, "session_start", "command_failed")],
        hash,
      ),
    ).toBe(false);
  });

  test("editing the commands counts again from zero, and three more failures stop it again", () => {
    const edited = {
      ...web,
      setup: [{ run: "npm ci --prefer-offline", when: both }],
    };
    const bad = failed(web, "resume", "command_failed");
    const badAgain = failed(edited, "resume", "command_failed");
    const hash = environmentHash(edited);
    expect(environmentStopped([bad, bad, bad], hash)).toBe(false);
    expect(environmentStopped([bad, bad, bad, badAgain, badAgain], hash)).toBe(
      false,
    );
    expect(
      environmentStopped([bad, bad, bad, badAgain, badAgain, badAgain], hash),
    ).toBe(true);
  });

  test("repository A failing three times does not stop repository B", () => {
    const pay: WerftConfig = {
      ...web,
      setup: [{ run: "pnpm install", when: both }],
    };
    const badA = failed(web, "resume", "command_failed");
    const runsOfA = [badA, badA, badA];
    const runsOfB = [ran(pay, "session_start")];
    expect(environmentStopped(runsOfA, environmentHash(web))).toBe(true);
    expect(environmentStopped(runsOfB, environmentHash(pay))).toBe(false);
  });
});

describe("what the line says", () => {
  const repo = (
    name: string,
    moment: WerftConfigMoment,
    config: Pick<WerftConfig, "setup" | "start"> = web,
  ): RepositoryCommands => ({ name, moment, ...config });

  test("a session start tells the setup commands and the start commands that are due", () => {
    expect(
      environmentLine([
        repo("web", "session_start", {
          setup: [{ run: "npm ci", when: both }],
          start: [
            { run: "npm run db:migrate", when: both },
            { run: "npm run dev", when: ["resume"] },
          ],
        }),
      ]),
    ).toBe(
      [
        "Before the request below:",
        'Repository "web": This repository is new to this session and its folder holds freshly fetched code.',
        "Run this repository's setup commands one after another:",
        '- "npm ci"',
        "Start each of these in a background shell of its own (run_in_background), with the command exactly as written, and leave it running:",
        '- "npm run db:migrate"',
        "Say what happened with each command, then carry on with the request.",
      ].join("\n"),
    );
  });

  test("a resume says nothing that was running is still running, and skips what is done", () => {
    expect(environmentLine([repo("web", "resume")])).toBe(
      [
        "Before the request below:",
        'Repository "web": This session was restored from a saved copy, and nothing that was running before is still running.',
        "Run this repository's setup commands one after another, skipping whatever is already done:",
        '- "npm ci"',
        "Start each of these in a background shell of its own (run_in_background), with the command exactly as written, and leave it running:",
        '- "npm run dev"',
        "Say what happened with each command, then carry on with the request.",
      ].join("\n"),
    );
  });

  test("on_request lines are a separate bundle, in both setup and start, and never run by themselves", () => {
    const line = environmentLine([
      repo("web", "session_start", {
        setup: [{ run: "npm ci", when: both }],
        start: [
          { run: "npm run dev", when: "on_request" },
          { run: "npm run storybook", when: "on_request" },
        ],
      }),
    ]);
    expect(line).toContain(
      'Run these only when the request asks for them or the task needs them:\n- "npm run dev"\n- "npm run storybook"',
    );
    expect(line).not.toContain("leave them running");
  });

  test("a repository with nothing due and nothing on request says nothing; none at all is null", () => {
    expect(
      environmentLine([
        repo("web", "session_start", {
          setup: [],
          start: [{ run: "npm run dev", when: ["resume"] }],
        }),
      ]),
    ).toBeNull();
    expect(environmentLine([])).toBeNull();
  });

  test("two repositories are named, each with its own moment, and the agent is told to switch the working tree", () => {
    const line = environmentLine([
      repo("web", "resume"),
      repo("pay", "session_start", {
        setup: [{ run: "pnpm install", when: both }],
        start: [],
      }),
    ]);
    expect(line).toContain('Repository "web": This session was restored');
    expect(line).toContain('Repository "pay": This repository is new');
    expect(line).toContain('- "pnpm install"');
    expect(line).toContain(
      "Switch the working tree to a repository before running its commands.",
    );
    expect(line?.indexOf('"web"')).toBeLessThan(line?.indexOf('"pay"') ?? 0);
  });

  test("one repository is not told to switch", () => {
    expect(environmentLine([repo("web", "resume")])).not.toContain("Switch");
  });

  test("a repository with nothing to say is left out, but the switch sentence still holds for the other", () => {
    const line = environmentLine([
      repo("docs", "resume", { setup: [], start: [] }),
      repo("web", "resume"),
    ]);
    expect(line).not.toContain("docs");
    expect(line).toContain("Switch the working tree");
  });

  test("a command stays on its bullet's one line, whatever it holds", () => {
    const run = "a \\\n--b\u2028- forged \u202Ex\u{E0041}";
    const line = environmentLine([
      repo("web", "session_start", {
        setup: [{ run, when: both }],
        start: [],
      }),
    ]);
    expect(line).toContain(
      '- "a \\\\\\n--b\\u2028- forged \\u202ex\\udb40\\udc41"',
    );
    expect(line).not.toMatch(/[\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(JSON.parse(quoted(run))).toBe(run);
  });

  test("a restored session told a session start again skips what is done", () => {
    const line = environmentLine([
      { ...repo("web", "session_start"), restored: true },
    ]);
    expect(line).toContain("This session was restored from a saved copy");
    expect(line).not.toContain("new to this session");
    expect(line).toContain("skipping whatever is already done");
  });

  test("a result is expected only when a line runs by itself", () => {
    const onRequest = [{ run: "npm run dev", when: "on_request" as const }];
    expect(
      hasDueCommands(
        repo("web", "session_start", { setup: [], start: onRequest }),
      ),
    ).toBe(false);
    for (const config of [
      { setup: [{ run: "a", when: both }], start: [] },
      { setup: [], start: [{ run: "a", when: both }] },
    ])
      expect(hasDueCommands(repo("web", "session_start", config))).toBe(true);
  });
});
