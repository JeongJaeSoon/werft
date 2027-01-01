// How a failed assertion prints a DOM node: its tag, what names it and a little
// of its text. bun otherwise walks the node's document, window and React tree,
// which for one button of a small screen is over 100 million characters.
import { expect } from "bun:test";

const numbers = new WeakMap<object, number>();
let last = 0;

/** The number tells two nodes that read the same apart. */
function brief(node: Node): string {
  const number = numbers.get(node) ?? ++last;
  numbers.set(node, number);
  const names = ["id", "role", "aria-label", "name", "data-slot"]
    .flatMap((name) => {
      const value = (node as Partial<Element>).getAttribute?.(name);
      return value == null ? [] : [` ${name}="${value.slice(0, 40)}"`];
    })
    .join("");
  const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
  return `<${node.nodeName.toLowerCase()}${names}> "${text.slice(0, 60)}" (node ${number})`;
}

type Matcher = (this: unknown, ...args: unknown[]) => unknown;

const isList = (value: unknown, { NodeList, HTMLCollection }: Classes) =>
  value instanceof NodeList || value instanceof HTMLCollection;

const isPlain = (value: unknown): value is object =>
  Array.isArray(value) ||
  (typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype);

/** Whether a node is `value`, or in its arrays and plain objects. */
function holdsNode(
  value: unknown,
  classes: Classes,
  seen = new Set<unknown>(),
): boolean {
  if (value instanceof classes.Node || isList(value, classes)) return true;
  if (!isPlain(value) || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((item) => holdsNode(item, classes, seen));
}

/** `value` with each of those nodes as text. */
function asText(
  value: unknown,
  classes: Classes,
  seen = new Set<unknown>(),
): unknown {
  if (value instanceof classes.Node) return brief(value);
  if (isList(value, classes)) {
    return Array.from(value as ArrayLike<Node>, brief);
  }
  if (!isPlain(value) || seen.has(value)) return value;
  seen.add(value);
  const item = (each: unknown) => asText(each, classes, seen);
  const text = Array.isArray(value)
    ? value.map(item)
    : Object.fromEntries(
        Object.entries(value).map(([key, each]) => [key, item(each)]),
      );
  seen.delete(value);
  return text;
}

interface Classes {
  readonly Node: typeof Node;
  readonly NodeList: typeof NodeList;
  readonly HTMLCollection: typeof HTMLCollection;
}

/**
 * Call once while a window is up: `classes` are happy-dom's own, which every
 * later window's nodes extend.
 */
export function printNodesBriefly(classes: Classes): void {
  for (const type of [classes.Node, classes.NodeList, classes.HTMLCollection]) {
    Object.defineProperty(
      type.prototype,
      Symbol.for("nodejs.util.inspect.custom"),
      {
        configurable: true,
        value(this: Node | NodeList) {
          return this instanceof classes.Node
            ? brief(this)
            : `[${Array.from(this as NodeList, brief).join(", ")}]`;
        },
      },
    );
  }

  // The matchers that print a diff ignore the hook above, so they are given
  // the text in the node's place. A test with no node in it reaches the
  // matcher exactly as before.
  const matchers = Object.getPrototypeOf(expect(0)) as Record<string, Matcher>;
  for (const name of [
    "toContain",
    "toContainEqual",
    "toEqual",
    "toMatchObject",
    "toStrictEqual",
  ]) {
    const matcher = matchers[name] as Matcher;
    const guard = `briefNodes_${name}`;
    expect.extend({
      // A custom matcher, for bun tells nothing else what was passed to
      // `expect` and whether `.not` stands before the matcher.
      [guard](received: unknown, chain: unknown, args: unknown[]) {
        let target = chain;
        let expected = args;
        if ([received, ...args].some((value) => holdsNode(value, classes))) {
          const text = expect(asText(received, classes));
          target = this.isNot ? text.not : text;
          expected = args.map((value) => asText(value, classes));
        }
        const done = Reflect.apply(matcher, target, expected);
        const result = { pass: !this.isNot, message: () => "" };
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
