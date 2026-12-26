import { describe, expect, test } from "bun:test";
import { parseSessionId } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type AskedHandover,
  type BackgroundWorker,
  type HandoverFacts,
  handoverCandidates,
  seatHandoversWanted,
} from "./handover.ts";
import {
  type OwnerFacts,
  planLaunches,
  SEAT_RULES,
  type WaitingSession,
} from "./launch-order.ts";

const NOW = new Date("2026-12-16T00:00:00Z");
/** The idle time a worker was started with: its person may still be there under it. */
const IDLE_MS = 120_000;
const ASK_AFTER_MS = SEAT_RULES.yieldAskAfterWaitMs;
const UNTOLD_MS = SEAT_RULES.handoverUntoldMs;
const owner = (key: string) => queueOwnerKeySchema.parse(key);
const CHAT = queueSourceKeySchema.parse("chat");
const id = () => parseSessionId(crypto.randomUUID());

/** A session in line for `waitedS` seconds; `person` marks one a person waits on. */
const waits = (
  who: string,
  waitedS: number,
  over: Partial<WaitingSession> = {},
): WaitingSession => ({
  sessionId: id(),
  owner: owner(who),
  source: CHAT,
  since: new Date(NOW.getTime() - waitedS * 1_000),
  releasedAt: null,
  waitedMs: waitedS * 1_000,
  long: false,
  ...over,
});
const person = (
  who: string,
  waitedS = 60,
  over: Partial<WaitingSession> = {},
) => waits(`user:${who}`, waitedS, { awaitedByPerson: true, ...over });

/** A worker left with background work `idleS` seconds ago. */
const worker = (
  name: string,
  idleS: number,
  over: Partial<BackgroundWorker> = {},
): BackgroundWorker => ({
  executionId: name,
  sessionId: id(),
  idleForMs: idleS * 1_000,
  busy: false,
  stayed: false,
  unsaved: false,
  ...over,
});

/** An ask last heard of `heardS` seconds ago: told then, or asked and not told. */
const asked = (name: string, told: boolean, heardS = 5): AskedHandover => ({
  executionId: name,
  sessionId: id(),
  told,
  heardForMs: heardS * 1_000,
});

const facts = (over: Partial<HandoverFacts> = {}): HandoverFacts => ({
  slotLimit: 10,
  ownerSharePercent: SEAT_RULES.ownerSharePercent,
  free: 0,
  returning: 0,
  owners: [],
  waiting: [],
  idleMs: IDLE_MS,
  askAfterWaitMs: ASK_AFTER_MS,
  untoldMs: UNTOLD_MS,
  workers: [],
  asked: [],
  now: NOW,
  ...over,
});

const names = (items: readonly { executionId: string }[]) =>
  items.map((item) => item.executionId);

describe("seatHandoversWanted", () => {
  test("with every slot taken and one person waiting, asks only the background worker idle longest", () => {
    const verdict = seatHandoversWanted(
      facts({
        waiting: [person("ann")],
        workers: [worker("five-min", 300), worker("ten-min", 600)],
      }),
    );

    expect(names(verdict.ask)).toEqual(["ten-min"]);
    expect(names(verdict.spare)).toEqual(["five-min"]);
    expect(verdict.withdraw).toEqual([]);
  });

  test("a session with a routine's turn waiting asks as a person's does", () => {
    const waiting = [waits("agent:r", 11, { awaitedByRoutine: true })];
    const verdict = seatHandoversWanted(
      facts({ waiting, workers: [worker("a", 600)] }),
    );
    expect(verdict.ask).toHaveLength(1);
  });

  test("asks nothing for a key's, a look-around run's or a bot's session, however many wait", () => {
    const workers = [worker("a", 600), worker("b", 300)];
    for (const waiting of [
      [waits("agent:key", 600)],
      [waits("agent:routine", 600, { long: true })],
      [waits("agent:bot", 600, { long: true }), waits("agent:key", 900)],
      Array.from({ length: 50 }, (_, i) => waits(`agent:r${i}`, 600)),
    ]) {
      const verdict = seatHandoversWanted(facts({ waiting, workers }));
      expect(verdict.ask).toEqual([]);
    }
  });

  test("asks nothing while a slot is free, or with no slots at all", () => {
    const ann = person("ann");
    const ben = person("ben");
    const workers = [worker("a", 600), worker("b", 300)];
    // One free slot serves one of the two; the pass launches there first,
    // and no background work is stopped beside a slot nobody holds.
    expect(
      seatHandoversWanted(facts({ free: 1, waiting: [ann, ben], workers })).ask,
    ).toEqual([]);
    expect(
      seatHandoversWanted(facts({ slotLimit: 0, waiting: [ann, ben], workers }))
        .ask,
    ).toEqual([]);
    expect(
      names(seatHandoversWanted(facts({ waiting: [ann, ben], workers })).ask),
    ).toEqual(["a", "b"]);
  });

  test("a slot already on its way back goes to the front of the line first, and only a person left behind asks", () => {
    const ann = person("ann", 600);
    const workers = [worker("a", 600)];
    // The one slot coming back is hers: nothing is asked.
    expect(
      seatHandoversWanted(facts({ returning: 1, waiting: [ann], workers })).ask,
    ).toEqual([]);
    // A key's session ahead of her in line takes it: she still waits.
    const key = waits("agent:key", 900);
    const owners: OwnerFacts[] = [
      { owner: ann.owner, running: 3, releasedAt: null, lastSource: null },
    ];
    expect(
      planLaunches({ seats: 1, slotLimit: 10, owners, waiting: [ann, key] })
        .launches[0]?.sessionId,
    ).toBe(key.sessionId);
    expect(
      names(
        seatHandoversWanted(
          facts({ returning: 1, owners, waiting: [ann, key], workers }),
        ).ask,
      ),
    ).toEqual(["a"]);
  });

  test("a worker with a turn open or queued, or one that stayed after it was told, is not asked", () => {
    const verdict = seatHandoversWanted(
      facts({
        waiting: [person("ann"), person("ben")],
        workers: [
          worker("busy", 900, { busy: true }),
          worker("stayed", 800, { stayed: true }),
          worker("idle", 300),
        ],
      }),
    );

    expect(names(verdict.ask)).toEqual(["idle"]);
    expect(verdict.spare).toEqual([]);
  });

  test("a worker idle for less than its idle time is not asked; one idle for exactly that long is", () => {
    const ann = person("ann");
    const ask = (idleForMs: number) =>
      names(
        seatHandoversWanted(
          facts({
            waiting: [ann],
            workers: [{ ...worker("w", 0), idleForMs }],
          }),
        ).ask,
      );

    expect(ask(IDLE_MS - 1)).toEqual([]);
    expect(ask(IDLE_MS)).toEqual(["w"]);
    expect(ask(IDLE_MS + 1)).toEqual(["w"]);
  });

  test("a worker that would lose work is asked after those that lose none, and one for each person", () => {
    const lost = { unsaved: true };
    const workers = [
      worker("lost-long", 9_000, lost),
      worker("lost", 700, lost),
      worker("background", 300),
      worker("lost-stayed", 9_900, { ...lost, stayed: true }),
    ];
    const ask = (...people: string[]) =>
      seatHandoversWanted(
        facts({ waiting: people.map((who) => person(who)), workers }),
      );

    expect(names(ask("ann").ask)).toEqual(["background"]);
    expect(names(ask("ann").spare)).toEqual(["lost-long", "lost"]);
    expect(names(ask("ann", "ben").ask)).toEqual(["background", "lost-long"]);
    expect(ask().ask).toEqual([]);
  });

  test("a person asks only once they waited past the ask time", () => {
    const workers = [worker("a", 600)];
    const ask = (waitedMs: number) =>
      seatHandoversWanted(
        facts({ waiting: [{ ...person("ann"), waitedMs }], workers }),
      ).ask.length;

    expect(ask(ASK_AFTER_MS)).toBe(0);
    expect(ask(ASK_AFTER_MS + 1)).toBe(1);
  });

  test("a person whose last launch gave its slot back for room asks nothing", () => {
    const verdict = seatHandoversWanted(
      facts({
        waiting: [person("ann", 60, { returnedForRoom: true })],
        workers: [worker("a", 600)],
      }),
    );

    expect(verdict.ask).toEqual([]);
  });

  test("a person on a session back to carry a yielded turn on, or long work, asks like any other", () => {
    for (const over of [{ carriesYield: true }, { long: true }]) {
      const verdict = seatHandoversWanted(
        facts({
          waiting: [person("ann", 60, over)],
          workers: [worker("a", 600)],
        }),
      );
      expect(names(verdict.ask)).toEqual(["a"]);
    }
  });

  test("an ask that stands counts as its slot coming: one person asks no second worker, two ask one more", () => {
    const workers = [worker("a", 600), worker("b", 300)];
    for (const standing of [asked("x", true), asked("x", false)]) {
      const one = seatHandoversWanted(
        facts({ waiting: [person("ann")], workers, asked: [standing] }),
      );
      expect(one.ask).toEqual([]);
      expect(one.withdraw).toEqual([]);

      const two = seatHandoversWanted(
        facts({
          waiting: [person("ann"), person("ben")],
          workers,
          asked: [standing],
        }),
      );
      expect(names(two.ask)).toEqual(["a"]);
      expect(two.withdraw).toEqual([]);
    }
  });

  for (const [what, told] of [
    ["nobody was told of", false],
    ["whose worker was told", true],
  ] as const) {
    test(`an ask ${what} for longer than the untold time counts for nothing, and is left as it is while a person waits`, () => {
      const workers = [worker("a", 600)];
      const waiting = [person("ann")];
      const at = (heardForMs: number, untoldMs: number = UNTOLD_MS) =>
        seatHandoversWanted(
          facts({
            waiting,
            workers,
            untoldMs,
            asked: [{ ...asked("x", told), heardForMs }],
          }),
        );

      // For exactly that long it is still the person's slot coming.
      expect(at(UNTOLD_MS).ask).toEqual([]);
      const stale = at(UNTOLD_MS + 1);
      expect(names(stale.ask)).toEqual(["a"]);
      expect(stale.withdraw).toEqual([]);
      // With no such time the same ask would hold the person up for good.
      expect(at(UNTOLD_MS + 1, Number.POSITIVE_INFINITY).ask).toEqual([]);
      expect(at(UNTOLD_MS * 100, Number.POSITIVE_INFINITY).ask).toEqual([]);
    });
  }

  test("each person left waiting asks one worker past the asks still counted: one that was told too long ago is made up for, and never asked again or taken back", () => {
    const slow = { ...asked("slow", true), heardForMs: UNTOLD_MS + 1 };
    const inTime = { ...asked("in-time", true), heardForMs: UNTOLD_MS };
    const workers = [worker("a", 600), worker("b", 300)];

    // One person: the worker told in time brings their slot, the slow one none.
    const one = seatHandoversWanted(
      facts({ waiting: [person("ann")], workers, asked: [slow, inTime] }),
    );
    expect(one.ask).toEqual([]);
    expect(one.withdraw).toEqual([]);
    // Two people: one more worker, and it is not the slow one again.
    const two = seatHandoversWanted(
      facts({
        waiting: [person("ann"), person("ben")],
        workers,
        asked: [slow, inTime],
      }),
    );
    expect(names(two.ask)).toEqual(["a"]);
    expect(names(two.spare)).toEqual(["b"]);
    expect(two.withdraw).toEqual([]);
    // Nobody left waiting: told, it is still its worker's to finish.
    expect(
      seatHandoversWanted(facts({ workers, asked: [slow, inTime] })).withdraw,
    ).toEqual([]);
  });

  test("takes back the asks not told yet once no person is left waiting for them, and never one that was told", () => {
    const told = asked("told", true);
    const fresh = asked("fresh", false);
    const stale = asked("stale", false, UNTOLD_MS / 1_000 + 60);
    const workers = [worker("a", 600)];
    const all = [told, fresh, stale];

    // The person got another slot, only a key's session waits, or a slot is free.
    for (const over of [
      { waiting: [] },
      { waiting: [waits("agent:key", 600)] },
      { waiting: [person("ann")], returning: 1 },
      { waiting: [person("ann")], free: 1 },
    ]) {
      const verdict = seatHandoversWanted(
        facts({ ...over, workers, asked: all }),
      );
      expect(verdict.ask).toEqual([]);
      expect(names(verdict.withdraw).sort()).toEqual(["fresh", "stale"]);
    }
    // One person: the told one is their slot, the rest go back.
    expect(
      names(
        seatHandoversWanted(
          facts({ waiting: [person("ann")], workers, asked: all }),
        ).withdraw,
      ).sort(),
    ).toEqual(["fresh", "stale"]);
  });

  test("with fewer people than asks not told yet, keeps the asks made first and takes the later ones back", () => {
    const first = asked("first", false, 20);
    const second = asked("second", false, 10);
    const third = asked("third", false, 5);
    const verdict = seatHandoversWanted(
      facts({
        waiting: [person("ann"), person("ben")],
        workers: [worker("a", 600)],
        asked: [third, first, second],
      }),
    );

    expect(verdict.ask).toEqual([]);
    expect(names(verdict.withdraw)).toEqual(["third"]);
  });

  test("the takers are the sessions given a slot on its way back and the people a worker is asked for", () => {
    const ann = person("ann", 600);
    const ben = person("ben", 300);
    const verdict = seatHandoversWanted(
      facts({
        returning: 1,
        waiting: [ann, ben],
        workers: [worker("a", 600)],
      }),
    );

    expect(verdict.takers).toEqual([ann.sessionId, ben.sessionId]);
    expect(names(verdict.ask)).toEqual(["a"]);
  });

  test("with as many warm seats as people waiting, no background worker is asked, and the people are the takers", () => {
    const ann = person("ann", 1);
    const ben = person("ben", 1);
    const verdict = seatHandoversWanted(
      facts({
        warm: 2,
        waiting: [ann, ben],
        workers: [worker("a", 600), worker("b", 300)],
      }),
    );

    // Neither waited past the ask time: a warm seat is given with no wait.
    expect(verdict.ask).toEqual([]);
    expect(verdict.spare).toEqual([]);
    expect(verdict.takers).toEqual([ann.sessionId, ben.sessionId]);
  });

  test("with one warm seat and two people waiting, asks only the worker idle longest, for one of them", () => {
    const verdict = seatHandoversWanted(
      facts({
        warm: 1,
        waiting: [person("ann"), person("ben")],
        workers: [worker("a", 600), worker("b", 300)],
      }),
    );

    expect(names(verdict.ask)).toEqual(["a"]);
    expect(names(verdict.spare)).toEqual(["b"]);
    expect(verdict.takers).toHaveLength(2);
  });

  test("a warm seat is counted as a waiting person's, ahead of an agent's session in front of them in line", () => {
    const ann = person("ann", 600);
    // Short of `personSeatOpensAfterMs`, past which it would take a person's seat too.
    const key = waits("agent:key", 120);
    const owners: OwnerFacts[] = [
      { owner: ann.owner, running: 3, releasedAt: null, lastSource: null },
    ];
    const workers = [worker("a", 600)];
    // By the line alone the key's session takes the one seat.
    expect(
      planLaunches({ seats: 1, slotLimit: 10, owners, waiting: [ann, key] })
        .launches[0]?.sessionId,
    ).toBe(key.sessionId);

    const verdict = seatHandoversWanted(
      facts({ warm: 1, owners, waiting: [ann, key], workers }),
    );

    expect(verdict.ask).toEqual([]);
    expect(verdict.takers).toEqual([ann.sessionId]);
  });

  test("a warm seat takes back the asks not told yet, and leaves the one already told", () => {
    const fresh = asked("fresh", false);
    const told = asked("told", true);
    const workers = [worker("a", 600)];
    const ann = person("ann");
    const withdrawn = (warm: number, standing: AskedHandover[]) =>
      names(
        seatHandoversWanted(
          facts({ warm, waiting: [ann], workers, asked: standing }),
        ).withdraw,
      );

    // Without a warm seat the one ask not told yet is still the person's.
    expect(withdrawn(0, [fresh])).toEqual([]);
    expect(withdrawn(1, [fresh])).toEqual(["fresh"]);
    // One told is its worker's to finish, warm seat or not.
    expect(withdrawn(1, [told])).toEqual([]);
    expect(withdrawn(1, [told, fresh])).toEqual(["fresh"]);
  });

  test("with no warm seat said, or none, the verdict is what it was", () => {
    const f = facts({
      returning: 1,
      waiting: [person("ann"), person("ben"), person("cho")],
      workers: [worker("a", 600), worker("b", 300)],
    });

    expect(seatHandoversWanted({ ...f, warm: 0 })).toEqual(
      seatHandoversWanted(f),
    );
    // One seat on its way back, so two of the three people are left.
    expect(names(seatHandoversWanted(f).ask)).toEqual(["a", "b"]);
  });

  test.each([
    ["NaN", Number.NaN],
    ["negative", -1],
    ["infinite", Number.POSITIVE_INFINITY],
    ["negative infinite", Number.NEGATIVE_INFINITY],
  ])("a %s warm count is no warm seat", (_, warm) => {
    // A third worker that may be asked: a count taken off the seat on its
    // way back would leave three people and ask it too.
    const f = facts({
      returning: 1,
      waiting: [person("ann"), person("ben"), person("cho")],
      workers: [worker("a", 600), worker("b", 300), worker("c", 200)],
    });

    expect(seatHandoversWanted({ ...f, warm })).toEqual(
      seatHandoversWanted({ ...f, warm: 0 }),
    );
    // The seat on its way back still serves one of the three people.
    expect(names(seatHandoversWanted({ ...f, warm }).ask)).toEqual(["a", "b"]);
  });

  test("a fractional warm count gives its whole seats only", () => {
    const f = facts({
      waiting: [person("ann"), person("ben"), person("cho")],
      workers: [worker("a", 600), worker("b", 300), worker("c", 200)],
    });

    expect(seatHandoversWanted({ ...f, warm: 1.5 })).toEqual(
      seatHandoversWanted({ ...f, warm: 1 }),
    );
    expect(names(seatHandoversWanted({ ...f, warm: 1.5 }).ask)).toEqual([
      "a",
      "b",
    ]);
  });

  test("a seat on its way back and a warm seat serve two people, and no worker is asked", () => {
    const verdict = seatHandoversWanted(
      facts({
        returning: 1,
        warm: 1,
        waiting: [person("ann", 600), person("ben", 600)],
        workers: [worker("a", 600), worker("b", 300)],
      }),
    );

    expect(verdict.ask).toEqual([]);
    expect(verdict.takers).toHaveLength(2);
  });

  test("two warm seats both go to people ahead of agents' sessions in front of them in line", () => {
    const ann = person("ann", 600);
    const ben = person("ben", 600);
    // Short of `personSeatOpensAfterMs`, past which they would take a person's seat too.
    const k1 = waits("agent:k1", 120);
    const k2 = waits("agent:k2", 120);
    const owners: OwnerFacts[] = [
      { owner: ann.owner, running: 3, releasedAt: null, lastSource: null },
      { owner: ben.owner, running: 3, releasedAt: null, lastSource: null },
    ];

    const verdict = seatHandoversWanted(
      facts({
        warm: 2,
        owners,
        waiting: [ann, ben, k1, k2],
        workers: [worker("a", 600)],
      }),
    );

    expect(verdict.ask).toEqual([]);
    expect(verdict.takers).toEqual([ann.sessionId, ben.sessionId]);
  });

  test("handoverCandidates orders the workers that may be asked by how long they were idle, then by execution", () => {
    expect(
      names(
        handoverCandidates(
          [
            worker("b", 300),
            worker("c", 600),
            worker("a", 300),
            worker("young", 60),
            worker("busy", 900, { busy: true }),
          ],
          IDLE_MS,
        ),
      ),
    ).toEqual(["c", "a", "b"]);
  });
});

describe("seatHandoversWanted, for any line", () => {
  const OWNERS = [
    "user:ann",
    "user:ben",
    "user:cho",
    "agent:key",
    "agent:routine",
  ];
  // Made as the file loads and sorted, so a session's place among the ids
  // follows its index on every run: a seed replays the same order.
  const SESSIONS = Array.from({ length: 40 }, id).sort();
  const sessionAt = (i: number) => SESSIONS[i] ?? id();
  const waitingArb = fc.array(
    fc.record({
      owner: fc.constantFrom(...OWNERS),
      waitedMs: fc.constantFrom(
        0,
        ASK_AFTER_MS,
        ASK_AFTER_MS + 1,
        60_000,
        600_000,
      ),
      awaitedByPerson: fc.boolean(),
      long: fc.constantFrom(false, false, false, true),
      returnedForRoom: fc.constantFrom(false, false, false, false, true),
      carriesYield: fc.constantFrom(false, false, false, false, true),
    }),
    { maxLength: 12 },
  );
  const workersArb = fc.array(
    fc.record({
      idleForMs: fc.constantFrom(
        0,
        IDLE_MS - 1,
        IDLE_MS,
        IDLE_MS + 1,
        300_000,
        600_000,
        900_000,
      ),
      busy: fc.constantFrom(false, false, false, true),
      stayed: fc.constantFrom(false, false, false, true),
      unsaved: fc.constantFrom(false, false, false, true),
    }),
    { maxLength: 8 },
  );
  const askedArb = fc.array(
    fc.record({
      told: fc.boolean(),
      heardForMs: fc.constantFrom(0, 5_000, UNTOLD_MS, UNTOLD_MS + 1),
    }),
    { maxLength: 4 },
  );
  const factsArb = fc
    .record({
      slotLimit: fc.constantFrom(0, 4, 10, 10, 10),
      free: fc.constantFrom(0, 0, 0, 0, 1, 2),
      returning: fc.constantFrom(0, 0, 0, 1, 2, 3),
      running: fc.array(fc.constantFrom(0, 0, 1, 3, 6), {
        minLength: OWNERS.length,
        maxLength: OWNERS.length,
      }),
      waiting: waitingArb,
      workers: workersArb,
      asked: askedArb,
    })
    .map(
      (seed): HandoverFacts =>
        facts({
          slotLimit: seed.slotLimit,
          free: seed.free,
          returning: seed.returning,
          owners: OWNERS.map((key, i) => ({
            owner: owner(key),
            running: seed.running[i] ?? 0,
            releasedAt: null,
            lastSource: null,
          })),
          waiting: seed.waiting.map((w, i) => ({
            sessionId: sessionAt(i),
            owner: owner(w.owner),
            source: CHAT,
            since: new Date(NOW.getTime() - w.waitedMs - i),
            releasedAt: null,
            waitedMs: w.waitedMs,
            long: w.long,
            returnedForRoom: w.returnedForRoom,
            ...(w.carriesYield ? { carriesYield: true } : {}),
            ...(w.awaitedByPerson ? { awaitedByPerson: true } : {}),
          })),
          workers: seed.workers.map((w, i) => ({
            executionId: `worker-${i}`,
            sessionId: sessionAt(20 + i),
            ...w,
          })),
          asked: seed.asked.map((a, i) => ({
            executionId: `asked-${i}`,
            sessionId: sessionAt(30 + i),
            ...a,
          })),
        }),
    );

  /** The people still left waiting once the slots on their way back are given out. */
  const peopleLeft = (f: HandoverFacts) => {
    const served = new Set<string>(
      planLaunches({
        seats: f.returning,
        slotLimit: f.slotLimit,
        ownerSharePercent: f.ownerSharePercent,
        owners: f.owners,
        waiting: f.waiting,
        now: f.now,
      }).launches.map((launch) => launch.sessionId),
    );
    return f.waiting.filter(
      (w) =>
        w.awaitedByPerson === true &&
        !served.has(w.sessionId) &&
        w.returnedForRoom !== true &&
        w.waitedMs > f.askAfterWaitMs,
    ).length;
  };
  const standing = (f: HandoverFacts) =>
    f.asked.filter((a) => a.heardForMs <= f.untoldMs).length;

  test("P1: never more asks than the people left waiting less the asks that stand, nor than the workers that may be asked", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const { ask } = seatHandoversWanted(f);
        const most = Math.max(0, peopleLeft(f) - standing(f));
        expect(ask.length).toBeLessThanOrEqual(most);
        expect(ask.length).toBeLessThanOrEqual(
          handoverCandidates(f.workers, f.idleMs).length,
        );
        // And exactly that many while workers last and no slot is free.
        if (f.slotLimit > 0 && f.free === 0) {
          expect(ask.length).toBe(
            Math.min(most, handoverCandidates(f.workers, f.idleMs).length),
          );
        }
      }),
      { runs: 500 },
    );
  });

  test("P2: with no person waiting nothing is asked, and sessions nobody waits on never add an ask when no slot is on its way back", () => {
    assertProperty(
      fc.property(factsArb, fc.integer({ min: 1, max: 30 }), (f, extra) => {
        const nobody = f.waiting.map(({ awaitedByPerson: _, ...w }) => w);
        expect(seatHandoversWanted({ ...f, waiting: nobody }).ask).toEqual([]);
        const more = Array.from({ length: extra }, (_, i) =>
          waits(OWNERS[3 + (i % 2)] ?? "agent:key", 600 + i),
        );
        // A slot on its way back goes by the line, where a session
        // nobody waits on may stand ahead of a person: only then can
        // one more of them leave a person waiting who was served.
        const still = { ...f, returning: 0 };
        expect(
          seatHandoversWanted({
            ...still,
            waiting: [...still.waiting, ...more],
          }).ask.length,
        ).toBe(seatHandoversWanted(still).ask.length);
        // With slots on their way back, never more asks than people.
        expect(
          seatHandoversWanted({ ...f, waiting: [...f.waiting, ...more] }).ask
            .length,
        ).toBeLessThanOrEqual(
          f.waiting.filter((w) => w.awaitedByPerson === true).length,
        );
      }),
      { runs: 300 },
    );
  });

  test("P3: one more slot free or on its way back never adds an ask", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const before = seatHandoversWanted(f).ask.length;
        expect(
          seatHandoversWanted({ ...f, free: f.free + 1 }).ask.length,
        ).toBeLessThanOrEqual(before);
        expect(
          seatHandoversWanted({ ...f, returning: f.returning + 1 }).ask.length,
        ).toBeLessThanOrEqual(before);
      }),
      { runs: 500 },
    );
  });

  test("P3b: one more warm seat never adds an ask", () => {
    assertProperty(
      fc.property(factsArb, fc.integer({ min: 0, max: 3 }), (f, warm) => {
        expect(
          seatHandoversWanted({ ...f, warm: warm + 1 }).ask.length,
        ).toBeLessThanOrEqual(seatHandoversWanted({ ...f, warm }).ask.length);
      }),
      { runs: 500 },
    );
  });

  test("P3d: seats on their way back and warm seats together serve that many people, and only the rest are asked for", () => {
    assertProperty(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        (people, returning, warm) => {
          const waiting = Array.from({ length: people }, (_, i) =>
            person(`p${i}`, 600),
          );
          const verdict = seatHandoversWanted(
            facts({
              returning,
              warm,
              waiting,
              workers: waiting.map((_, i) => worker(`w${i}`, 600 - i)),
            }),
          );

          expect(verdict.ask).toHaveLength(
            Math.max(0, people - returning - warm),
          );
          expect(verdict.takers).toHaveLength(people);
        },
      ),
      { runs: 200 },
    );
  });

  test("P3c: with no warm seat the verdict is the one without the fact", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        expect(seatHandoversWanted({ ...f, warm: 0 })).toEqual(
          seatHandoversWanted(f),
        );
      }),
      { runs: 300 },
    );
  });

  test("P4: no worker is asked while one that loses less, or as much and idle for longer, may be asked and was not", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const { ask, spare } = seatHandoversWanted(f);
        const chosen = new Set(ask.map((w) => w.executionId));
        const passed = handoverCandidates(f.workers, f.idleMs).filter(
          (w) => !chosen.has(w.executionId),
        );
        if (ask.length > 0) expect(names(spare)).toEqual(names(passed));
        for (const other of passed) {
          for (const w of ask) {
            if (w.unsaved) expect(other.unsaved).toBe(true);
            if (w.unsaved === other.unsaved) {
              expect(other.idleForMs).toBeLessThanOrEqual(w.idleForMs);
            }
          }
        }
      }),
      { runs: 500 },
    );
  });

  test("P5: no worker asked, first or as a spare, has a turn open or queued, stayed, or is idle for less than the idle time", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const { ask, spare } = seatHandoversWanted(f);
        for (const w of [...ask, ...spare]) {
          expect(w.busy).toBe(false);
          expect(w.stayed).toBe(false);
          // How long one that loses work was idle is the store's to judge.
          if (!w.unsaved) {
            expect(w.idleForMs).toBeGreaterThanOrEqual(f.idleMs);
          }
        }
      }),
      { runs: 500 },
    );
  });

  test("P6: the same facts give the same verdict, whatever order the workers and asks were read in", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const first = seatHandoversWanted(f);
        expect(seatHandoversWanted(f)).toEqual(first);
        const shuffled = seatHandoversWanted({
          ...f,
          workers: [...f.workers].reverse(),
          asked: [...f.asked].reverse(),
        });
        expect(names(shuffled.ask)).toEqual(names(first.ask));
        expect(names(shuffled.spare)).toEqual(names(first.spare));
        expect(names(shuffled.withdraw).sort()).toEqual(
          names(first.withdraw).sort(),
        );
        expect(shuffled.takers).toEqual(first.takers);
      }),
      { runs: 500 },
    );
  });

  test("an ask is never both kept and taken back, and one that was told is never taken back", () => {
    assertProperty(
      fc.property(factsArb, (f) => {
        const { withdraw } = seatHandoversWanted(f);
        expect(new Set(names(withdraw)).size).toBe(withdraw.length);
        for (const a of withdraw) expect(a.told).toBe(false);
      }),
      { runs: 300 },
    );
  });
});
