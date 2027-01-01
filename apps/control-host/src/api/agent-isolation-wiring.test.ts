import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";
import {
  installedAgentDeps,
  installedRuntimeVersions,
} from "./catalog-config.ts";

// The agent service refuses a security level the installation has not
// prepared only through what server.ts hands it; every route test builds its
// own deps, so none of them notices that hand-over going wrong.
describe("the security levels the agent service is told are prepared", () => {
  test("follow the environment: the two RuntimeClass names, whatever the backend", () => {
    const levels = (env: Record<string, string | undefined>) =>
      installedAgentDeps(env).installedIsolation();
    expect(
      levels({
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
      }),
    ).toMatchObject({ standard: true, highest: true });
    expect(
      levels({
        EXECUTION_BACKEND: "kubernetes",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
      }),
    ).toMatchObject({ standard: false, highest: true });
    expect(levels({})).toMatchObject({ standard: false, highest: false });
    expect(levels({ EXECUTION_BACKEND: "local_docker" })).toMatchObject({
      standard: false,
      highest: false,
    });
    expect(installedAgentDeps({}).runtimes).toBe(installedRuntimeVersions);
  });

  test("server.ts hands the agent service the installation's own environment", () => {
    const source = ts.createSourceFile(
      "server.ts",
      assembledSource(join(import.meta.dir, "server.ts")),
      ts.ScriptTarget.Latest,
      true,
    );
    const spreads: string[][] = [];
    // The name a property is stored under, however it is spelled; null where
    // only running the code would tell.
    const keyOf = (name: ts.PropertyName): string | null => {
      if (!ts.isComputedPropertyName(name)) return name.text;
      return ts.isStringLiteralLike(name.expression) ||
        ts.isNumericLiteral(name.expression)
        ? name.expression.text
        : null;
    };
    const named: (string | null)[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "createAgentService"
      ) {
        const [options] = node.arguments;
        const properties: readonly ts.ObjectLiteralElementLike[] =
          options !== undefined && ts.isObjectLiteralExpression(options)
            ? options.properties
            : [];
        spreads.push(
          properties
            .filter(ts.isSpreadAssignment)
            .map((spread) => spread.expression.getText(source)),
        );
        for (const property of properties) {
          if (!ts.isSpreadAssignment(property) && property.name) {
            named.push(keyOf(property.name));
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(spreads).toEqual([["installedAgentDeps(process.env)"]]);
    // TypeScript lets a same-named property sit after the spread and win.
    const handed = Object.keys(installedAgentDeps({}));
    expect(handed).toContain("installedIsolation");
    expect(
      named.filter((name) => name === null || handed.includes(name)),
    ).toEqual([]);
  });

  test("Compose does not name a backend to its api: it prepared no runtime, so neither level is prepared there", () => {
    const text = readFileSync(
      new URL("../../../../infra/compose.core.yml", import.meta.url),
      "utf8",
    );
    const start = text.indexOf("\n  api:\n");
    expect(start).toBeGreaterThan(0);
    const rest = text.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
    const api = next < 0 ? rest : rest.slice(0, next + 1);
    expect(api).not.toMatch(/^ {6}EXECUTION_BACKEND:/m);
  });
});
