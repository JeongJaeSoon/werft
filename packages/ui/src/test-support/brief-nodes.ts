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
/** Whether the matcher would match, or nothing where only it can tell. */
type Judge = (
  received: unknown,
  args: unknown[],
  equals: Equals,
) => boolean | undefined;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/** The calls of a mock function. */
const callsOf = (value: unknown): unknown[][] | undefined =>
  (value as { mock?: { calls?: unknown[][] } } | null)?.mock?.calls;

// `equals` of a custom matcher and `Bun.deepEquals` each miss some asymmetric
// matcher the other one knows. Neither passes what `toEqual` refuses.
const same = (a: unknown, b: unknown, equals: Equals) =>
  Bun.deepEquals(a, b) || equals(a, b);

const sameCall = (call: unknown[], args: unknown[], equals: Equals) =>
  call.length === args.length &&
  call.every((each, index) => same(each, args[index], equals));

const isPlain = (value: unknown): value is object =>
  Array.isArray(value) ||
  (isObject(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)));

/**
 * `toMatchObject`, strict where unsure. `Bun.deepMatch` passes an
 * `arrayContaining` or `objectContaining` that does not match.
 */
function subset(received: unknown, expected: unknown, equals: Equals): boolean {
  if (!isPlain(expected)) return same(received, expected, equals);
  if (!isObject(received)) return false;
  if (
    Array.isArray(expected) &&
    !(Array.isArray(received) && received.length === expected.length)
  )
    return false;
  // `Array.from`, for a hole in `expected` to stand as `undefined`.
  const keys = Array.isArray(expected)
    ? [...Array.from(expected.keys(), String), ...Object.keys(expected)]
    : Reflect.ownKeys(expected).filter((key) =>
        Object.prototype.propertyIsEnumerable.call(expected, key),
      );
  return keys.every(
    (key) =>
      key in received &&
      subset(Reflect.get(received, key), Reflect.get(expected, key), equals),
  );
}

const calledWith: Judge = (received, args, equals) =>
  callsOf(received)?.some((call) => sameCall(call, args, equals));

const lastCalledWith: Judge = (received, args, equals) => {
  const calls = callsOf(received);
  const call = calls?.at(-1);
  return calls && call !== undefined && sameCall(call, args, equals);
};

const nthCalledWith: Judge = (received, [nth, ...args], equals) => {
  const calls = callsOf(received);
  if (!calls || !Number.isInteger(nth) || (nth as number) < 1) return;
  const call = calls[(nth as number) - 1];
  return call !== undefined && sameCall(call, args, equals);
};

/** The matchers that walk what they print, whatever the hook below says. */
const judges: Record<string, Judge> = {
  toEqual: (received, [expected], equals) => same(received, expected, equals),
  // `equals` is loose about what `toStrictEqual` minds, such as a class, so it
  // speaks only where the two differ by more than that.
  toStrictEqual: (received, [expected], equals) =>
    Bun.deepEquals(received, expected, true) ||
    (!Bun.deepEquals(received, expected) && equals(received, expected)),
  toMatchObject: (received, [expected], equals) =>
    isObject(received) && isObject(expected)
      ? subset(received, expected, equals)
      : undefined,
  toHaveBeenCalledWith: calledWith,
  toBeCalledWith: calledWith,
  toHaveBeenLastCalledWith: lastCalledWith,
  lastCalledWith,
  toHaveBeenNthCalledWith: nthCalledWith,
  nthCalledWith,
};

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
  for (const prototype of [
    // happy-dom's EventTarget, over its nodes and its window; the global of
    // that name stays the runtime's.
    Object.getPrototypeOf(classes.Node.prototype),
    classes.Event.prototype,
    NodeList.prototype,
    HTMLCollection.prototype,
  ]) {
    Object.defineProperty(prototype, Symbol.for("nodejs.util.inspect.custom"), {
      configurable: true,
      value(this: object) {
        return this instanceof NodeList || this instanceof HTMLCollection
          ? `[${Array.from(this as NodeList, brief).join(", ")}]`
          : brief(this);
      },
    });
  }

  const matchers = Object.getPrototypeOf(expect(0)) as Record<string, Matcher>;
  for (const [name, judge] of Object.entries(judges)) {
    const matcher = matchers[name];
    if (!matcher) continue;
    const guard = `briefNodes_${name}`;
    expect.extend({
      // A custom matcher, for bun tells nothing else what was passed to
      // `expect` and whether `.not` stands before the matcher. Judging a
      // passing assertion here leaves it counted once.
      [guard](received: unknown, chain: unknown, args: unknown[]) {
        const wanted = !this.isNot;
        const pass = judge(received, args, (a, b) => this.equals(a, b));
        if (pass === wanted) return { pass, message: () => "" };

        const before = printed;
        const got = show(callsOf(received) ?? received);
        const expected = args.map(show).join(", ");
        if (printed !== before) {
          const not = this.isNot ? ".not" : "";
          const message = `expect(received)${not}.${name}(expected)\n\nExpected:${not ? " not" : ""} ${expected.slice(0, 2_000)}\nReceived: ${got.slice(0, 2_000)}`;
          return { pass: !wanted, message: () => message };
        }
        // No node in it: the matcher's own message, or its say where `judge`
        // could not tell.
        const done = Reflect.apply(matcher, chain, args);
        const result = { pass: wanted, message: () => "" };
        return done instanceof Promise ? done.then(() => result) : result;
      },
    });
    matchers[name] = function (...args) {
      // `extend` puts the matcher on what `expect` returns, not on `matchers`,
      // and it has no `call` of its own.
      const guarded = (this as Record<string, Matcher>)[guard] as Matcher;
      return Reflect.apply(guarded, this, [this, args]);
    };
  }
}
