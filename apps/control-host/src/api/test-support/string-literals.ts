import { readFileSync } from "node:fs";
import ts from "typescript";

function sourceOf(path: string): ts.SourceFile {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
}

/** Every string literal in the file at `path` outside a type. */
export function stringLiteralsIn(path: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceOf(path));
  return found;
}

/** The operation ids the file at `path` gives `serve` a handler for. */
export function servedIn(path: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "serve" &&
      node.arguments[2] &&
      ts.isObjectLiteralExpression(node.arguments[2])
    )
      for (const { name } of node.arguments[2].properties)
        if (name && ts.isIdentifier(name)) found.push(name.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceOf(path));
  return found;
}
