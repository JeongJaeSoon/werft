// How a setting's value is typed, shown and read back, by the kind, unit and
// range its definition (`VALUES`) gives it.
import type { InstallationConfigKey } from "@werft-ai/contracts";
import {
  isHostPort,
  type NumberValue,
  type SettingValue,
  takesNumber,
  UNITS,
  type Unit,
  VALUES,
} from "@werft-ai/react";
import type { MessageKey } from "../i18n/i18n.tsx";

/** The installation's settings a screen has a row for. */
export type LimitId = {
  [K in InstallationConfigKey]: `setting.${K}.refused` extends MessageKey
    ? K
    : never;
}[InstallationConfigKey];

/** What is typed or chosen in a row's dialog. */
export interface Draft {
  readonly text: string;
  readonly unit?: Unit;
  /** What is chosen beside the number, where the two are one setting. */
  readonly mode?: string;
}

export const unitsOf = (rule: NumberValue) =>
  Object.entries(UNITS[rule.of]) as [Unit, number][];

/** The largest unit the value is a whole number of, so nothing is rounded. */
export function inUnits(
  rule: NumberValue,
  value: number,
): { readonly count: number; readonly unit: Unit } {
  const [unit, size] = unitsOf(rule)
    .filter(
      ([, each], index) => index === 0 || (value !== 0 && value % each === 0),
    )
    .at(-1) as [Unit, number];
  return { count: value / size, unit };
}

const ARCHIVING = VALUES.session_archiving.fields;
/** The days a window starts with when none are saved. */
const ARCHIVING_DAYS = 180;

/** A saved value as its dialog starts with it. */
export function draftOf(rule: SettingValue, value: unknown): Draft {
  switch (rule.kind) {
    case "number": {
      const { count, unit } = inUnits(rule, value as number);
      return { text: `${count}`, unit };
    }
    case "lines":
      return { text: (value as string[]).join("\n") };
    case "group": {
      const { mode, after_days: days = ARCHIVING_DAYS } = value as {
        readonly mode: string;
        readonly after_days?: number;
      };
      return { text: `${days}`, unit: "day", mode };
    }
    default:
      return { text: `${value}` };
  }
}

/** The number typed, in stored units; null when the setting refuses it. */
export function numberOf(
  rule: NumberValue,
  { text, unit }: Draft,
): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const size = unitsOf(rule).find(([name]) => name === unit)?.[1] ?? 1;
  const exact = Number(trimmed) * size;
  // 1.1 hours is 3960.0000000000005 seconds in floating point.
  const value =
    !rule.fraction && Math.abs(exact - Math.round(exact)) < 1e-6
      ? Math.round(exact)
      : exact;
  return takesNumber(rule, value) ? value : null;
}

/** The hosts, one `host:port` a line (or comma), blanks dropped; else null. */
function hostsOf(text: string, max: number): string[] | null {
  const hosts = text.split(/[\s,]+/).filter((entry) => entry !== "");
  return hosts.length <= max && hosts.every(isHostPort) ? hosts : null;
}

/** What a draft saves; null when the server would refuse it. */
export function savedValue(rule: SettingValue, draft: Draft): unknown {
  switch (rule.kind) {
    case "number":
      return numberOf(rule, draft);
    case "switch":
      return draft.text === "true";
    case "choice":
      return rule.values.find((value) => value === draft.text) ?? null;
    case "lines":
      return hostsOf(draft.text, rule.max);
    case "group": {
      const { mode } = draft;
      if (mode === "off") return { mode };
      const days = numberOf(ARCHIVING.after_days, draft);
      return days === null ? null : { mode, after_days: days };
    }
    default:
      return draft.text;
  }
}
