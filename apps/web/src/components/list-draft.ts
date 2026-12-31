import { useState } from "react";

/**
 * Ticks over a stored list, kept as what was changed of it: the rest shows,
 * and stays, as it is stored by the time of the save.
 */
export function useListDraft(stored: readonly string[]) {
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const set = (id: string, on: boolean) =>
    setChanged((before) => new Map(before).set(id, on));
  const isOn = (id: string) => changed.get(id) ?? stored.includes(id);
  const now = new Set(stored);
  const ids = [...changed.keys()];
  return {
    isOn,
    set,
    /** What is on: the stored first, then what was added, as it was. */
    on: [...new Set([...stored, ...ids])].filter(isOn),
    add: ids.filter((id) => isOn(id) && !now.has(id)),
    remove: ids.filter((id) => !isOn(id) && now.has(id)),
    reset: () => setChanged(new Map()),
  };
}
