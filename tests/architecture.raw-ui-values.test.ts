import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import * as ts from "typescript";
import { rawUiValuesAllowlist } from "./raw-ui-values-allowlist.ts";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

export type RawUiRule = "raw-color" | "raw-length";
/** Count of each rule's matches, per file relative to the repository root. */
export type RawUiCounts = Record<string, Partial<Record<RawUiRule, number>>>;

const rawUiRules: Record<RawUiRule, string> = {
  "raw-color":
    "raw color: use a colour token from @werft-ai/ui (a token utility or [var(--werft-…)]); if none fits, ask ui-kit for one",
  "raw-length":
    "raw length: use a spacing or layout token from @werft-ai/ui; if none fits, ask ui-kit for one",
};

/**
 * Screens and the domain parts they draw with. packages/ui is where values
 * are made; its styles.test.ts keeps colours in tokens.css instead.
 */
const scopes = ["apps/web/src", "packages/react/src"];

/** Tests, their fixtures and the read-only demo's own scaffolding. */
export function isRawUiScanned(path: string): boolean {
  const posixPath = path.split(sep).join("/");
  return !(
    /\.test\.tsx?$/.test(posixPath) ||
    posixPath.includes("/test-support/") ||
    posixPath.includes("/__fixtures__/") ||
    posixPath.startsWith("apps/web/src/demo/")
  );
}

const tokenReference = /var\(--werft-[\w-]+\)/g;
const lengthLiteral = /(?:\d+\.?\d*|\.\d+)(?:px|rem|em)\b/;
const colorLiteral =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i;

/** Which rules a value breaks once its token references are taken out. */
function rawIn(value: string): RawUiRule[] {
  // Tailwind reads `_` in an arbitrary value as a space.
  const rest = value.replace(tokenReference, "").replaceAll("_", " ");
  const found: RawUiRule[] = [];
  if (colorLiteral.test(rest)) found.push("raw-color");
  if (lengthLiteral.test(rest)) found.push("raw-length");
  return found;
}

/** Style properties React writes without adding px to a number. */
const unitlessStyle = new Set([
  "animationIterationCount",
  "aspectRatio",
  "columnCount",
  "flex",
  "flexGrow",
  "flexShrink",
  "fontWeight",
  "gridColumn",
  "gridRow",
  "lineHeight",
  "opacity",
  "order",
  "scale",
  "zIndex",
  "zoom",
]);

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    ts.isLiteralTypeNode(parent) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

function styleValueText(value: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isTemplateExpression(value))
    return [
      value.head.text,
      ...value.templateSpans.map((span) => span.literal.text),
    ].join(" ");
  return undefined;
}

function styleProperty(property: ts.ObjectLiteralElementLike): RawUiRule[] {
  if (!ts.isPropertyAssignment(property)) return [];
  const name =
    ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
      ? property.name.text
      : "";
  const value = property.initializer;
  if (ts.isNumericLiteral(value))
    return Number(value.text) !== 0 &&
      !name.startsWith("--") &&
      !unitlessStyle.has(name)
      ? ["raw-length"]
      : [];
  const text = styleValueText(value);
  return text === undefined ? [] : rawIn(text);
}

/**
 * One file's raw values. A class word (a string or template piece split on
 * spaces) counts once per rule when a bracketed value in it still holds a
 * px, rem or em number or a colour after its `var(--werft-…)` references
 * are taken out; that takes in breakpoints (`@[720px]:`) and a screen
 * setting a kit variable (`[--werft-row-padding-x:0px]`). A `style={{…}}`
 * property counts once when its value is a literal length or colour.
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
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      !isModuleSpecifier(node)
    ) {
      for (const word of node.text.split(/\s+/)) {
        const bracketed = [...word.matchAll(/\[([^\]]*)\]/g)]
          .map((match) => match[1])
          .join(" ");
        if (bracketed) add(rawIn(bracketed));
      }
    }
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText(source) === "style" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression &&
      ts.isObjectLiteralExpression(node.initializer.expression)
    ) {
      for (const property of node.initializer.expression.properties)
        add(styleProperty(property));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return counts;
}

/** Every scanned file's raw values, keyed by its path from the repository. */
export async function rawUiValuesIn(
  repository: string,
  directories: readonly string[],
): Promise<{ counts: RawUiCounts; scanned: number }> {
  const counts: RawUiCounts = {};
  let scanned = 0;
  for (const directory of directories) {
    for (const file of await typescriptFiles(
      join(repository, directory),
      () => true,
    )) {
      const name = relative(repository, file).split(sep).join("/");
      if (!isRawUiScanned(name)) continue;
      scanned++;
      const found = rawUiValues(name, await readFile(file, "utf8"));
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

describe("raw UI values in screens and domain parts", () => {
  test("no colour or length is written beyond tests/raw-ui-values-allowlist.ts", async () => {
    const { counts, scanned } = await rawUiValuesIn(root, scopes);
    // A walk that read nothing would pass vacuously.
    expect(scanned).toBeGreaterThan(300);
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

  test("token references, state selectors, ratios and plain utilities pass", () => {
    expect(
      count(
        [
          `const a = "gap-[var(--werft-space-block)] h-[calc(100dvh-var(--werft-topbar-h))]";`,
          `const b = "[--werft-row-padding-x:var(--werft-space-4)] max-w-[var(--werft-w-page)]";`,
          `const c = "data-[open=true]:flex aria-[current=page]:font-medium has-[[data-x]]:p-2";`,
          `const d = "grid-cols-[1fr_auto] w-[40%] max-w-[60ch] h-[50vh] min-h-[100dvh] top-[0]";`,
          `const e = "p-4 gap-1.5 text-caption bg-surface rounded-control #anchor";`,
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
  });

  test("a style property that is data, a token, unitless or zero passes", () => {
    expect(
      count(
        `export const A = () => <div style={{ "--meter-share": share, width: \`\${pct}%\`, gap: "var(--werft-space-2)", opacity: 0.5, zIndex: 2, margin: 0, flex: 1 }} />;`,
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
