import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ts from "typescript";

// A table whose rows come from a file for each feature is a literal of
// spreads. Two features that give the same key compile, and the one spread
// later wins in silence; in a single literal the compiler refused it.

const PACKAGES = join(import.meta.dir, "..", "packages");

/** The keys more than one part of a table gives, by table. */
async function givenTwice(path: string, text: string, tables: string[]) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const from = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const names = statement.importClause?.namedBindings;
    if (names && ts.isNamedImports(names))
      for (const { name } of names.elements)
        from.set(
          name.text,
          (statement.moduleSpecifier as ts.StringLiteral).text,
        );
  }
  const found: Record<string, string[]> = {};
  const read = async (table: string, literal: ts.ObjectLiteralExpression) => {
    const keys: string[] = [];
    for (const row of literal.properties) {
      if (!ts.isSpreadAssignment(row)) {
        keys.push(row.name?.getText(source).replace(/^"|"$/g, "") ?? "");
        continue;
      }
      // `...PART` or `...PART.ko`.
      const [name = "", ...inside] = row.expression.getText(source).split(".");
      const module = from.get(name);
      if (module === undefined) throw new Error(`${path} imports no ${name}`);
      let part = (await import(join(dirname(path), module)))[name];
      for (const key of inside) part = part[key];
      keys.push(...Object.keys(part));
    }
    expect(keys.length).toBeGreaterThan(0);
    found[table] = keys.filter((key, at) => keys.indexOf(key) !== at);
  };
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList
      .declarations) {
      if (!tables.includes(name.getText(source)) || !initializer) continue;
      let value = initializer;
      while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))
        value = value.expression;
      if (!ts.isObjectLiteralExpression(value)) continue;
      const languages = value.properties.filter(
        (row): row is ts.PropertyAssignment =>
          ts.isPropertyAssignment(row) &&
          ts.isObjectLiteralExpression(row.initializer),
      );
      if (languages.length === 0) await read(name.getText(source), value);
      for (const { name: language, initializer } of languages)
        await read(
          `${name.getText(source)}.${language.getText(source)}`,
          initializer as ts.ObjectLiteralExpression,
        );
    }
  }
  return found;
}

test("no two features give the same notice, message or outbox kind", async () => {
  const notices = join(PACKAGES, "contracts/src/domain/slack-notices.ts");
  const messages = join(PACKAGES, "react/src/messages/sessions.ts");
  const kinds = join(PACKAGES, "platform/src/ports/surface-outbox-store.ts");
  const text = (path: string) => readFileSync(path, "utf8");

  expect(
    await givenTwice(notices, text(notices), [
      "SLACK_NOTICE_MESSAGES_KO",
      "SLACK_NOTICE_MESSAGES",
    ]),
  ).toEqual({
    SLACK_NOTICE_MESSAGES_KO: [],
    "SLACK_NOTICE_MESSAGES.ja": [],
    "SLACK_NOTICE_MESSAGES.en": [],
  });
  expect(
    await givenTwice(messages, text(messages), [
      "sessionsKo",
      "sessionsEn",
      "sessionsJa",
    ]),
  ).toEqual({ sessionsKo: [], sessionsEn: [], sessionsJa: [] });
  expect(
    await givenTwice(kinds, text(kinds), ["SURFACE_OUTBOX_KIND_TABLE"]),
  ).toEqual({ SURFACE_OUTBOX_KIND_TABLE: [] });
});
