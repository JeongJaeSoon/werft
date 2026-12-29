import { createHash } from "node:crypto";
import {
  type AuthorizationAction,
  canonicalJsonOfJson,
  type MaskingRuleFile,
  type SettingDefinition,
  type SettingsPlan,
  type SettingsPlanAdd,
  type SettingsPlanLeave,
  type SettingsTodoItem,
} from "@werft-ai/contracts";
import { needsOf } from "../access-control/index.ts";
import { connectionNetworkOf, describeConfigError } from "../catalog/index.ts";
import type { SettingEntryAdd } from "../ports/setting-section.ts";
import { redirectHostOverlaps } from "../workers/index.ts";
import type {
  SettingsNow,
  SettingsWrites,
} from "./ports/settings-transfer-store.ts";
import { SettingsDocumentError } from "./settings-document.ts";
import {
  anyTransferLists,
  type EgressEntry,
  type Leave,
  shownAddress,
  type TRANSFER_LISTS,
  type TransferList,
  type TransferListId,
} from "./settings-transfer-lists.ts";

// What a version 2 settings file would do here, worked out from the file and
// what is here now, with nothing asked and nothing written.

/** The definitions a file can carry, as the wiring puts them together. */
export type TransferDefinitions = {
  /** Every list a file moves, by its id: who changes it and who reads it. */
  lists: ReadonlyMap<string, { change: string; read?: string }>;
  values: ReadonlyMap<string, SettingDefinition>;
};

export type SettingsFile = {
  lists: ReadonlyMap<TransferListId, ReadonlyMap<string, unknown>>;
  values: ReadonlyMap<string, unknown>;
  /** Settings it names that this version does not move. */
  unknown: ReadonlyMap<string, unknown>;
  /** Of the document as it came, for the plan's digest. */
  source: unknown;
};

/**
 * What the outside said of an address, its network or why it is left out; or
 * that the filter cannot use a masking rule.
 */
export type JudgedAddress =
  | { network: "public" | "private" }
  | { leave: "private_address" | "bad_address" | "bad_rule" };
/**
 * By `<list>:<id>`, and by `apiAddressKey` for an entry's API address; one not
 * asked about is absent.
 */
export type JudgedAddresses = ReadonlyMap<string, JudgedAddress>;

export const apiAddressKey = (listId: TransferListId, id: string) =>
  `${listId}.api:${id}`;

/** An entry's API address, private where asking or its name says so. */
function apiAddressOf(
  [listId, list]: readonly [TransferListId, TransferList<unknown>],
  id: string,
  entry: unknown,
  judged: JudgedAddresses,
): Pick<SettingsTodoItem, "api_address"> {
  const endpoint = list.apiAddress?.(entry) ?? null;
  const address = shownAddress(endpoint);
  if (address === null) return {};
  const answer = judged.get(apiAddressKey(listId, id));
  return {
    api_address: {
      address,
      network:
        answer !== undefined && "network" in answer
          ? answer.network
          : connectionNetworkOf({ endpoint }),
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const same = (a: unknown, b: unknown) =>
  canonicalJsonOfJson(a ?? null) === canonicalJsonOfJson(b ?? null);

/** The file read whole; a shape it cannot have refuses it whole. */
export function readSettingsFile(
  document: Record<string, unknown>,
  definitions: TransferDefinitions,
): SettingsFile {
  const values = new Map<string, unknown>();
  const unknown = new Map<string, unknown>();
  for (const [id, value] of Object.entries(document.settings ?? {})) {
    const definition = definitions.values.get(id);
    if (definition === undefined) {
      unknown.set(id, value);
      continue;
    }
    const read = definition.schema.safeParse(value);
    if (!read.success) {
      const field = `settings.${id}`;
      throw new SettingsDocumentError(
        `The settings document is invalid: ${field}: ${describeConfigError(read.error)}`,
        field,
      );
    }
    values.set(id, inFile(definition, read.data));
  }
  return {
    lists: new Map(
      anyTransferLists.map(([id, list]) => [id, list.parse(document)]),
    ),
    values,
    unknown,
    source: document,
  };
}

/** The part of a value a file carries. */
const inFile = (definition: SettingDefinition, value: unknown): unknown =>
  definition.inFile === undefined ? value : definition.inFile(value as never);

/** What is saved here, or the default; one this version cannot read as it is. */
function valueNow(definition: SettingDefinition, now: SettingsNow): unknown {
  if (!now.values.has(definition.id)) return definition.default;
  const stored = now.values.get(definition.id);
  const read = definition.schema.safeParse(stored);
  return read.success ? read.data : stored;
}

/** The plan, and what applying it writes. */
export function planSettingsTransfer(
  file: SettingsFile,
  now: SettingsNow,
  judged: JudgedAddresses,
  definitions: TransferDefinitions,
  /** Whether the policy lets the person take the action. */
  allows: (action: string) => boolean,
): { plan: SettingsPlan; writes: SettingsWrites } {
  const add: SettingsPlanAdd[] = [];
  const keep: SettingsPlan["keep"] = [];
  const leave: SettingsPlanLeave[] = [];
  const lists = new Map<string, SettingEntryAdd[]>();
  const may = (action: string) => allows(action) && now.holds(action);
  const leaving = (
    line: Pick<
      SettingsPlanLeave,
      "kind" | "id" | "address" | "api_address" | "value" | "now"
    >,
    { reason, fields = [] }: Leave,
    action?: string,
  ) =>
    leave.push({
      ...line,
      reason,
      fields,
      primary_owner:
        reason === "not_allowed" &&
        action !== undefined &&
        needsOf(action as AuthorizationAction)?.workspace === "primary_owner",
    });

  /** The entries a setting may name: here and in use, or added now. */
  const available = new Map<string, Set<string>>();
  for (const [listId, list] of anyTransferLists) {
    const held = now.lists.get(listId) ?? [];
    const byId = new Map(held.map((row) => [row.id, row]));
    const active = held.filter((row) => row.active && row.entry !== null);
    const adds: SettingEntryAdd[] = [];
    const ids = new Set(active.map(({ id }) => id));
    available.set(listId, ids);
    lists.set(listId, adds);
    const change = definitions.lists.get(listId)?.change ?? "";
    for (const [id, entry] of [...(file.lists.get(listId) ?? [])].sort(
      ([a], [b]) => (a < b ? -1 : 1),
    )) {
      const line = {
        kind: list.kind,
        id,
        address: list.address(id, entry),
        ...apiAddressOf([listId, list], id, entry, judged),
        ...(list.value === undefined ? {} : { value: list.value(entry) }),
      };
      const row = byId.get(id);
      if (row !== undefined) {
        const fields =
          row.entry === null ? ["key"] : list.differs(entry, row.entry);
        if (fields.length > 0) leaving(line, { reason: "different", fields });
        else keep.push({ ...line, inactive: !row.active });
        continue;
      }
      const answer = judged.get(`${listId}:${id}`);
      const refused: Leave | null = !may(change)
        ? { reason: "not_allowed" }
        : (list.refuses?.(id, entry, active, adds) ??
          (answer !== undefined && "leave" in answer
            ? { reason: answer.leave }
            : null));
      if (refused !== null) {
        leaving(line, refused, change);
        continue;
      }
      const network =
        answer !== undefined && "network" in answer
          ? answer.network
          : undefined;
      const last4 =
        listId === "connections" ? lastFourIn(file.source, id) : undefined;
      add.push({
        ...line,
        need: list.need(entry),
        ...(last4 === undefined ? {} : { last4 }),
        notes: list.notes(id, entry, network),
      });
      ids.add(id);
      adds.push({
        id,
        entry,
        ...(network === undefined ? {} : { network }),
      });
    }
  }

  const values = new Map<string, unknown>();
  const opened = (lists.get("egress") ?? []).flatMap(({ entry }) =>
    (entry as EgressEntry).kind === "allow" ? [entry as EgressEntry] : [],
  );
  for (const [id, value] of [...file.values].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const definition = definitions.values.get(id) as SettingDefinition;
    const current = valueNow(definition, now);
    const line = {
      kind: "setting" as const,
      id,
      address: null,
      value,
      // Only to one who may see it.
      ...(may(definition.read ?? definition.change)
        ? { now: inFile(definition, current) }
        : {}),
    };
    if (same(inFile(definition, current), value)) {
      keep.push({ ...line, inactive: false });
      continue;
    }
    const refs = definition.refs;
    // The one setting that names addresses: never one opened too.
    const unsaved =
      id === "packages_redirect_hosts" &&
      redirectHostOverlaps(value as string[], opened).length > 0
        ? "bad_address"
        : now.refused.get(id);
    const refused: Leave | null = !may(definition.change)
      ? { reason: "not_allowed" }
      : !same(current, definition.default)
        ? { reason: "different", fields: ["value"] }
        : refs
              ?.of(value as never)
              .some((ref) => !available.get(refs.list)?.has(ref))
          ? { reason: "missing_ref" }
          : unsaved !== undefined
            ? { reason: unsaved }
            : null;
    if (refused !== null) {
      leaving(line, refused, definition.change);
      continue;
    }
    add.push({
      ...line,
      need: null,
      notes:
        definition.widens?.(value as never) === true ? ["widens_access"] : [],
    });
    values.set(id, value);
  }
  for (const [id, value] of file.unknown) {
    leaving(
      { kind: "setting", id, address: null, value },
      { reason: "unknown" },
    );
  }

  const digest = `sha256:${createHash("sha256")
    .update(canonicalJsonOfJson({ file: file.source, add, keep, leave }))
    .digest("hex")}`;
  return { plan: { digest, add, keep, leave }, writes: { lists, values } };
}

/** The last four a file says a connection's key had where it came from. */
function lastFourIn(source: unknown, id: string): string | undefined {
  const section = isRecord(source) ? source.connections : undefined;
  const entry = isRecord(section) ? section[id] : undefined;
  if (!isRecord(entry)) return undefined;
  const from = isRecord(entry.auth) ? entry.auth : {};
  return typeof from.last4 === "string" && from.last4 !== ""
    ? from.last4.slice(-4)
    : undefined;
}

/** The file of what is here, holding only what the person may read. */
export function settingsFileOf(
  now: SettingsNow,
  definitions: TransferDefinitions,
  allows: (action: string) => boolean,
): Record<string, unknown> {
  const may = (of: { change: string; read?: string }) => {
    const action = of.read ?? of.change;
    return allows(action) && now.holds(action);
  };
  const document: Record<string, unknown> = { version: 2 };
  for (const [listId, list] of anyTransferLists) {
    const definition = definitions.lists.get(listId);
    if (definition === undefined || !may(definition)) continue;
    const rows = (now.lists.get(listId) ?? []).filter(
      (row) => row.active && row.entry !== null,
    );
    document[listId] = list.file(
      new Map(rows.map(({ id, entry }) => [id, entry])),
      new Map(rows.flatMap(({ id, last4 }) => (last4 ? [[id, last4]] : []))),
    );
  }
  document.settings = Object.fromEntries(
    [...definitions.values.values()]
      .filter(may)
      .flatMap((definition) => {
        const value = inFile(definition, valueNow(definition, now));
        // One this version cannot read is not written as if it could be.
        return definition.schema.safeParse(value).success &&
          !same(value, definition.default)
          ? [[definition.id, value] as const]
          : [];
      })
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return document;
}

/** Every entry in use that waits for a person. */
export function settingsTodoOf(
  now: SettingsNow,
  judged: JudgedAddresses,
  definitions: TransferDefinitions,
  allows: (action: string) => boolean,
): SettingsTodoItem[] {
  return anyTransferLists.flatMap(([listId, list]) => {
    const change = definitions.lists.get(listId)?.change;
    if (change === undefined || !allows(change) || !now.holds(change)) {
      return [];
    }
    return (now.lists.get(listId) ?? []).flatMap(
      ({ id, entry, active, need }) =>
        active && entry !== null && need !== null
          ? [
              {
                kind: list.kind,
                id,
                address: list.address(id, entry),
                ...apiAddressOf([listId, list], id, entry, judged),
                need,
              },
            ]
          : [],
    );
  });
}

/** API addresses to ask the network of, by the key their answer goes under. */
export function apiAddressesToJudge(
  entries: Iterable<readonly [TransferListId, string, unknown]>,
): [string, string][] {
  const lists = new Map(anyTransferLists);
  return [...entries].flatMap(([listId, id, entry]) => {
    const endpoint = lists.get(listId)?.apiAddress?.(entry) ?? null;
    return endpoint === null
      ? []
      : [[apiAddressKey(listId, id), endpoint] as [string, string]];
  });
}

/** Entries the outside must be asked about before they can be added. */
export function addressesToJudge(file: SettingsFile, now: SettingsNow) {
  const isNew = (listId: TransferListId) => {
    const held = new Set((now.lists.get(listId) ?? []).map(({ id }) => id));
    return <E>([id]: [string, E]) => !held.has(id);
  };
  return {
    repositories: [
      ...((file.lists.get("repositories") ?? new Map()) as ReturnType<
        typeof TRANSFER_LISTS.repositories.parse
      >),
    ].filter(isNew("repositories")),
    egress: [
      ...((file.lists.get("egress") ?? new Map()) as Map<string, EgressEntry>),
    ]
      .filter(isNew("egress"))
      .filter(([, entry]) => entry.kind === "allow"),
  };
}

const maskingRulesOf = (entries: Iterable<readonly [string, unknown]>) =>
  [...entries].map(([name, entry]) => ({
    name,
    ...(entry as MaskingRuleFile),
  }));

/** The file's new masking rules, and those here that they are used beside. */
export function maskingRulesToJudge(file: SettingsFile, now: SettingsNow) {
  const held = now.lists.get("masking_rules") ?? [];
  const names = new Set(held.map(({ id }) => id));
  return {
    here: maskingRulesOf(held.map(({ id, entry }) => [id, entry])),
    added: maskingRulesOf(file.lists.get("masking_rules") ?? []).filter(
      ({ name }) => !names.has(name),
    ),
  };
}

/** Whether the file's new masking rules now stand beside others than those they were judged beside. */
export function maskingRulesMoved(
  file: SettingsFile,
  judgedBeside: SettingsNow,
  now: SettingsNow,
): boolean {
  const { here, added } = maskingRulesToJudge(file, now);
  return (
    added.length > 0 &&
    !same(maskingRulesToJudge(file, judgedBeside).here, here)
  );
}
