// Which test files may run a changed condition, nearest first.
//
// reach.ts follows whole modules, and through a package's index every test of
// it reaches every file. Here an import goes only to the file that declares the
// name it takes, so the distance from a test file to a source file says how
// directly it uses it. What a test really runs, guard-check.ts sees for itself.

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";

type Module = {
  /** Names taken from a module; undefined takes all of it. */
  imports: { from: string; names: string[] | undefined }[];
  /** `export { a as b } from`, by the name it is exported under. */
  passed: Map<string, { from: string; name: string }>;
  /** `export * from`. */
  stars: string[];
  declared: Set<string>;
};

export type Resolve = (spec: string, from: string) => string | undefined;

/** What a module imports and exports, with specifiers resolved to files. */
export function readModule(
  file: string,
  text: string,
  resolve: Resolve,
): Module {
  const module: Module = {
    imports: [],
    passed: new Map(),
    stars: [],
    declared: new Set(),
  };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const take = (spec: string, names?: string[]) => {
    const from = resolve(spec, file);
    if (from) module.imports.push({ from, names });
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      if (!clause?.isTypeOnly)
        take(
          node.moduleSpecifier.text,
          clause && !clause.name && named && ts.isNamedImports(named)
            ? named.elements
                .filter((element) => !element.isTypeOnly)
                .map((element) => (element.propertyName ?? element.name).text)
            : undefined,
        );
      return;
    }
    if (ts.isExportDeclaration(node)) {
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) {
        if (node.exportClause && ts.isNamedExports(node.exportClause))
          for (const element of node.exportClause.elements)
            module.declared.add(element.name.text);
        return;
      }
      const from = resolve(node.moduleSpecifier.text, file);
      if (!from || node.isTypeOnly) return;
      if (!node.exportClause) module.stars.push(from);
      else if (ts.isNamedExports(node.exportClause))
        for (const element of node.exportClause.elements)
          module.passed.set(element.name.text, {
            from,
            name: (element.propertyName ?? element.name).text,
          });
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    )
      take(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements) {
    if (
      ts.canHaveModifiers(statement) &&
      ts
        .getModifiers(statement)
        ?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
    ) {
      if (ts.isVariableStatement(statement)) {
        for (const { name } of statement.declarationList.declarations)
          if (ts.isIdentifier(name)) module.declared.add(name.text);
          else
            for (const element of name.elements)
              if (ts.isBindingElement(element) && ts.isIdentifier(element.name))
                module.declared.add(element.name.text);
      } else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name
      )
        module.declared.add(statement.name.text);
    }
    visit(statement);
  }
  return module;
}

/**
 * For each source file, the test files that lead to it with how many imports
 * lie between, nearest first. `read` gives a file's module.
 */
export function testsByDistance(
  tests: string[],
  targets: string[],
  read: (file: string) => Module,
): Map<string, { test: string; distance: number }[]> {
  /** The file that declares `name` as `file` exports it. */
  const declaring = (
    file: string,
    name: string,
    seen = new Set<string>(),
  ): string | undefined => {
    if (seen.has(file)) return undefined;
    seen.add(file);
    const module = read(file);
    if (module.declared.has(name)) return file;
    const passed = module.passed.get(name);
    if (passed) return declaring(passed.from, passed.name) ?? passed.from;
    for (const star of module.stars) {
      const found = declaring(star, name, seen);
      if (found) return found;
    }
    return undefined;
  };
  const edges = new Map<string, string[]>();
  const next = (file: string) => {
    let known = edges.get(file);
    if (!known) {
      const module = read(file);
      const files = module.imports.flatMap(({ from, names }) =>
        names
          ? names.map((name) => declaring(from, name) ?? from)
          : [
              from,
              ...read(from).stars,
              ...[...read(from).passed.values()].map((passed) => passed.from),
            ],
      );
      known = [...new Set(files)];
      edges.set(file, known);
    }
    return known;
  };
  const wanted = new Set(targets);
  const found = new Map(
    targets.map((target) => [
      target,
      [] as { test: string; distance: number }[],
    ]),
  );
  for (const test of tests) {
    const seen = new Set([test]);
    let ring = [test];
    for (let distance = 0; ring.length > 0; distance++) {
      for (const file of ring)
        if (wanted.has(file)) found.get(file)?.push({ test, distance });
      ring = ring.flatMap((file) =>
        next(file).filter((to) => !seen.has(to) && seen.add(to)),
      );
    }
  }
  for (const list of found.values())
    list.sort((a, b) => a.distance - b.distance || (a.test < b.test ? -1 : 1));
  return found;
}

/** Reads the modules of a repository; packages resolve as Bun resolves them. */
export function moduleReader(root: string) {
  const modules = new Map<string, Module>();
  const resolved = new Map<string, string | undefined>();
  const resolve: Resolve = (spec, from) => {
    const key = spec.startsWith(".") ? `${dirname(from)} ${spec}` : spec;
    if (!resolved.has(key)) {
      let file: string | undefined;
      try {
        const path = relative(
          root,
          Bun.resolveSync(spec, join(root, dirname(from))),
        );
        if (
          !path.startsWith("..") &&
          !path.includes("node_modules/") &&
          /\.[cm]?[jt]sx?$/.test(path)
        )
          file = path;
      } catch {
        // A file made at run time, or a module only another runtime has.
      }
      resolved.set(key, file);
    }
    return resolved.get(key);
  };
  return (file: string) => {
    let module = modules.get(file);
    if (!module) {
      module = readModule(
        file,
        readFileSync(join(root, file), "utf8"),
        resolve,
      );
      modules.set(file, module);
    }
    return module;
  };
}
