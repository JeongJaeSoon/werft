import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CiStop, ciStopNote, createCiStopNotes } from "./ci-stop-notes.ts";
import { commentMarker } from "./pull-request-service.ts";

const STOPPED = new Date("2026-12-20T12:00:00Z");
const LINE = "**Dev helper**";
const stop = (): CiStop => ({
  workId: randomUUID(),
  sessionId: randomUUID(),
  repositoryId: "acme/api",
  number: 7,
  stoppedAt: STOPPED,
  failed: ["unit"],
});

/** One pass over `stops`, `hoursOn` after they stopped. */
async function pass(
  stops: CiStop[],
  upsertComment: () => Promise<never>,
  { hoursOn = 0, granted = true } = {},
) {
  const wrote: unknown[][] = [];
  const told: [string, Date | null][] = [];
  const warned: unknown[] = [];
  const now = new Date(STOPPED.getTime() + hoursOn * 3_600_000);
  await createCiStopNotes({
    store: {
      ciStopsToTell: async () => stops,
      ciStopTold: async (workId, againAt) => {
        told.push([workId, againAt]);
      },
    },
    gate: {
      grant: async () =>
        granted
          ? {
              api: {
                upsertComment: (...call) => {
                  wrote.push(call);
                  return upsertComment();
                },
              },
            }
          : null,
    },
    lineOf: async () => LINE,
    logger: { warn: (...said) => warned.push(said) },
    now: () => now,
  }).runOnce();
  return { wrote, told, warned, now };
}
const written = async () => undefined as never;
const down = async (): Promise<never> => {
  throw new Error("GitHub is down");
};

test("the pull request is told once, under the agent's name, by one comment however often it is sent", async () => {
  const one = stop();
  const { wrote, told } = await pass([one], written);
  expect(wrote).toEqual([
    [
      7,
      commentMarker(one.sessionId, `ci-stopped-${+STOPPED}`),
      expect.stringMatching(/^\*\*Dev helper\*\*\n\n.*`unit`$/s),
    ],
  ]);
  expect(told).toEqual([[one.workId, null]]);
});

test("GitHub down is tried again in five minutes for a day, and holds up no other", async () => {
  const stops = [stop(), stop()];
  const { told, warned, now } = await pass(stops, down);
  const again = new Date(now.getTime() + 5 * 60_000);
  expect(told).toEqual(stops.map(({ workId }) => [workId, again]));
  expect(warned).toHaveLength(2);
  expect((await pass(stops, down, { hoursOn: 24 })).told).toEqual(
    stops.map(({ workId }) => [workId, null]),
  );
});

test("where the agent may write to it no more, it is let go", async () => {
  const one = stop();
  const { wrote, told } = await pass([one], written, { granted: false });
  expect(wrote).toEqual([]);
  expect(told).toEqual([[one.workId, null]]);
});

test("a check's name stays a name: no mention, no markdown, ten at most", () => {
  const note = ciStopNote(["`@octocat`\n# hi", ..."abcdefghijk"]);
  const [, names] = note.split("\n\n");
  expect(names).toContain("`@octocat # hi`, `a`");
  expect(names).toEndWith("`i`, …");
  expect(ciStopNote([])).not.toContain("\n");
});
