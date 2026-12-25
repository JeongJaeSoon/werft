// Test fixtures only: the bucket the deletion records are in.
import {
  type DeletionRecord,
  type DeletionRecordStore,
  deletionRecordKey,
} from "@werft-ai/platform";

/** It outlives every database of a test, as the real one does. */
export function deletionBucket() {
  const objects = new Map<string, string>();
  // `mute`: it stores the record, and its answer is lost.
  const state = { down: false, refusing: false, mute: false, writes: 0 };
  const store: DeletionRecordStore = {
    async write(record) {
      state.writes += 1;
      if (state.down) throw new Error("the bucket is away");
      if (state.refusing) return "refused";
      const key = deletionRecordKey(record);
      const body = JSON.stringify(record);
      if ((objects.get(key) ?? body) !== body) {
        throw new Error("another object is stored under the record's key");
      }
      objects.set(key, body);
      if (state.mute) throw new Error("no answer from the bucket");
      return "stored";
    },
    list: async () => [...objects.keys()].sort(),
    read: async (key) => objects.get(key) as string,
  };
  const records = () =>
    [...objects.values()].map((body) => JSON.parse(body) as DeletionRecord);
  return { store, objects, state, records };
}
