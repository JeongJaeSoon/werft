import { expect } from "bun:test";
import { fc } from "@werft-ai/testkit/property";

/** An option as a command holds it; one without a value is a boolean flag. */
export type CliOption = readonly [name: string, value?: string];

/** The parts of a command line: its positionals in order and its options. */
export type CliParts = {
  positionals: readonly string[];
  options: readonly CliOption[];
};

/**
 * A command line and what it must read as: the command, or a refusal whose
 * message starts with `refused` and carries the usage.
 */
export type CliCase<C> =
  | { kind: "valid"; argv: readonly string[]; command: C }
  | CliRefusal;

export type CliRefusal = {
  kind: string;
  argv: readonly string[];
  refused: string;
};

/**
 * Every argv an operator could type for these parts: the positionals in their
 * order, each option anywhere among them, as `--name value` or `--name=value`.
 */
export function argvOf(parts: CliParts): fc.Arbitrary<string[]> {
  const { positionals, options } = parts;
  const n = options.length;
  return fc
    .tuple(
      fc.shuffledSubarray([...options], { minLength: n, maxLength: n }),
      fc.array(fc.nat({ max: positionals.length }), {
        minLength: n,
        maxLength: n,
      }),
      fc.array(fc.boolean(), { minLength: n, maxLength: n }),
    )
    .map(([order, slots, joined]) => {
      // Slot i holds the options typed before positional i; the last, after all.
      const slot: string[][] = Array.from(
        { length: positionals.length + 1 },
        () => [],
      );
      order.forEach(([name, value], i) => {
        const tokens =
          value === undefined
            ? [`--${name}`]
            : joined[i]
              ? [`--${name}=${value}`]
              : [`--${name}`, value];
        slot[slots[i] ?? 0]?.push(...tokens);
      });
      const argv: string[] = [];
      positionals.forEach((positional, i) => {
        argv.push(...(slot[i] ?? []), positional);
      });
      argv.push(...(slot[positionals.length] ?? []));
      return argv;
    });
}

export const withOption = (parts: CliParts, option: CliOption): CliParts => ({
  ...parts,
  options: [...parts.options, option],
});

export const withoutOption = (parts: CliParts, name: string): CliParts => ({
  ...parts,
  options: parts.options.filter(([own]) => own !== name),
});

export const withValue = (
  parts: CliParts,
  name: string,
  value: string,
): CliParts => ({
  ...parts,
  options: parts.options.map((option) =>
    option[0] === name ? [name, value] : option,
  ),
});

export const withPositionals = (
  parts: CliParts,
  positionals: readonly string[],
): CliParts => ({ ...parts, positionals });

/** The argv of these parts reads as `command`. */
export function readAs<C>(
  parts: CliParts,
  command: C,
): fc.Arbitrary<CliCase<C>> {
  return argvOf(parts).map((argv) => ({ kind: "valid", argv, command }));
}

/**
 * The argv of these parts, with `end` typed last (an option left without its
 * value), is refused with a message that starts with `refused`.
 */
export function refusedAs(
  kind: string,
  parts: CliParts,
  refused: string,
  end: readonly string[] = [],
): fc.Arbitrary<CliRefusal> {
  return argvOf(parts).map((argv) => ({
    kind,
    argv: [...argv, ...end],
    refused,
  }));
}

/** A UUID as an operator may paste it: each letter in either case. */
export const uuidAnyCase = fc
  .tuple(fc.uuid(), fc.array(fc.boolean(), { minLength: 36, maxLength: 36 }))
  .map(([id, upper]) => ({
    id,
    typed: [...id].map((c, i) => (upper[i] ? c.toUpperCase() : c)).join(""),
  }));

/** Text that is no UUID, blank aside: a word, or a UUID one change off. */
export const notUuid = fc.oneof(
  fc.constantFrom("owner-a", "not-a-uuid"),
  fc.uuid().map((id) => id.slice(0, 35)),
  fc.uuid().map((id) => `${id.slice(0, 35)}g`),
  fc.uuid().map((id) => id.replaceAll("-", "")),
  fc.uuid().map((id) => ` ${id} `),
);

/**
 * The case's argv reads as its command, or is refused by a plain `errorName`
 * (never a TypeError out of the argument parser) whose message starts with the
 * case's refusal and carries the usage line.
 */
export function expectCase<C>(
  parse: (argv: string[]) => C,
  refusal: { errorName: string; usage: string },
  testCase: CliCase<C>,
): void {
  const argv = [...testCase.argv];
  if ("command" in testCase) {
    expect(parse(argv)).toEqual(testCase.command);
    return;
  }
  let thrown: unknown;
  try {
    parse(argv);
  } catch (error) {
    thrown = error;
  }
  const error = thrown instanceof Error ? thrown : undefined;
  const message = error?.message ?? "";
  expect({
    kind: testCase.kind,
    argv,
    error: error?.constructor.name,
    starts: message.startsWith(testCase.refused),
    usage:
      message.startsWith(refusal.usage) ||
      message.includes(`\n${refusal.usage}`),
    message,
  }).toEqual({
    kind: testCase.kind,
    argv,
    error: refusal.errorName,
    starts: true,
    usage: true,
    message,
  });
}
