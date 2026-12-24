import type { MemoryAccess } from "@werft-ai/contracts";
import type { MessageKey, Translate } from "../i18n/i18n.tsx";

// The web reads contracts as types only, so the order is kept here; the
// record makes a new value a type error until it is ranked.
const RANK = {
  off: 0,
  read_only: 1,
  read_write: 2,
} as const satisfies Record<MemoryAccess, number>;

export const MEMORY_ACCESS_VALUES = [
  "off",
  "read_only",
  "read_write",
] as const satisfies readonly MemoryAccess[];

const LABEL = {
  off: "memoryAccess.value.off",
  read_only: "memoryAccess.value.read_only",
  read_write: "memoryAccess.value.read_write",
} as const satisfies Record<MemoryAccess, MessageKey>;

/** Whether a setting would sit above the ceiling, as the server judges it. */
export const aboveCeiling = (access: MemoryAccess, ceiling: MemoryAccess) =>
  RANK[access] > RANK[ceiling];

export const memoryAccessLabel = (t: Translate, access: MemoryAccess) =>
  t(LABEL[access]);
