// How a failed assertion prints a DOM node: its tag, what names it and a little
// of its text. bun otherwise walks the node's document, window and React tree,
// which for one button of a small screen is over 100 million characters.
import { expect } from "bun:test";

const numbers = new WeakMap<object, number>();
let last = 0;
/** How many nodes and events were printed so far. */
let printed = 0;

/** The number tells two nodes that read the same apart. */
function brief(target: object): string {
  printed++;
  const number = numbers.get(target) ?? ++last;
  numbers.set(target, number);
  const node = target as Partial<Element> & { type?: unknown };
  const names = ["id", "role", "aria-label", "name", "data-slot"]
    .flatMap((name) => {
      const value = node.getAttribute?.(name);
      return value == null ? [] : [` ${name}="${value.slice(0, 40)}"`];
    })
    .join("");
  const kind = node.nodeName?.toLowerCase() ?? target.constructor.name;
  const event = typeof node.type === "string" ? ` ${node.type}` : "";
  const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
  return `<${kind}${event}${names}> "${text.slice(0, 60)}" (node ${number})`;
}

type Matcher = (this: unknown, ...args: unknown[]) => unknown;
type Equals = (a: unknown, b: unknown) => boolean;
/** Whether the matcher would match, or nothing where that is not certain. */
type Verdict = boolean | undefined;
type Judge = (received: unknown, args: unknown[], equals: Equals) => Verdict;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const isPlain = (value: unknown): value is Record<PropertyKey, unknown> =>
  isObject(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** `expect.any` and its kind. */
const isAsymmetric = (value: unknown) =>
  isObject(value) &&
  Object.prototype.toString.call(value).startsWith("[object Expect");

/** The prototypes of happy-dom that print briefly, once they are installed. */
let domPrototypes: object[] = [];

const isNode = (value: unknown) =>
  isObject(value) &&
  domPrototypes.some((prototype) =>
    Object.prototype.isPrototypeOf.call(prototype, value),
  );

/**
 * Whether `test` holds for `value` or anything its data reaches, short of the
 * inside of a node. `unread` is the answer for a getter, which is not called.
 */
function reaches(
  value: unknown,
  test: (value: unknown) => boolean,
  unread: boolean,
  seen = new Set<unknown>(),
): boolean {
  if (test(value)) return true;
  if (!isObject(value) || isNode(value) || seen.has(value)) return false;
  seen.add(value);
  const within = (each: unknown) => reaches(each, test, unread, seen);
  if (value instanceof Map && [...value].some((entry) => within(entry)))
    return true;
  if (value instanceof Set && [...value].some(within)) return true;
  return Reflect.ownKeys(value).some((key) => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.get ? unread : within(property?.value);
  });
}

/** In what is expected a getter may give one, so it counts. */
const holdsAsymmetric = (value: unknown, unread = true) =>
  reaches(value, isAsymmetric, unread);

const every = (verdicts: Verdict[]): Verdict =>
  verdicts.includes(false)
    ? false
    : verdicts.includes(undefined)
      ? undefined
      : true;

const keysOf = (value: object) =>
  Reflect.ownKeys(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );

/**
 * `toEqual`, or `toMatchObject` where `partial`. Bun's own comparison decides
 * wherever no asymmetric matcher is expected: `Bun.deepEquals` takes one for an
 * object without properties, and `Bun.deepMatch` passes ones that do not match.
 */
function compare(
  received: unknown,
  expected: unknown,
  equals: Equals,
  partial: boolean,
): Verdict {
  // `equals` says what bun's matchers say of one asymmetric matcher.
  if (isAsymmetric(expected)) return equals(received, expected);
  if (Object.is(received, expected)) return true;
  if (holdsAsymmetric(received, false)) return;
  if (!holdsAsymmetric(expected))
    return partial && isObject(received) && isObject(expected)
      ? Bun.deepMatch(expected, received)
      : Bun.deepEquals(received, expected);
  if (Array.isArray(expected)) {
    if (!Array.isArray(received) || received.length !== expected.length) return;
    return every(
      Array.from(expected, (each, at) =>
        at in received && at in expected
          ? compare(received[at], each, equals, partial)
          : undefined,
      ),
    );
  }
  if (!isPlain(received) || !isPlain(expected)) return;
  const keys = new Set([
    ...keysOf(expected),
    ...(partial ? [] : keysOf(received)),
  ]);
  return every(
    [...keys].map((key) => {
      if (!Object.hasOwn(expected, key)) return received[key] === undefined;
      if (!Object.hasOwn(received, key)) return undefined;
      return compare(received[key], expected[key], equals, partial);
    }),
  );
}

/**
 * Whether `toMatchObject` surely refuses. Bun's matcher lets much that is not
 * plain data match anyway, such as a function against a set, so only a
 * primitive or a node that differs counts.
 */
function surelyDiffers(received: unknown, expected: unknown): boolean {
  if (isNode(expected))
    return isNode(received) && !Bun.deepMatch(expected as object, received);
  if (typeof expected !== "object" && typeof expected !== "function")
    return !Bun.deepEquals(received, expected);
  if (!(isPlain(expected) || Array.isArray(expected))) return false;
  if (!(isPlain(received) || Array.isArray(received))) return false;
  return keysOf(expected).some((key) => {
    const wanted = Object.getOwnPropertyDescriptor(expected, key);
    // A getter is not called, so it says nothing.
    return (
      !wanted?.get && surelyDiffers(Reflect.get(received, key), wanted?.value)
    );
  });
}

/** The calls of a mock function. */
const callsOf = (value: unknown): unknown[][] | undefined =>
  (value as { mock?: { calls?: unknown[][] } } | null)?.mock?.calls;

const sameCall = (call: unknown[], args: unknown[], equals: Equals): Verdict =>
  call.length === args.length &&
  every(call.map((each, at) => compare(each, args[at], equals, false)));

const calledWith: Judge = (received, args, equals) => {
  const verdicts = callsOf(received)?.map((call) =>
    sameCall(call, args, equals),
  );
  if (!verdicts) return;
  if (verdicts.includes(true)) return true;
  return verdicts.includes(undefined) ? undefined : false;
};

const lastCalledWith: Judge = (received, args, equals) => {
  const calls = callsOf(received);
  if (!calls) return;
  const call = calls.at(-1);
  return call === undefined ? false : sameCall(call, args, equals);
};

const nthCalledWith: Judge = (received, [nth, ...args], equals) => {
  const calls = callsOf(received);
  if (!calls || !Number.isInteger(nth) || (nth as number) < 1) return;
  const call = calls[(nth as number) - 1];
  return call === undefined ? false : sameCall(call, args, equals);
};

/** The matchers that walk what they print, whatever the hook below says. */
const judges: Record<string, Judge> = {
  toEqual: (received, [expected], equals) =>
    compare(received, expected, equals, false),
  toStrictEqual: (received, [expected], equals) => {
    if (isAsymmetric(expected)) return equals(received, expected);
    if (holdsAsymmetric(received, false) || holdsAsymmetric(expected)) return;
    return Bun.deepEquals(received, expected, true);
  },
  toMatchObject: (received, [expected], equals) => {
    if (!isObject(received) || !isObject(expected) || isAsymmetric(expected))
      return;
    if (compare(received, expected, equals, true)) return true;
    return surelyDiffers(received, expected) ? false : undefined;
  },
  toHaveBeenCalledWith: calledWith,
  toBeCalledWith: calledWith,
  toHaveBeenLastCalledWith: lastCalledWith,
  lastCalledWith,
  toHaveBeenNthCalledWith: nthCalledWith,
  nthCalledWith,
};

/** Set by `expect.assertions` until its test ends. */
let counting = false;

/** Call after each test. */
export function forgetCounting(): void {
  counting = false;
}

const show = (value: unknown) => Bun.inspect(value, { depth: 8 });

interface Classes {
  readonly Node: typeof Node;
  readonly Event: typeof Event;
  readonly NodeList: typeof NodeList;
  readonly HTMLCollection: typeof HTMLCollection;
}

let installed = false;

/**
 * Takes happy-dom's own classes, while a window is up: every later window's
 * nodes extend them. Only the first call does anything.
 */
export function printNodesBriefly(classes: Classes): void {
  if (installed) return;
  installed = true;
  const { NodeList, HTMLCollection } = classes;
  // The first is happy-dom's EventTarget, over its nodes and its window; the
  // global of that name stays the runtime's.
  domPrototypes = [
    Object.getPrototypeOf(classes.Node.prototype),
    classes.Event.prototype,
    NodeList.prototype,
    HTMLCollection.prototype,
  ] as object[];
  for (const prototype of domPrototypes) {
    Object.defineProperty(prototype, Symbol.for("nodejs.util.inspect.custom"), {
      configurable: true,
      value(this: object) {
        return this instanceof NodeList || this instanceof HTMLCollection
          ? `[${Array.from(this as NodeList, brief).join(", ")}]`
          : brief(this);
      },
    });
  }

  const isDom = (value: unknown) => {
    if (isNode(value)) return true;
    // What an asymmetric matcher holds shows only when it is printed.
    if (!isAsymmetric(value)) return false;
    const before = printed;
    show(value);
    return printed !== before;
  };
  const holdsDom = (value: unknown) => reaches(value, isDom, false);

  // The guard below counts once and the matcher it calls once more, so a test
  // that counts its assertions gets the matchers as bun has them.
  const assertions = expect.assertions;
  expect.assertions = (count) => {
    counting = true;
    assertions.call(expect, count);
  };

  const matchers = Object.getPrototypeOf(expect(0)) as Record<string, Matcher>;
  for (const [name, judge] of Object.entries(judges)) {
    const matcher = matchers[name];
    if (!matcher) continue;
    const guard = `briefNodes_${name}`;
    expect.extend({
      // A custom matcher, for bun tells nothing else what was passed to
      // `expect` and whether `.not` stands before the matcher.
      [guard](received: unknown, chain: unknown, args: unknown[]) {
        const wanted = !this.isNot;
        // No node in it: bun's matcher decides, and says why.
        if (!holdsDom(callsOf(received) ?? received) && !holdsDom(args)) {
          const done = Reflect.apply(matcher, chain, args);
          const result = { pass: wanted, message: () => "" };
          return done instanceof Promise ? done.then(() => result) : result;
        }
        const pass = judge(received, args, (a, b) => this.equals(a, b));
        if (pass === wanted) return { pass, message: () => "" };

        const not = this.isNot ? ".not" : "";
        const why =
          pass === undefined
            ? "Failed without a verdict: this cannot tell whether these match. Assert on parts of them.\n"
            : "";
        const got = show(callsOf(received) ?? received);
        const expected = args.map(show).join(", ");
        const message = `expect(received)${not}.${name}(expected)\n\n${why}Expected:${not ? " not" : ""} ${expected.slice(0, 2_000)}\nReceived: ${got.slice(0, 2_000)}`;
        return { pass: !wanted, message: () => message };
      },
    });
    matchers[name] = function (...args) {
      // No window, so no node: bun's matcher, untouched.
      if (counting || typeof document === "undefined")
        return Reflect.apply(matcher, this, args);
      // `extend` puts the matcher on what `expect` returns, not on `matchers`,
      // and it has no `call` of its own.
      const guarded = (this as Record<string, Matcher>)[guard] as Matcher;
      return Reflect.apply(guarded, this, [this, args]);
    };
  }
}
