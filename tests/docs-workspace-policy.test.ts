import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_POLICY } from "@werft-ai/runtime-core";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";

const page = join(
  import.meta.dir,
  "../apps/docs/content/docs/agents/permissions",
);
const ANCHOR = "[#workspace-rule-groups]";

interface Node {
  type: string;
  value?: string;
  depth?: number;
  children?: Node[];
}

type Verdict = "deny" | "ask" | "classifier" | "allow";
const WORDS: Record<string, Record<string, Verdict>> = {
  ko: {
    거절: "deny",
    "사람에게 묻는다": "ask",
    분류기: "classifier",
    허용: "allow",
  },
  en: {
    refused: "deny",
    "asks a person": "ask",
    classifier: "classifier",
    allowed: "allow",
  },
  ja: { 拒否: "deny", 人に尋ねる: "ask", 分類器: "classifier", 許可: "allow" },
};

const text = (node: Node): string =>
  node.value ?? (node.children ?? []).map(text).join("");
const spans = (node: Node): string[] =>
  node.type === "inlineCode"
    ? [node.value ?? ""]
    : (node.children ?? []).flatMap(spans);

// The section's two tables, in order: where each group goes, then its shapes.
function groupTables(locale: string): Node[][][] {
  const file = locale === "ko" ? `${page}.mdx` : `${page}.${locale}.mdx`;
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .parse(
      readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, ""),
    ) as Node;
  const tables: Node[][][] = [];
  let inside = false;
  function visit(node: Node) {
    if (node.type === "heading") {
      if (text(node).includes(ANCHOR)) inside = true;
      else if (inside && (node.depth ?? 0) <= 3) inside = false;
    }
    if (inside && node.type === "table") {
      tables.push(
        (node.children ?? []).slice(1).map((row) => row.children ?? []),
      );
      return;
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return tables;
}

const P = WORKSPACE_POLICY;
const edits = P.sensitiveEditPaths;
const refusedEdit = (path: string) => P.refused.editPaths.includes(path);
const credentialName = (path: string) =>
  path.includes("credentials") || path.includes("service-account");
const allowed = [
  ...P.git.allow,
  ...P.read.allow,
  ...P.fs.allow,
  ...P.dev.commands,
];
// Each row's shapes as the policy file lists them, and where the Claude
// adapter sends that list in default and in auto.
const ROWS: [string[], Verdict, Verdict][] = [
  [edits.filter((p) => p.startsWith(".git/")), "ask", "ask"],
  [edits.filter((p) => p === ".mcp.json"), "ask", "ask"],
  [edits.filter((p) => /^\.(aws|ssh|docker|kube)\//.test(p)), "ask", "ask"],
  [
    edits.filter(
      (p) => p.startsWith("**/") && !refusedEdit(p) && !credentialName(p),
    ),
    "ask",
    "ask",
  ],
  [P.refused.editPaths, "deny", "deny"],
  [edits.filter(credentialName), "ask", "ask"],
  [P.secretRead.readers, "deny", "deny"],
  [P.secretRead.gitReaders, "deny", "deny"],
  [P.git.askWhenSecretNamed, "deny", "deny"],
  [P.read.ask, "ask", "classifier"],
  [
    P.git.ask.filter((s) => !P.refused.gitShapes.includes(s)),
    "ask",
    "classifier",
  ],
  [P.refused.gitShapes, "deny", "deny"],
  [P.fs.ask, "ask", "classifier"],
  [P.fs.askWhenSecretNamed, "deny", "deny"],
  [P.rgHidden.ask, "ask", "classifier"],
  [P.dev.ask, "ask", "classifier"],
  [P.shellWrappers, "deny", "deny"],
  [allowed.filter((p) => !P.autoShellAllow.includes(p)), "allow", "classifier"],
  [P.autoShellAllow, "allow", "allow"],
];

describe("the permissions page lists the workspace policy", () => {
  test("the file-write rows split the policy's paths with none left over", () => {
    expect(
      ROWS.slice(0, 6)
        .flatMap(([shapes]) => shapes)
        .sort(),
    ).toEqual([...edits].sort());
    expect(P.refused.gitShapes.every((s) => P.git.ask.includes(s))).toBe(true);
  });

  for (const locale of ["ko", "en", "ja"]) {
    test(`${locale}: the refused secret env names and the samples are all named`, () => {
      const file = locale === "ko" ? `${page}.mdx` : `${page}.${locale}.mdx`;
      const text = readFileSync(file, "utf8");
      const names = [
        P.refused.envFile,
        ...P.refused.envSecretNames.filter((name) => !name.includes("*")),
        ...P.autoEnvFiles.samples,
      ];
      expect(names.filter((name) => !text.includes(`\`${name}\``))).toEqual([]);
      // The one pattern among them is told in words, with an example.
      expect(P.refused.envSecretNames.filter((n) => n.includes("*"))).toEqual([
        ".env.*.local",
      ]);
      expect(text).toContain("`.env.example.local`");
    });

    test(`${locale}: each group's shapes and modes match the policy`, () => {
      const [modes, shapes] = groupTables(locale);
      expect(modes?.length).toBe(ROWS.length);
      expect(shapes?.length).toBe(ROWS.length);
      const words = WORDS[locale] ?? {};
      ROWS.forEach(([expected, inDefault, inAuto], i) => {
        const label = text(modes?.[i]?.[0] ?? { type: "text" });
        expect(text(shapes?.[i]?.[0] ?? { type: "text" })).toBe(label);
        expect([label, ...spans(shapes?.[i]?.[1] ?? { type: "text" })]).toEqual(
          [label, ...expected],
        );
        expect([
          label,
          words[text(modes?.[i]?.[2] ?? { type: "text" })],
          words[text(modes?.[i]?.[3] ?? { type: "text" })],
        ]).toEqual([label, inDefault, inAuto]);
      });
    });
  }
});
