/**
 * Counts the colours and lengths that screens and domain parts write
 * themselves and holds each file to tests/raw-ui-values-allowlist.ts.
 *
 * What it does not see, so a green run does not claim more:
 * - A number kept in a constant and used in a style (`const W = 260;
 *   width: W`): only literals in the style are read.
 * - A style constant imported from another file: only objects written in
 *   this file are read.
 * - A style object a function returns (`st()`, `useMemo(() => ({ … }))`):
 *   its literals sit in the function body, not in the `style` value.
 * - A named object of this file spread into a style (`{ ...b, opacity: 1 }`):
 *   the spread's own keys are read, the named object's are not.
 * - An object declared with `let` and assigned again: only a `const`
 *   declaration is followed, as a `let`'s value at the style may be another.
 * - A colour inside a string that also holds a length or other words
 *   (`"1px solid #e5e5e5"`): only a string that is one colour counts. A
 *   length in that string does.
 * - Tailwind's default palette (`bg-red-500`) and a colour name inside
 *   brackets (`text-[red]`): neither has a hex or a colour function.
 * - A computed value (`n * 4`, `${n}px`): its number is not a literal.
 * - The numeric `size` prop of an icon (`<Icon size={14} />`): the design
 *   table has no such form and the kit has no icon-size token yet, so
 *   counting it would list every icon with nothing to move it onto.
 */
import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import * as ts from "typescript";
import { rawUiValuesAllowlist } from "./raw-ui-values-allowlist.ts";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

export type RawUiRule = "raw-color" | "raw-length" | "half-step";
/** Count of each rule's matches, per file relative to the repository root. */
export type RawUiCounts = Record<string, Partial<Record<RawUiRule, number>>>;

const rawUiRules: Record<RawUiRule, string> = {
  "raw-color":
    "raw color: use a colour token from @werft-ai/ui (a token utility or [var(--werft-…)]); if none fits, ask ui-kit for one",
  "raw-length":
    "raw length: use a spacing or layout token from @werft-ai/ui; if none fits, ask ui-kit for one",
  "half-step":
    "half step: gaps and side padding go in steps of 4px (gap-1, gap-2, px-3)",
};

/**
 * Screens and the domain parts they draw with. packages/ui is where values
 * are made; its styles.test.ts keeps colours in tokens.css instead.
 */
const scopes = ["apps/web/src", "packages/react/src"];
/** Where values are made: only its steps are counted. */
const kit = "packages/ui/src";

/**
 * A gap, a margin or side padding between two steps of 4px. Not `py-1.5`:
 * what is left over a line in a row of a set height is no gap. Not `mt-0.5`,
 * which puts a 16px icon in the middle of the 20px line beside it, nor a
 * negative one, which takes back what stands beside it.
 */
const halfStep =
  /(?:^|:)(?:gap(?:-[xy])?|space-[xy]|[mp][xlrse]|m[tb])-\d+\.\d+$/;
const isHalfStep = (word: string) =>
  halfStep.test(word) && !/(?:^|:)mt-0\.5$/.test(word);

/** Whether a file is scanned: tests, their fixtures and support, and the read-only demo's scaffolding are not. */
export function isRawUiScanned(path: string): boolean {
  const posixPath = path.split(sep).join("/");
  return !(
    /\.test\.tsx?$/.test(posixPath) ||
    posixPath.includes("/test-support/") ||
    posixPath.includes("/__fixtures__/") ||
    posixPath.startsWith("apps/web/src/demo/")
  );
}

const lengthLiteral = /(?:\d+\.?\d*|\.\d+)(?:px|rem|em)\b/;
// Not `#add-form`, an id in a selector such as `has-[#add-form]`.
const colorLiteral =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i;
/** A string that is one colour and nothing else: `fill="#e01e5a"`, a palette entry. */
const wholeColor =
  /^\s*(?:#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})|(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\([^)]*\))\s*$/i;

/**
 * Which rules a value breaks. A `var(--werft-…)` reference never holds a
 * unit or a `#`, so a value made of token references passes.
 */
function rawIn(value: string): RawUiRule[] {
  // Tailwind reads `_` in an arbitrary value as a space.
  const rest = value.replaceAll("_", " ");
  const found: RawUiRule[] = [];
  if (colorLiteral.test(rest)) found.push("raw-color");
  if (lengthLiteral.test(rest)) found.push("raw-length");
  return found;
}

/** Style properties React writes without adding px to a number (React DOM's list). */
const unitlessStyle = new Set([
  "animationIterationCount",
  "aspectRatio",
  "borderImageOutset",
  "borderImageSlice",
  "borderImageWidth",
  "boxFlex",
  "boxFlexGroup",
  "boxOrdinalGroup",
  "columnCount",
  "columns",
  "fillOpacity",
  "flex",
  "flexGrow",
  "flexNegative",
  "flexOrder",
  "flexPositive",
  "flexShrink",
  "floodOpacity",
  "fontWeight",
  "gridArea",
  "gridColumn",
  "gridColumnEnd",
  "gridColumnSpan",
  "gridColumnStart",
  "gridRow",
  "gridRowEnd",
  "gridRowSpan",
  "gridRowStart",
  "lineClamp",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "scale",
  "stopOpacity",
  "strokeDasharray",
  "strokeDashoffset",
  "strokeMiterlimit",
  "strokeOpacity",
  "strokeWidth",
  "tabSize",
  "widows",
  "zIndex",
  "zoom",
]);

const isUnitless = (name: string) =>
  name.startsWith("--") ||
  unitlessStyle.has(
    name.replace(/^(?:Webkit|Moz|ms|O)([A-Z])/, (_, first: string) =>
      first.toLowerCase(),
    ),
  );

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

/** What a wrapper only groups or types: `(x)`, `x as T`, `x satisfies T`, `x!`. */
function unwrapped(node: ts.Expression): ts.Expression | undefined {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? node.expression
    : undefined;
}

/**
 * The object literals a style expression can hold: through wrappers, both
 * arms of `a ? b : c`, `a && b`, `a ?? b`, and a name `const`-declared in the
 * same file (`declared`).
 */
function styleObjects(
  node: ts.Expression,
  declared: Map<string, ts.Expression[]>,
  seen = new Set<string>(),
): ts.ObjectLiteralExpression[] {
  if (ts.isObjectLiteralExpression(node)) return [node];
  const inner = unwrapped(node);
  if (inner) return styleObjects(inner, declared, seen);
  if (ts.isConditionalExpression(node))
    return [node.whenTrue, node.whenFalse].flatMap((arm) =>
      styleObjects(arm, declared, seen),
    );
  if (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(node.operatorToken.kind)
  )
    return [node.left, node.right].flatMap((side) =>
      styleObjects(side, declared, seen),
    );
  if (ts.isIdentifier(node) && !seen.has(node.text)) {
    seen.add(node.text);
    return (declared.get(node.text) ?? []).flatMap((init) =>
      styleObjects(init, declared, seen),
    );
  }
  return [];
}

/**
 * A style value's rules, through wrappers, a minus sign and both arms of
 * `a ? b : c`. Strings it reads go into `read` so they are not counted again.
 */
function styleValue(
  value: ts.Expression,
  name: string,
  read: Set<ts.Node>,
): RawUiRule[] {
  const inner = unwrapped(value);
  if (inner) return styleValue(inner, name, read);
  if (ts.isConditionalExpression(value))
    return [
      ...new Set([
        ...styleValue(value.whenTrue, name, read),
        ...styleValue(value.whenFalse, name, read),
      ]),
    ];
  if (
    ts.isPrefixUnaryExpression(value) &&
    value.operator === ts.SyntaxKind.MinusToken
  )
    return styleValue(value.operand, name, read);
  if (ts.isNumericLiteral(value))
    return Number(value.text) !== 0 && !isUnitless(name) ? ["raw-length"] : [];
  if (ts.isStringLiteralLike(value)) {
    read.add(value);
    return rawIn(value.text);
  }
  if (ts.isTemplateExpression(value)) {
    read.add(value.head);
    for (const span of value.templateSpans) read.add(span.literal);
    return rawIn(
      [
        value.head.text,
        ...value.templateSpans.map((span) => span.literal.text),
      ].join(" "),
    );
  }
  return [];
}

function styleProperty(
  property: ts.ObjectLiteralElementLike,
  read: Set<ts.Node>,
): RawUiRule[] {
  if (!ts.isPropertyAssignment(property)) return [];
  const name =
    ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
      ? property.name.text
      : "";
  return styleValue(property.initializer, name, read);
}

/** `href="#feed"` is an in-page link even when its name reads as hex. */
const isHref = (node: ts.Node) =>
  ts.isJsxAttribute(node.parent) &&
  ts.isIdentifier(node.parent.name) &&
  node.parent.name.text === "href";

/**
 * One file's raw values. A class word (a string or template piece split on
 * spaces) counts once per rule when a bracketed value in it holds a px, rem
 * or em number or a colour; that takes in breakpoints (`@[720px]:`) and a
 * screen setting a kit variable (`[--werft-row-padding-x:0px]`). A
 * style property counts once when its value is a literal length or colour,
 * and so does any other string that is one colour. A style is `style={…}`
 * or a `style:` property whose value is an object literal, directly or
 * through `as`, `satisfies`, parentheses, `a ? b : c`, `a && b`, `a ?? b`
 * or a `const` of the same file; each object counts once however many
 * places use it. Any other string or template piece with a length outside
 * brackets (`height="17rem"`) counts once.
 */
export function rawUiValues(
  file: string,
  text: string,
): Partial<Record<RawUiRule, number>> {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const counts: Partial<Record<RawUiRule, number>> = {};
  const add = (rules: RawUiRule[]) => {
    for (const rule of rules) counts[rule] = (counts[rule] ?? 0) + 1;
  };
  // Style values already counted once per property.
  const styleStrings = new Set<ts.Node>();
  // First the style objects, so a string in one is not counted as a plain
  // string when the object is declared above the place that uses it.
  const declared = new Map<string, ts.Expression[]>();
  const styles: ts.Expression[] = [];
  const collect = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    )
      declared.set(node.name.text, [
        ...(declared.get(node.name.text) ?? []),
        node.initializer,
      ]);
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "style" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression
    )
      styles.push(node.initializer.expression);
    // A props object a component spreads: `{ style: ok ? { … } : undefined }`.
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "style"
    )
      styles.push(node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const objects = new Set(
    styles.flatMap((style) => styleObjects(style, declared)),
  );
  for (const object of objects)
    for (const property of object.properties)
      add(styleProperty(property, styleStrings));
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      !isModuleSpecifier(node)
    ) {
      if (
        ts.isStringLiteralLike(node) &&
        !styleStrings.has(node) &&
        !isHref(node) &&
        wholeColor.test(node.text)
      )
        add(["raw-color"]);
      let plainLength = false;
      for (const word of node.text.split(/\s+/)) {
        const bracketed = [...word.matchAll(/\[([^\]]*)\]/g)]
          .map((match) => match[1])
          .join(" ");
        if (bracketed) add(rawIn(bracketed));
        if (isHalfStep(word)) add(["half-step"]);
        if (lengthLiteral.test(word.replace(/\[[^\]]*\]/g, " ")))
          plainLength = true;
      }
      if (plainLength && !styleStrings.has(node)) add(["raw-length"]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return counts;
}

/**
 * A stylesheet's raw values: each declaration and each at-rule prelude
 * (`@media (min-width: 48rem)`) counts once per rule. Selectors are not
 * values, so `#feed {` is not a colour.
 */
export function rawCssValues(text: string): Partial<Record<RawUiRule, number>> {
  const counts: Partial<Record<RawUiRule, number>> = {};
  const css = text.replace(/\/\*[\s\S]*?\*\//g, " ");
  for (const [, segment = "", end] of css.matchAll(/([^{};]*)([{};])/g)) {
    const trimmed = segment.trim();
    if (end === "{" && !trimmed.startsWith("@")) continue;
    for (const rule of rawIn(trimmed)) counts[rule] = (counts[rule] ?? 0) + 1;
  }
  return counts;
}

async function cssFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".css") &&
        !entry.parentPath.includes(join(directory, "node_modules")),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Every scanned file's raw values, keyed by its path from the repository. */
export async function rawUiValuesIn(
  repository: string,
  directories: readonly string[],
): Promise<{ counts: RawUiCounts; scanned: number }> {
  const counts: RawUiCounts = {};
  let scanned = 0;
  for (const directory of directories) {
    const absolute = join(repository, directory);
    for (const file of [
      ...(await typescriptFiles(absolute, () => true)),
      ...(await cssFiles(absolute)),
    ]) {
      const name = relative(repository, file).split(sep).join("/");
      if (!isRawUiScanned(name)) continue;
      scanned++;
      const text = await readFile(file, "utf8");
      const found = name.endsWith(".css")
        ? rawCssValues(text)
        : rawUiValues(name, text);
      if (Object.keys(found).length > 0) counts[name] = found;
    }
  }
  return { counts, scanned };
}

/**
 * The ratchet: a count may only fall. Above the list is a value written
 * anew; below it is a fix whose entry must come down in the same PR.
 */
export function rawUiRatchet(
  actual: RawUiCounts,
  allowed: RawUiCounts,
): string[] {
  const problems: string[] = [];
  const files = new Set([...Object.keys(actual), ...Object.keys(allowed)]);
  for (const file of [...files].sort()) {
    for (const rule of Object.keys(rawUiRules) as RawUiRule[]) {
      const found = actual[file]?.[rule] ?? 0;
      const listed = allowed[file]?.[rule] ?? 0;
      if (found > listed)
        problems.push(
          `${file} ${rule}: ${found} found, ${listed} allowed. ${rawUiRules[rule]}`,
        );
      else if (found < listed)
        problems.push(
          `${file} ${rule}: ${found} found, ${listed} allowed. Lower this entry in tests/raw-ui-values-allowlist.ts to ${found}${found === 0 ? " (remove it)" : ""}`,
        );
    }
  }
  return problems;
}

/** Two class words with no space between, which Tailwind makes no rule for. */
const gluedClasses = (text: string): string[] =>
  text.match(
    /(?<![\w-])(?:[mp][trblxyse]?|gap(?:-[xy])?|[wh]|size)-\d+(?:\.\d+)?(?:[a-z]+-|\[)[^\s"'`]*/g,
  ) ?? [];

test("two class words always have a space between", async () => {
  expect(gluedClasses('"border-b py-2pr-5 pl-0"')).toEqual(["py-2pr-5"]);
  expect(gluedClasses('"px-4 py-2.5[&::marker]:hidden"')).toHaveLength(1);
  expect(gluedClasses('"py-2 pr-5 py-2.5 [&::marker]:hidden w-1/2"')).toEqual(
    [],
  );
  const found: string[] = [];
  let read = 0;
  for (const scope of [...scopes, "packages/ui/src"])
    for await (const path of new Bun.Glob("**/*.{ts,tsx}").scan(
      join(root, scope),
    )) {
      read += 1;
      const text = await Bun.file(join(root, scope, path)).text();
      found.push(
        ...gluedClasses(text).map((one) => `${scope}/${path}: ${one}`),
      );
    }
  expect(read).toBeGreaterThan(300);
  expect(found).toEqual([]);
});

describe("raw UI values in screens and domain parts", () => {
  test("no colour or length is written beyond tests/raw-ui-values-allowlist.ts", async () => {
    const { counts, scanned } = await rawUiValuesIn(root, scopes);
    // A walk that read nothing would pass vacuously.
    expect(scanned).toBeGreaterThan(300);
    const made = await rawUiValuesIn(root, [kit]);
    expect(made.scanned).toBeGreaterThan(80);
    for (const [file, { "half-step": steps }] of Object.entries(made.counts))
      if (steps) counts[file] = { "half-step": steps };
    expect(rawUiRatchet(counts, rawUiValuesAllowlist)).toEqual([]);
  });

  const count = (text: string) => rawUiValues("screen.tsx", text);

  test("a bracketed length, breakpoint, calc or kit variable override counts", () => {
    expect(
      count(`const a = "w-[260px] max-w-[40rem] -mt-[1.5em] p-4";`),
    ).toEqual({ "raw-length": 3 });
    expect(count(`const a = "@[720px]:grid-cols-3 min-[40rem]:flex";`)).toEqual(
      { "raw-length": 2 },
    );
    expect(count(`const a = "h-[calc(100dvh-52px)]";`)).toEqual({
      "raw-length": 1,
    });
    expect(count(`const a = "[--werft-row-padding-x:0px]";`)).toEqual({
      "raw-length": 1,
    });
    expect(
      count(`const a = \`grid w-[\${n}px] gap-[12px] \${x} h-[2rem]\`;`),
    ).toEqual({ "raw-length": 2 });
  });

  test("a gap, margin or side padding of half a step counts, room over a line and an icon's 2px do not", () => {
    expect(
      count(
        `const a = "gap-1.5 md:gap-x-0.5 px-2.5 hover:mt-1.75 [&>li]:ml-3.25";`,
      ),
    ).toEqual({ "half-step": 5 });
    expect(
      count(
        `const a = "gap-1 px-3 py-1.5 pt-0.5 size-3.5 mt-0.5 -mx-1.5 min-h-5.5";`,
      ),
    ).toEqual({});
  });

  test("a bracketed colour counts as raw-color", () => {
    expect(
      count(
        `const a = "text-[#fff] bg-[rgb(0_0_0)] border-[oklch(0.7_0.1_200)] fill-[hsl(0,0%,0%)]";`,
      ),
    ).toEqual({ "raw-color": 4 });
    expect(count(`const a = "shadow-[0_1px_2px_#000]";`)).toEqual({
      "raw-color": 1,
      "raw-length": 1,
    });
  });

  test("a string that is one colour counts as raw-color, a colour in prose does not", () => {
    expect(
      count(
        `export const A = () => <path fill="#e11d48" stroke="rgb(0 0 0)" />;\nconst palette = ["#E01E5A", "oklch(0.7 0.1 200)"];`,
      ),
    ).toEqual({ "raw-color": 4 });
    expect(
      count(
        `const a = "PR #1234 merged";\nconst b = "has-[#add-form]:block";\nconst c = "#anchor";\nconst d = "#12345";\nexport const A = () => <a href="#feed">Feed</a>;`,
      ),
    ).toEqual({});
  });

  test("a length in any other string counts once per string or template piece", () => {
    expect(
      count(
        [
          `export const A = () => <Skeleton height="17rem" />;`,
          `const columns = "112px minmax(0,1fr) 80px";`,
          `const bottom = \`calc(1.5rem + \${lift}px)\`;`,
          `const b = "w-[260px] p-4";`,
        ].join("\n"),
      ),
    ).toEqual({ "raw-length": 4 });
    expect(
      count(
        `const a = "17s";\nconst b = "v1.2.3";\nconst c = "1fr 50% 60ch 10vh";\nconst d = \`\${n}px\`;`,
      ),
    ).toEqual({});
  });

  test("a stylesheet counts each declaration and at-rule prelude, not selectors or comments", () => {
    expect(
      rawCssValues(
        [
          "/* a 4px note, #fff */",
          ".a { width: 12px; color: #fff; margin: 0 var(--werft-space-2); }",
          "#feed { gap: var(--werft-space-1); /* was 4px, #000 */ }",
          "@media (min-width: 48rem) { .a { padding: 1rem 2rem; } }",
        ].join("\n"),
      ),
    ).toEqual({ "raw-length": 3, "raw-color": 1 });
  });

  test("one value more than the list in a plain string or styles.css fails the ratchet", async () => {
    const one = async (name: string, extra: string) => {
      const text = (await readFile(join(root, name), "utf8")) + extra;
      const found = name.endsWith(".css")
        ? rawCssValues(text)
        : rawUiValues(name, text);
      const listed = rawUiValuesAllowlist[name]?.["raw-length"] ?? 0;
      return {
        listed,
        problems: rawUiRatchet(
          { [name]: found },
          { [name]: rawUiValuesAllowlist[name] ?? {} },
        ),
      };
    };
    for (const [name, extra] of [
      ["apps/web/src/routes/home.tsx", `\nconst extra = "17rem";\n`],
      ["apps/web/src/styles.css", "\n.extra { width: 3px; }\n"],
    ] as const) {
      const { listed, problems } = await one(name, extra);
      expect(listed).toBeGreaterThan(0);
      expect(problems).toEqual([
        `${name} raw-length: ${listed + 1} found, ${listed} allowed. ${rawUiRules["raw-length"]}`,
      ]);
    }
  });

  test("a string literal type is scanned like any string", () => {
    expect(count(`type Size = "w-[260px]";`)).toEqual({ "raw-length": 1 });
  });

  test("token references, state selectors, ratios and plain utilities pass", () => {
    expect(
      count(
        [
          `const a = "gap-[var(--werft-space-block)] h-[calc(100dvh-var(--werft-topbar-h))]";`,
          `const b = "[--werft-row-padding-x:var(--werft-space-4)] max-w-[var(--werft-w-page)]";`,
          `const c = "data-[open=true]:flex aria-[current=page]:font-medium has-[[data-x]]:p-2";`,
          `const d = "grid-cols-[1fr_auto] w-[40%] max-w-[60ch] h-[50vh] min-h-[100dvh] top-[0]";`,
          `const e = "p-4 gap-2 text-caption bg-surface rounded-control #anchor";`,
        ].join("\n"),
      ),
    ).toEqual({});
  });

  test("module specifiers and JSX text are not class words", () => {
    expect(
      count(
        `import x from "./a-[12px].ts";\nexport const A = () => <p>Width [12px]</p>;`,
      ),
    ).toEqual({});
  });

  test("a style property with a literal length or colour counts once", () => {
    expect(
      count(
        `export const A = () => <div style={{ width: 260, height: "2rem", color: "#fff", margin: \`\${x}px 4px\` }} />;`,
      ),
    ).toEqual({ "raw-length": 3, "raw-color": 1 });
    expect(
      count(
        `export const A = () => <div style={{ marginTop: -4, width: open ? "260px" : "0", left: (8) }} />;`,
      ),
    ).toEqual({ "raw-length": 3 });
    // A colour the property check does not read still counts as a whole-colour string.
    expect(
      count(
        `export const A = () => <div style={{ color: alpha("#fff", 0.5), ...(x ? { background: "#000" } : {}) }} />;`,
      ),
    ).toEqual({ "raw-color": 2 });
  });

  test("a style object wrapped in as, satisfies or parentheses counts like a bare one", () => {
    for (const wrapped of [
      "{ width: 260 } as CSSProperties",
      "{ width: 260 } satisfies CSSProperties",
      "({ width: 260 })",
      "{ width: 260 } as unknown as CSSProperties",
    ])
      expect(
        count(`export const A = () => <div style={${wrapped}} />;`),
      ).toEqual({ "raw-length": 1 });
    expect(
      count(
        `export const A = () => <div style={{ height: "2rem" as const, width: (260 as number) }} />;`,
      ),
    ).toEqual({ "raw-length": 2 });
  });

  test("a style object made in the same file and passed by name or in a condition counts once", () => {
    for (const source of [
      `const s = { width: 260 };\nexport const A = () => <div style={s} />;`,
      `export const A = () => <div style={s} />;\nconst s = { width: 260 };`,
      `const s: CSSProperties = { width: 260 } as const;\nexport const A = () => <div style={s} />;`,
      `export const A = ({ ok }: P) => <div style={ok ? { width: 260 } : {}} />;`,
      `const s = { width: 260 };\nexport const A = ({ ok }: P) => <div style={ok ? s : undefined} />;`,
      `const s = { width: 260 };\nexport const A = ({ ok }: P) => <div style={ok && s} />;`,
      `export const A = ({ ok }: P) => <div style={(ok ? { width: 260 } : {}) as CSSProperties} />;`,
      `const s = ok ? { width: 260 } : {};\nexport const A = () => <div style={s} />;`,
      `export const A = ({ ok }: P) => { const place = { className: "a", style: ok ? { width: 260 } : undefined }; return <div {...place} />; };`,
    ])
      expect(count(source)).toEqual({ "raw-length": 1 });
    // One object used twice is one value written once.
    expect(
      count(
        `const s = { width: 260 };\nexport const A = () => <><div style={s} /><p style={s} /></>;`,
      ),
    ).toEqual({ "raw-length": 1 });
    // A string in it is the property's, not also a plain string.
    expect(
      count(
        `const s = { height: "2rem" };\nexport const A = () => <div style={s} />;`,
      ),
    ).toEqual({ "raw-length": 1 });
    expect(
      count(
        `const s = { color: "#fff" };\nexport const A = () => <div style={s} />;`,
      ),
    ).toEqual({ "raw-color": 1 });
  });

  test("a style object that holds data, or an object that is not a style, passes", () => {
    expect(
      count(
        [
          `const s = { "--part-share": \`\${share}%\`, opacity: 0.5 };`,
          `export const A = ({ ok }: P) => <div style={ok ? s : {}} />;`,
          `export const B = () => <div style={{ "--part-share": \`\${share}%\` } as CSSProperties} />;`,
          `const money = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });`,
          `const w = { width: 260 };`,
        ].join("\n"),
      ),
    ).toEqual({});
  });

  test("a style property that is data, a token, unitless or zero passes", () => {
    expect(
      count(
        `export const A = () => <div style={{ "--meter-share": share, width: \`\${pct}%\`, gap: "var(--werft-space-2)", opacity: 0.5, zIndex: 2, margin: 0, flex: 1, strokeWidth: 2, WebkitLineClamp: 3, fillOpacity: 0.5 }} />;`,
      ),
    ).toEqual({});
  });

  test("tests, fixtures, test support and the demo scaffolding are not scanned", () => {
    for (const path of [
      "apps/web/src/routes/home.test.tsx",
      "packages/react/src/blocks/x.test.ts",
      "packages/react/src/test-support/render.tsx",
      "apps/web/src/__fixtures__/data.ts",
      "apps/web/src/demo/main.tsx",
    ])
      expect(isRawUiScanned(path)).toBe(false);
    for (const path of [
      "apps/web/src/routes/home.tsx",
      "packages/react/src/blocks/session-detail.tsx",
    ])
      expect(isRawUiScanned(path)).toBe(true);
  });

  test("the ratchet fails a new value and a fix that leaves its entry", () => {
    const allowed: RawUiCounts = { "a.tsx": { "raw-length": 2 } };
    expect(rawUiRatchet({ "a.tsx": { "raw-length": 2 } }, allowed)).toEqual([]);
    expect(
      rawUiRatchet(
        { "a.tsx": { "raw-length": 2 }, "b.tsx": { "raw-color": 1 } },
        allowed,
      ),
    ).toEqual([
      `b.tsx raw-color: 1 found, 0 allowed. ${rawUiRules["raw-color"]}`,
    ]);
    expect(rawUiRatchet({ "a.tsx": { "raw-length": 3 } }, allowed)).toEqual([
      `a.tsx raw-length: 3 found, 2 allowed. ${rawUiRules["raw-length"]}`,
    ]);
    expect(rawUiRatchet({ "a.tsx": { "raw-length": 1 } }, allowed)).toEqual([
      "a.tsx raw-length: 1 found, 2 allowed. Lower this entry in tests/raw-ui-values-allowlist.ts to 1",
    ]);
    expect(rawUiRatchet({}, allowed)).toEqual([
      "a.tsx raw-length: 0 found, 2 allowed. Lower this entry in tests/raw-ui-values-allowlist.ts to 0 (remove it)",
    ]);
  });
});
