import type {
  ReceiptOperation,
  ReceiptRead,
} from "../packages/contracts/src/index.ts";
import {
  didReceipt,
  RECEIPT_READERS,
  readsReceipt,
} from "../packages/platform/src/sessions/receipt-readers.ts";
import {
  AGENT,
  type Column,
  callerOf,
  PEOPLE,
  reason,
  SESSION,
  WORKSPACE,
} from "../packages/platform/src/testing/decision-world.ts";
import { CELL_WORDS, far, near } from "./permission-matrix.ts";

// The table in docs/architecture/permissions.md of who reads what a receipt
// holds, asked of the judges and the policy themselves:
// `bun scripts/receipt-readers.ts` prints it.

const other = () => crypto.randomUUID();
type Scene = {
  readonly name: string;
  readonly kind: string;
  /** What the receipt is on, where the reader's own id makes a difference. */
  readonly id?: (self: string) => string;
  readonly result?: (self: string) => unknown;
  /** A person's, which most groups have none of. */
  readonly persons?: true;
};

/** Every thing a receipt is on, and whose it is where its `result` says so. */
export const SCENES: readonly Scene[] = [
  { name: "세션", kind: "session", id: () => SESSION },
  { name: "대화", kind: "conversation" },
  { name: "에이전트", kind: "agent", id: () => AGENT },
  {
    name: "채널 연결",
    kind: "surface_binding",
    result: () => ({ agent_id: AGENT }),
  },
  { name: "루틴", kind: "routine" },
  { name: "개인 루틴", kind: "person_routine" },
  {
    name: "에이전트의 키",
    kind: "api_key",
    result: () => ({ agent_id: AGENT }),
  },
  {
    name: "다른 사람의 개인 키",
    kind: "api_key",
    result: () => ({ agent_id: null, owner_user_id: other() }),
  },
  {
    name: "자기 개인 키",
    kind: "api_key",
    result: (self) => ({ agent_id: null, owner_user_id: self }),
  },
  {
    name: "워크스페이스",
    kind: "workspace",
    result: () => ({ subject: "workspace", after: {} }),
  },
  {
    name: "워크스페이스, 에이전트의 것",
    kind: "workspace",
    result: () => ({ subject: `agent:${AGENT}`, agent_id: AGENT }),
  },
  {
    name: "워크스페이스, 자기 것",
    kind: "workspace",
    result: (self) => ({ subject: `user:${self}`, user_id: self }),
    persons: true,
  },
  {
    name: "워크스페이스, 다른 사람의 것",
    kind: "workspace",
    result: () => ({ subject: `user:${other()}`, user_id: other() }),
    persons: true,
  },
  { name: "스킬", kind: "skill" },
  { name: "스킬 묶음", kind: "extension_bundle" },
  { name: "팀", kind: "team" },
  { name: "초대", kind: "invite" },
  { name: "다른 사람", kind: "user" },
  { name: "자기", kind: "user", id: (self) => self },
];

/** The readers a row has a cell for; `who_did` is a member who did it. */
const READERS: readonly { column: Column; did?: true }[] = [
  { column: "primary" },
  { column: "admin" },
  { column: "agent_admin" },
  { column: "team_member" },
  { column: "outside" },
  { column: "outside", did: true },
  { column: "personal_key" },
  { column: "agent_key" },
];

function receiptOf(
  operation: string,
  scene: Scene,
  self: string,
  actorId: string,
): ReceiptRead {
  const id = scene.id?.(self) ?? other();
  return {
    id: other(),
    operation,
    target_ref:
      scene.kind === "session"
        ? { session_id: id, turn_id: null, request_id: null }
        : scene.kind === "user"
          ? { user_id: id, workspace_id: WORKSPACE }
          : {
              resource: { kind: scene.kind, id },
              workspace_id: WORKSPACE,
            },
    actor: {
      principal: { kind: "user", id: actorId },
      actor_user_id: actorId,
      agent_id: null,
    },
    status: "succeeded",
    result: scene.result?.(self) ?? null,
    error: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
  };
}

/** What one reader is told of an operation's receipt, near to it and far from it. */
async function cellOf(
  operation: string,
  scene: Scene,
  { column, did }: (typeof READERS)[number],
) {
  const person = column in PEOPLE ? (column as keyof typeof PEOPLE) : "outside";
  const self = column in PEOPLE ? PEOPLE[person] : other();
  const receipt = receiptOf(operation, scene, self, did ? self : other());
  const told = await Promise.all(
    [near(person), far].map((world) => {
      const caller = callerOf(column, world);
      return readsReceipt(receipt, caller, {
        did: didReceipt(receipt, caller),
        routineAgent: AGENT,
        allows: async (action, on) =>
          (await reason(column, action, on, world)) === "ok",
      });
    }),
  );
  if (told.every(Boolean)) return CELL_WORDS.ko.yes;
  if (told.some(Boolean)) return CELL_WORDS.ko.if;
  return did ? "결과만" : CELL_WORDS.ko.no;
}

const cellsOf = (operation: string, scene: Scene) =>
  Promise.all(READERS.map((reader) => cellOf(operation, scene, reader)));

/**
 * The table's body: for each group of operations one row per thing it is on,
 * leaving out whose it is where that changes no answer, or where nothing of a
 * person's is ever told them.
 */
export async function receiptReaderRows(): Promise<string[][]> {
  const groups = new Map<object, ReceiptOperation[]>();
  for (const [operation, readers] of Object.entries(RECEIPT_READERS)) {
    const group = groups.get(readers) ?? [];
    group.push(operation as ReceiptOperation);
    groups.set(readers, group);
  }
  const rows: string[][] = [];
  for (const [readers, operations] of groups) {
    const [operation] = operations as [ReceiptOperation];
    const first = new Map<string, string>();
    const group: string[][] = [];
    let toldPersons = false;
    for (const scene of SCENES.filter(({ kind }) => kind in readers)) {
      const cells = await cellsOf(operation, scene);
      toldPersons ||= scene.persons === true && cells[0] === CELL_WORDS.ko.yes;
      if (scene.persons && !toldPersons) continue;
      if (first.get(scene.kind) === cells.join()) continue;
      if (!first.has(scene.kind)) first.set(scene.kind, cells.join());
      group.push([scene.name, ...cells]);
    }
    if (group.length === 0) {
      const [scene] = SCENES as [Scene];
      group.push(["어느 것이든", ...(await cellsOf(operation, scene))]);
    }
    const names = operations.map((name) => `\`${name}\``).join(", ");
    rows.push(
      ...group.map((cells, at) => [at === 0 ? names : "┗ 위와 같음", ...cells]),
    );
  }
  return rows;
}

if (import.meta.main) {
  for (const row of await receiptReaderRows()) {
    console.log(`| ${row.join(" | ")} |`);
  }
}
