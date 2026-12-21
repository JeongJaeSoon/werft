// Checks that a test file notices when a condition is wrong. A mutant is the
// source with one comparison or boolean operator on the chosen line flipped. A
// test that still passes against a mutant does not guard that condition.

import ts from "typescript";

const SWAPS = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "==="],
  [ts.SyntaxKind.EqualsEqualsToken, "!="],
  [ts.SyntaxKind.ExclamationEqualsToken, "=="],
  [ts.SyntaxKind.LessThanToken, ">="],
  [ts.SyntaxKind.GreaterThanEqualsToken, "<"],
  [ts.SyntaxKind.GreaterThanToken, "<="],
  [ts.SyntaxKind.LessThanEqualsToken, ">"],
  [ts.SyntaxKind.AmpersandAmpersandToken, "||"],
  [ts.SyntaxKind.BarBarToken, "&&"],
]);

export interface Mutant {
  /** Where the flipped operator starts in the source. */
  offset: number;
  /** 1-based line of the flipped operator. */
  line: number;
  /** The whole source with that one operator flipped. */
  text: string;
}

/**
 * Lists one mutant for each operator in `source` that can be flipped, in source
 * order. A `!` is flipped by removing it. The operator is replaced in the text,
 * the same way you would edit it by hand. `fileName` selects the TS or TSX
 * parser.
 */
export function findMutants(fileName: string, source: string): Mutant[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest);
  const mutants: Mutant[] = [];
  const add = (start: number, end: number, replacement: string) =>
    mutants.push({
      offset: start,
      line: file.getLineAndCharacterOfPosition(start).line + 1,
      text: source.slice(0, start) + replacement + source.slice(end),
    });
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node)) {
      const swap = SWAPS.get(node.operatorToken.kind);
      if (swap)
        add(node.operatorToken.getStart(file), node.operatorToken.end, swap);
    } else if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const start = node.getStart(file);
      add(start, start + 1, "");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // The tree is walked outside in, so `a < b && c` yields `&&` before `<`.
  return mutants.sort((a, b) => a.offset - b.offset);
}
