import { describe, expect, test } from "bun:test";
import type {
  RoutineLocalTime,
  RoutineSchedule,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import {
  askedChannelsOf,
  askedChannelsOn,
  type ConversationRoutineDraft,
  routineDraftSources,
  routineProposalCard,
} from "./routine-proposal-rules.ts";

const NOW = Date.parse("2026-12-17T03:00:00.000Z");
const draft: ConversationRoutineDraft = {
  name: "Nightly report",
  instructions: "Sum up the day's failed builds.",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
  runTokenMax: null,
};
const daily = (time: string): RoutineSchedule => ({
  kind: "daily",
  time: time as RoutineLocalTime,
});
const seoul = "Asia/Seoul" as RoutineTimeZone;

describe("routineDraftSources", () => {
  const usable = {
    repositories: [
      { id: "r1", repo: { owner: "acme", name: "app" } },
      { id: "r2", repo: { owner: "acme", name: "docs" } },
      { id: "r3", repo: { owner: "other", name: "docs" } },
    ],
    servers: [
      { serverId: "s1", name: "sentry" },
      { serverId: "s2", name: "Linear" },
      { serverId: "s3", name: "linear" },
    ],
  };

  test("past tasks are left out, and alone make no draft", () => {
    expect(routineDraftSources([{ kind: "past_tasks" }], usable)).toBe(
      "unknown_server",
    );
  });

  test("a channel is no place of the draft; named alone or with past tasks, it makes a look-around with none yet", () => {
    const channel = { kind: "channel" as const, channel: "#releases" };
    expect(
      routineDraftSources(
        [{ kind: "code", repository: "app" }, channel],
        usable,
      ),
    ).toEqual([{ kind: "code", repositoryId: "r1", name: "acme/app" }]);
    expect(
      routineDraftSources([channel, { kind: "past_tasks" }], usable),
    ).toEqual([]);
    expect(
      routineDraftSources(
        [channel, { kind: "connector", server: "jira" }],
        usable,
      ),
    ).toBe("unknown_server");
  });

  test("finds each place by its name, and watches one named twice once", () => {
    expect(
      routineDraftSources(
        [
          { kind: "code", repository: "app" },
          { kind: "ci", repository: "Acme/App" },
          { kind: "code", repository: "acme/app" },
          { kind: "past_tasks" },
          { kind: "past_tasks" },
          { kind: "connector", server: "Sentry" },
          { kind: "connector", server: "linear" },
          { kind: "connector", server: "sentry" },
        ],
        usable,
      ),
    ).toEqual([
      { kind: "code", repositoryId: "r1", name: "acme/app" },
      { kind: "ci", repositoryId: "r1", name: "acme/app" },
      { kind: "connector", serverId: "s1", name: "sentry" },
      { kind: "connector", serverId: "s3", name: "linear" },
    ]);
  });

  test("a place with no repository named is the agent's only one, and refuses the draft where it has none or more", () => {
    const watched = [{ kind: "ci" as const }, { kind: "issues" as const }];
    const only = usable.repositories.slice(0, 1);
    expect(
      routineDraftSources(watched, { ...usable, repositories: only }),
    ).toEqual([
      { kind: "ci", repositoryId: "r1", name: "acme/app" },
      { kind: "issues", repositoryId: "r1", name: "acme/app" },
    ]);
    for (const repositories of [[], usable.repositories]) {
      expect(routineDraftSources(watched, { ...usable, repositories })).toBe(
        "unknown_repository",
      );
    }
  });

  test("a name that is none of the agent's, or more than one, refuses the draft", () => {
    for (const repository of ["acme/web", "docs"]) {
      expect(
        routineDraftSources(
          [{ kind: "past_tasks" }, { kind: "issues", repository }],
          usable,
        ),
      ).toBe("unknown_repository");
    }
    for (const server of ["jira", "LINEAR"]) {
      expect(routineDraftSources([{ kind: "connector", server }], usable)).toBe(
        "unknown_server",
      );
    }
  });
});

describe("the channels a look-around was asked to watch", () => {
  test("are kept once each as they were named, the thread's own as null", () => {
    expect(
      askedChannelsOf([
        { kind: "channel" },
        { kind: "ci" },
        { kind: "channel", channel: " #releases " },
        { kind: "channel", channel: "#releases" },
        { kind: "channel", channel: " " },
      ]),
    ).toEqual([null, "#releases"]);
    expect(askedChannelsOf([{ kind: "code" }])).toEqual([]);
  });

  test("[보안] on the card only its own channel is said to be private; another keeps the name it was given and nothing of what it is", () => {
    const here = { channelId: "C0ROOM", isPrivate: true };
    expect(
      askedChannelsOn(
        [
          null,
          "<#C0ROOM>",
          "C0ROOM",
          "#releases",
          "releases",
          "<#C0OTHER|launch>",
          "<#C0BARE>",
        ],
        here,
      ),
    ).toEqual([
      { here: "private" },
      { name: "releases" },
      { name: "launch" },
      { name: "" },
    ]);
    expect(askedChannelsOn([null], { ...here, isPrivate: false })).toEqual([
      { here: "public" },
    ]);
    expect(askedChannelsOn(["general"], here)).toEqual([{ name: "general" }]);
  });
});

describe("routineProposalCard", () => {
  test("reads the next run in the routine's own zone", () => {
    const card = routineProposalCard({ draft, routines: [], nowMs: NOW });
    // 12:00 in Seoul now: today's 09:00 is past, tomorrow's is next.
    expect(card?.nextRunAt).toBe(Date.parse("2026-12-18T00:00:00.000Z"));
    expect(card?.timeZone).toBe(seoul);
    expect(
      routineProposalCard({
        draft: { ...draft, timeZone: "America/New_York" },
        routines: [],
        nowMs: NOW,
      })?.nextRunAt,
    ).toBe(Date.parse("2026-12-17T14:00:00.000Z"));
  });

  test("counts the agent's routines that are on with this one, and their runs within a day", () => {
    const card = routineProposalCard({
      draft,
      routines: [
        { state: "on", schedule: daily("10:00"), timeZone: seoul },
        { state: "paused", schedule: daily("11:00"), timeZone: seoul },
      ],
      nowMs: NOW,
    });
    expect(card?.counts).toEqual({ on: 2, runsWithinDay: 2 });
    expect(
      routineProposalCard({ draft, routines: [], nowMs: NOW })?.counts,
    ).toEqual({ on: 1, runsWithinDay: 1 });
  });

  test("a once whose time is past has no card", () => {
    const once = {
      ...draft,
      schedule: { kind: "once", date: "2026-12-17", time: "09:00" },
    } as const;
    expect(routineProposalCard({ draft: once, routines: [], nowMs: NOW })).toBe(
      null,
    );
    expect(
      routineProposalCard({
        draft: { ...once, schedule: { ...once.schedule, time: "13:00" } },
        routines: [],
        nowMs: NOW,
      })?.nextRunAt,
    ).toBe(Date.parse("2026-12-17T04:00:00.000Z"));
  });

  test("a zone not known here, a day not on the calendar, or a schedule that can never run has no card", () => {
    for (const bad of [
      { timeZone: "Mars/Olympus" },
      { schedule: { kind: "once", date: "2026-02-30", time: "09:00" } },
      { schedule: { kind: "weekly", days: [], time: "09:00" } },
    ] as const) {
      expect(
        routineProposalCard({
          draft: { ...draft, ...bad } as ConversationRoutineDraft,
          routines: [],
          nowMs: NOW,
        }),
      ).toBe(null);
    }
  });
});
