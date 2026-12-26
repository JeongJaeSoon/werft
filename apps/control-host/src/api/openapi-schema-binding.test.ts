import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import {
  API_ROUTE_DECLARATIONS,
  OPENAPI_COMPONENT_SCHEMAS,
  type RouteDeclaration,
} from "./openapi.ts";

// The document names a component per route; the handler hands its own schema
// object to these helpers. Nothing else ties the two together.
const SCHEMA_ARGUMENT = {
  jsonWithSchema: "response",
  requireQuery: "query",
  parseJsonBody: "body",
} as const;
const ROUTE_CALLS = new Set(["apiRoute", "registerOpenApiRoute"]);

type Kind = (typeof SCHEMA_ARGUMENT)[keyof typeof SCHEMA_ARGUMENT];
type Use = {
  operationId: string;
  kind: Kind;
  schema: string;
  module: string;
  name: string;
};
type Skip = { operationId: string; kind: Kind; why: string };

// Each entry: `<operationId> <kind> <schema identifier> != <declared
// components>`. Remove an entry once its handler passes the declared object;
// the list must match exactly.
const KNOWN_MISMATCHES: readonly string[] = [
  // The union of the two declared bodies.
  "openPullRequest response openPullRequestResultSchema != OpenPullRequestResponse|ScheduledPullRequestResponse",
];

// Registered handlers that hand none of the helpers a schema, so the scan
// checks nothing of theirs. Add one here only with a reason it cannot.
const UNCHECKED_HANDLERS: readonly string[] = [
  "cancelConversationDeletion",
  "deleteLoginProvider",
  "downloadSessionOutput",
  "getApiRoot",
  "getOpenApiDocument",
  "logout",
  "markSessionEndingSeen",
  "markWaitSeen",
  "putAgentPullRequestSettings",
  "putGitHubPullRequestSettings",
  "readViewMark",
  "refuseConversationHideRequest",
  "restoreHiddenConversation",
  "revokeInvite",
  "revokeLoginSession",
  "skipTaskProposal",
  "streamConsoleEvents",
  "streamSessionEvents",
  "withdrawConversationHideRequest",
];

const API_DIR = import.meta.dir;

function exportedNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.add(declaration.name.text);
        }
      }
    }
  }
  return names;
}

function importedNames(file: ts.SourceFile, path: string) {
  const names = new Map<string, { module: string; name: string }>();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    const specifier = statement.moduleSpecifier.text;
    const module = specifier.startsWith(".")
      ? resolve(dirname(path), specifier)
      : specifier;
    for (const element of bindings.elements) {
      names.set(element.name.text, {
        module,
        name: (element.propertyName ?? element.name).text,
      });
    }
  }
  return names;
}

/** The schema identifiers each registered handler passes straight to a helper. */
function scanRoutes(path: string, source: string) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = importedNames(file, path);
  const exported = exportedNames(file);
  const uses: Use[] = [];
  const skips: Skip[] = [];
  const routes: string[] = [];

  const collect = (node: ts.Node, operationId: string) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      Object.hasOwn(SCHEMA_ARGUMENT, node.expression.text)
    ) {
      const kind =
        SCHEMA_ARGUMENT[node.expression.text as keyof typeof SCHEMA_ARGUMENT];
      const argument = node.arguments[1];
      if (argument === undefined || !ts.isIdentifier(argument)) {
        skips.push({ operationId, kind, why: "not an identifier" });
      } else if (imports.has(argument.text)) {
        const from = imports.get(argument.text);
        if (from)
          uses.push({ operationId, kind, schema: argument.text, ...from });
      } else if (exported.has(argument.text)) {
        uses.push({
          operationId,
          kind,
          schema: argument.text,
          module: path,
          name: argument.text,
        });
      } else {
        skips.push({ operationId, kind, why: `local ${argument.text}` });
      }
    }
    ts.forEachChild(node, (child) => collect(child, operationId));
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ROUTE_CALLS.has(node.expression.text)
    ) {
      const operationId = node.arguments[1];
      if (operationId !== undefined && ts.isStringLiteral(operationId)) {
        routes.push(operationId.text);
        for (const handler of node.arguments.slice(2)) {
          collect(handler, operationId.text);
        }
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { uses, skips, routes };
}

const declarations = new Map(
  (API_ROUTE_DECLARATIONS as readonly RouteDeclaration[]).map((route) => [
    route.operationId,
    route,
  ]),
);

function declaredNames(route: RouteDeclaration, kind: Kind): string[] {
  if (kind === "query") return route.query ? [route.query] : [];
  if (kind === "body") return route.body ? [route.body] : [];
  const success = route.success;
  return [
    "schema" in success ? success.schema : undefined,
    "ndjson" in success ? success.ndjson : undefined,
    route.alsoSucceeds?.schema,
  ].filter((name) => name !== undefined);
}

/** `<operationId> <kind> <schema> != <declared>` for every use whose object is not declared. */
async function mismatches(uses: readonly Use[]): Promise<string[]> {
  const components = OPENAPI_COMPONENT_SCHEMAS as Record<string, unknown>;
  const found = new Set<string>();
  for (const use of uses) {
    const route = declarations.get(use.operationId);
    const actual = (await import(use.module))[use.name];
    const declared = route ? declaredNames(route, use.kind) : [];
    if (
      actual === undefined ||
      !declared.some((name) => components[name] === actual)
    ) {
      found.add(
        `${use.operationId} ${use.kind} ${use.schema} != ${declared.join("|") || "nothing"}`,
      );
    }
  }
  return [...found].sort();
}

function scanApi() {
  const glob = new Bun.Glob("**/*.ts");
  const uses: Use[] = [];
  const skips: Skip[] = [];
  const routes: string[] = [];
  // The scan's order is the file system's, which differs between machines.
  for (const name of [...glob.scanSync(API_DIR)].sort()) {
    if (name.endsWith(".test.ts")) continue;
    const path = join(API_DIR, name);
    const source = readFileSync(path, "utf8");
    if (![...ROUTE_CALLS].some((call) => source.includes(`${call}(`))) {
      continue;
    }
    const scanned = scanRoutes(path, source);
    uses.push(...scanned.uses);
    skips.push(...scanned.skips);
    routes.push(...scanned.routes);
  }
  const seen = new Set([...uses, ...skips].map((use) => use.operationId));
  const unchecked = [...new Set(routes)].filter((id) => !seen.has(id)).sort();
  return { uses, skips, unchecked };
}

const scanned = scanApi();

describe("handler schemas and the OpenAPI declarations", () => {
  test("every schema a handler passes is the component its declaration names", async () => {
    expect(await mismatches(scanned.uses)).toEqual(
      [...KNOWN_MISMATCHES].sort(),
    );
  });

  test("the schemas the scan cannot resolve to an export are only these", () => {
    expect(scanned.skips).toEqual([
      {
        operationId: "bootstrap",
        kind: "body",
        why: "local setupTokenOnlySchema",
      },
      // The declared body, also taking the former release_id for one release.
      {
        operationId: "activateAgent",
        kind: "body",
        why: "local activateBodySchema",
      },
      {
        // The declared document, or any later version's, which it refuses by
        // name; the document promises no such version.
        operationId: "importInstallationSettings",
        kind: "body",
        why: "local settingsFileSchema",
      },
    ]);
  });

  test("the registered handlers that pass no schema at all are only these", () => {
    expect(scanned.unchecked).toEqual([...UNCHECKED_HANDLERS]);
  });

  test("the scan checks at least 400 handler schemas", () => {
    expect(scanned.uses.length).toBeGreaterThanOrEqual(400);
  });

  test("a handler schema the declaration does not name is reported", async () => {
    const path = join(API_DIR, "routes/usage/fixture.ts");
    const { uses } = scanRoutes(
      path,
      `import { usageSummaryResponseSchema } from "@werft-ai/contracts";
       import { apiRoute, jsonWithSchema } from "../../app.ts";
       export function register(router) {
         apiRoute(router, "getUsageOutcomes", async (context) =>
           jsonWithSchema(context, usageSummaryResponseSchema, {}),
         );
       }`,
    );
    expect(await mismatches(uses)).toEqual([
      "getUsageOutcomes response usageSummaryResponseSchema != UsageOutcomesResponse",
    ]);
  });
});
