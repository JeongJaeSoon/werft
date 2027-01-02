import { expect, test } from "bun:test";
import { createEnvironmentUpkeep } from "./environment-upkeep.ts";
import { environmentObjectKey } from "./objects.ts";
import type { EnvironmentPlanStore } from "./ports/environment-stores.ts";

const USED = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6d";
const LOST = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6e";

function cleaning(of: { forgotten: number[]; removeFails?: boolean }) {
  let stored = [USED, LOST].map((id) => ({ key: environmentObjectKey(id) }));
  const seen = { lists: 0, at: 0, fails: of.removeFails === true };
  const upkeep = createEnvironmentUpkeep({
    plans: {
      forget: async () => of.forgotten.shift() ?? 0,
      standing: async () => new Set([USED]),
    } as unknown as EnvironmentPlanStore,
    open: async () => null,
    files: {
      async list() {
        seen.lists += 1;
        return stored;
      },
      async remove(one) {
        if (seen.fails) throw new Error("the store is away");
        stored = stored.filter((each) => each !== one);
      },
    },
    logger: { warn() {} },
    now: () => seen.at,
  });
  return { upkeep, seen, left: () => stored.map(({ key }) => key) };
}

test("the first pass deletes a file the database has lost count of", async () => {
  const { upkeep, left } = cleaning({ forgotten: [0] });
  await upkeep.clean();
  expect(left()).toEqual([environmentObjectKey(USED)]);
});

test("files are looked through once a preparation went, and each hour", async () => {
  const { upkeep, seen } = cleaning({ forgotten: [0, 0, 1, 0] });
  for (const at of [0, 1, 2, 3_600_003]) {
    seen.at = at;
    await upkeep.clean();
  }
  expect(seen.lists).toBe(3);
});

test("a file that could not be deleted is tried again at the next pass", async () => {
  const { upkeep, seen, left } = cleaning({
    forgotten: [1, 0],
    removeFails: true,
  });
  await expect(upkeep.clean()).rejects.toThrow("the store is away");
  seen.fails = false;
  await upkeep.clean();
  expect(left()).toEqual([environmentObjectKey(USED)]);
});
