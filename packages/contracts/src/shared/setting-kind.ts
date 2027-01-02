// The kinds of a setting's value, and how a number of one is counted. Like all
// of setting-value.ts it imports nothing.

const DAY = 86_400;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** What a number is typed and shown in, smallest first, in stored units. */
export const UNITS = {
  seconds: { sec: 1, min: 60, hour: 3600, day: DAY },
  minutes: { min: 1 },
  hours: { hour: 1 },
  days: { day: 1 },
  bytes: { byte: 1, kb: 1024, mb: MB, gb: GB },
  percent: { percent: 1 },
  ratio: { ratio: 1 },
  times: { times: 1 },
  turns: { turn: 1 },
  posts: { post: 1 },
  items: { item: 1 },
  perMinute: { perMinute: 1 },
  usd: { usd: 1 },
  tokens: { token: 1 },
  seats: { seat: 1 },
} as const;
type UnitOf<T> = T extends unknown ? keyof T : never;
export type Unit = UnitOf<(typeof UNITS)[keyof typeof UNITS]>;

type NumberExtras = {
  /** True when `min` itself is refused. */
  readonly aboveMin?: boolean;
  /** 0 is taken beside the range and has words of its own. */
  readonly zero?: boolean;
  /** Left empty it is null, which has words of its own. */
  readonly empty?: boolean;
  /** Takes a fraction of its smallest unit. */
  readonly fraction?: boolean;
  /** The only numbers of the range it takes: chosen from a list, not typed. */
  readonly only?: readonly number[];
};
export type NumberValue = NumberExtras & {
  readonly kind: "number";
  readonly of: keyof typeof UNITS;
  readonly min: number;
  /** `Infinity` where nothing but the number's own size ends it. */
  readonly max: number;
};
export type SwitchValue = { readonly kind: "switch" };
export type ChoiceValue<V extends string = string> = {
  readonly kind: "choice";
  readonly values: readonly [V, ...V[]];
  /** Two or three that are always compared stand side by side. */
  readonly side?: boolean;
};

export type SettingValue =
  | NumberValue
  | SwitchValue
  | ChoiceValue
  /** An IANA time zone name. */
  | { readonly kind: "zone" }
  /** One line of text; an id of digits alone is one too. */
  | { readonly kind: "text"; readonly max: number }
  /** One https address. */
  | { readonly kind: "address" }
  /** Many, one a line. */
  | { readonly kind: "lines"; readonly max: number }
  /** Never shown again once it is saved. */
  | { readonly kind: "secret" }
  /** What is being done now rather than a value: a button and its question. */
  | { readonly kind: "state" }
  /** Several values saved as one; a field without one of its own is a switch. */
  | {
      readonly kind: "group";
      readonly fields?: Readonly<Record<string, SettingValue>>;
    }
  /** Drawn by its own screen: none of the kinds above can. */
  | { readonly kind: "screen" };
export type SettingValueKind = SettingValue["kind"];

/** Whether a number is one the setting takes; its `zero` and range at once. */
export function takesNumber(rule: NumberValue, value: number): boolean {
  if (!(rule.fraction ? Number.isFinite : Number.isSafeInteger)(value))
    return false;
  if (rule.only) return rule.only.includes(value);
  if (rule.zero && value === 0) return true;
  return (
    (rule.aboveMin ? value > rule.min : value >= rule.min) && value <= rule.max
  );
}
