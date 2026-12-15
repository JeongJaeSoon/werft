import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";

// Each credential's lane knows nothing of the other's: a lane that could
// reach the other's lookup could hand a refused request across.

async function importsOf(file: string): Promise<string[]> {
  const path = join(import.meta.dir, file);
  const source = ts.createSourceFile(
    path,
    await Bun.file(path).text(),
    ts.ScriptTarget.Latest,
  );
  const imported: string[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) &&
      !ts.isExportDeclaration(statement)
    ) {
      continue;
    }
    if (
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      imported.push(statement.moduleSpecifier.text);
    }
    const bindings = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : statement.exportClause;
    if (bindings !== undefined && "elements" in bindings) {
      for (const element of bindings.elements) {
        imported.push((element.propertyName ?? element.name).text);
      }
    }
  }
  return imported;
}

describe("ingest lanes", () => {
  test("the conversation lane imports nothing of session credentials", async () => {
    const imported = await importsOf("conversation-lane.ts");
    expect(imported).toContain("ConversationTurnHolders");
    expect(
      imported.filter((name) =>
        [
          "AttemptAuthenticator",
          "TelemetryIngestStore",
          "TurnTraceDirectory",
          "IngestAttempt",
          "./attempt-lane.ts",
          "@werft-ai/db",
        ].includes(name),
      ),
    ).toEqual([]);
  });

  test("the attempt lane imports nothing of conversation turns", async () => {
    const imported = await importsOf("attempt-lane.ts");
    expect(imported).toContain("AttemptAuthenticator");
    expect(
      imported.filter((name) =>
        [
          "ConversationTurnHolders",
          "ConversationTurnHold",
          "ConversationRuntimeLane",
          "ConversationTurnTelemetryStore",
          "createPostgresConversationTurnTelemetryStore",
          "./conversation-lane.ts",
          "@werft-ai/db",
        ].includes(name),
      ),
    ).toEqual([]);
  });
});
