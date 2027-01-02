import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import {
  assign,
  readJobs,
  treeReaders,
} from "../.github/scripts/integration-jobs.ts";
import { ownPaths, reach } from "../.github/scripts/reach.ts";
import {
  changedList,
  domainsOf,
  narrowedFiles,
  newList,
  selectByReach,
} from "../.github/scripts/select-observe.ts";
import { suiteFiles } from "../.github/scripts/test-files.ts";

const repo = join(import.meta.dir, "..");
const script = join(repo, ".github/scripts/select-observe.ts");
const declaration = await Bun.file(
  join(repo, ".github/integration-domains.yml"),
).text();

describe("newList", () => {
  const domains = new Map([
    ["db", ["packages/db/a.test.ts", "packages/db/b.test.ts"]],
    ["surface", ["apps/web/c.test.ts"]],
    ["worker", ["tests/w.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const reaches: Record<string, string[]> = {
    "packages/db/a.test.ts": ["packages/db/a.test.ts", "packages/db/x.ts"],
    "packages/db/b.test.ts": ["packages/db/b.test.ts", "infra/stack/"],
    "apps/web/c.test.ts": ["apps/web/c.test.ts", "apps/web/y.ts"],
    "tests/w.test.ts": ["tests/w.test.ts"],
    "tests/policy.test.ts": ["tests/policy.test.ts"],
  };
  const list = (
    changed: string[],
    options: {
      missing?: string[];
      preload?: string[];
      treeReaders?: string[];
    } = {},
  ) =>
    newList({
      domains,
      changed,
      exists: (path) => !(options.missing ?? []).includes(path),
      reachOf: (file) => reaches[file] ?? [],
      preload: options.preload ?? ["packages/ui/preload.ts"],
      treeReaders: options.treeReaders ?? [],
      declaration,
    });

  test("runs the files that reach a changed path, and the policy files", () => {
    expect(list(["packages/db/x.ts"])).toEqual({
      files: ["packages/db/a.test.ts", "tests/policy.test.ts"],
      reason: "what the changed paths reach",
      deleted: [],
    });
  });

  test("a directory a file reads counts for every path under it", () => {
    expect(list(["infra/stack/compose.yml"]).files).toEqual([
      "packages/db/b.test.ts",
      "tests/policy.test.ts",
    ]);
  });

  test("a changed test file runs itself", () => {
    expect(list(["tests/w.test.ts"]).files).toEqual([
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("a path no file reaches runs only the policy files", () => {
    expect(list(["packages/db/unused.ts"]).files).toEqual([
      "tests/policy.test.ts",
    ]);
  });

  test("a file under a tree-reader prefix runs for a path no file reaches, like the policy files", () => {
    expect(
      list(["packages/db/unused.ts"], {
        treeReaders: ["tests/w.", "apps/web/"],
      }).files,
    ).toEqual([
      "apps/web/c.test.ts",
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("every declared tree reader is a suite file that a change no file reaches still runs", () => {
    const owned = assign(suiteFiles(repo), readJobs(declaration));
    const readers = treeReaders(declaration);
    const result = newList({
      domains: owned,
      changed: ["packages/db/src/no-file-reaches-this.ts"],
      exists: () => true,
      reachOf: () => [],
      preload: [],
      treeReaders: readers,
      declaration,
    });
    const picked = result.files.filter((file) =>
      readers.some((prefix) => file.startsWith(prefix)),
    );
    // A prefix that names no file would let a renamed reader drop silently.
    for (const prefix of readers) {
      expect(picked.some((file) => file.startsWith(prefix))).toBe(true);
    }
    expect(picked).toEqual([
      "apps/control-host/src/api/github-work-assembly.test.ts",
      "apps/control-host/src/api/installation/workspace-disk.test.ts",
      "apps/control-host/src/api/master-key-loader.test.ts",
      "apps/control-host/src/api/openapi-parity.test.ts",
      "apps/control-host/src/api/openapi-schema-binding.test.ts",
      "apps/control-host/src/api/redirect-hosts-wiring.test.ts",
      "apps/control-host/src/cli/database-command.test.ts",
      "apps/control-host/src/ingest/lanes.test.ts",
      "apps/control-host/src/wiring/authorization.test.ts",
      "apps/egress-proxy/src/unawaited.test.ts",
      "apps/web/src/phone-windows.test.ts",
      "apps/web/src/routes/workspace-shell-split.test.tsx",
      "apps/worker/src/conversation/wording.test.ts",
      "apps/worker/src/main.test.ts",
      "packages/adapters/chat/slack/src/slack-agent-sender.test.ts",
      "packages/adapters/chat/slack/src/slack-notice-over.test.ts",
      "packages/adapters/forge/github/src/github-writes.test.ts",
      "packages/client/src/boundary.test.ts",
      "packages/core/src/boundary.test.ts",
      "packages/core/src/schemas/schemas.test.ts",
      "packages/db/src/access-control/read-scope.test.ts",
      "packages/db/src/sessions/admission-writes.test.ts",
      "packages/db/src/sessions/closed-session.test.ts",
      "packages/platform/src/catalog/small-call.test.ts",
      "packages/platform/src/checkpoints/hold-release-paths.test.ts",
      "packages/platform/src/extensions/builtin/parts/docs.test.ts",
      "packages/react/src/boundary.test.ts",
      "packages/ui/src/package.test.ts",
      "tests/agent-cleanup.test.ts",
      "tests/ci-images.test.ts",
      "tests/ci-plan.declaration.test.ts",
      "tests/ci-plan.test.ts",
      "tests/ci-static-checks.test.ts",
      "tests/docker-slot.test.ts",
      "tests/e2e/real-model.test.ts",
      "tests/e2e/shared-network.test.ts",
      "tests/eks-probe.test.ts",
      "tests/images.test.ts",
      "tests/integration-jobs.test.ts",
      "tests/kata-docker-check.test.ts",
      "tests/local-sh.test.ts",
      "tests/seat-load.test.ts",
      "tests/select-observe.test.ts",
      "tests/shell-early-close.test.ts",
      "tests/stack-cleanup.test.ts",
      "tests/supply-chain.test.ts",
      "tests/test-files.test.ts",
      "tests/unit-part.test.ts",
    ]);
  });

  test("changedList hands newList the declared tree readers: a change to scripts/test-ops.sh runs the shell reader that reaches no shell file", () => {
    // #3364's miss: shell-early-close lists every *.sh with git ls-files.
    const reader = "tests/shell-early-close.test.ts";
    expect(
      changedList({
        cwd: repo,
        declaration,
        domains: new Map([["worker", ["tests/release-auto.test.ts", reader]]]),
        changed: ["scripts/test-ops.sh"],
      }),
    ).toEqual({
      files: [reader],
      reason: "what the changed paths reach",
      deleted: [],
    });
  });

  test("a path that runs every domain runs every file", () => {
    const everything = [...domains.values()].flat().sort();
    for (const path of [".github/workflows/ci.yml", "bun.lock", "README.txt"]) {
      expect(list([path, "packages/db/x.ts"]).files).toEqual(everything);
    }
    expect(list(["bunfig.toml"]).reason).toBe("bunfig.toml: a root file");
  });

  test("a path the preload reaches runs every file", () => {
    const result = list(["packages/ui/preload.ts"]);
    expect(result.files).toHaveLength(5);
    expect(result.reason).toBe("a path the preload reaches");
  });

  test("a path the tree no longer has runs the domains the declared rules give it", () => {
    const result = list(["apps/web/src/gone.ts"], {
      missing: ["apps/web/src/gone.ts"],
    });
    expect(result.deleted).toEqual(["apps/web/src/gone.ts"]);
    expect(result.files).toEqual([
      "apps/web/c.test.ts",
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("a contracts path is followed by reach, not run everywhere", () => {
    expect(list(["packages/contracts/src/x.ts"]).files).toEqual([
      "tests/policy.test.ts",
    ]);
  });
});

describe("select", () => {
  const domains = new Map([
    ["db", ["packages/db/a.test.ts"]],
    ["surface", ["apps/web/c.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const list = (files: string[]) => ({ files, reason: "", deleted: [] });

  test("the domains that hold a file of the list, in declaration order", () => {
    expect(
      domainsOf(
        domains,
        list(["tests/policy.test.ts", "packages/db/a.test.ts"]),
      ),
    ).toEqual(["db", "policy"]);
    expect(domainsOf(domains, list(["tests/not-owned.test.ts"]))).toEqual([]);
    expect(domainsOf(domains, list([]))).toEqual([]);
  });

  test("only a change with no product code, reaching at most half the suite, runs just the files it reaches", () => {
    const reached = {
      files: ["tests/policy.test.ts"],
      reason: "what the changed paths reach",
      deleted: [],
    };
    const chosen = (changed: string[], list = reached, every = 10) =>
      narrowedFiles(changed, list, every);
    for (const path of [
      "deploy/helm/werft/values.yaml",
      "scripts/local.sh",
      "tests/e2e/client.ts",
      "apps/docs/next.config.ts",
      "apps/web/src/a.test.tsx",
    ]) {
      expect(chosen([path])).toEqual(reached.files);
    }
    // Permissions, session isolation, secrets and what the services start
    // from: their domains run whole, whatever else the change holds.
    for (const path of [
      "packages/platform/src/authz/a.ts",
      "packages/db/src/sessions/a.ts",
      "apps/egress-proxy/src/a.ts",
      "apps/control-host/src/api/secrets/a.ts",
      "infra/compose.core.yml",
    ]) {
      expect(chosen(["scripts/local.sh", path])).toBeUndefined();
    }
    // A change that runs everything (a migration, a CI file) has another reason.
    const all = {
      ...reached,
      reason: "packages/db/migrations/1.sql: migrations",
    };
    expect(chosen(["scripts/local.sh"], all)).toBeUndefined();
    expect(chosen(["scripts/local.sh"], reached, 1)).toBeUndefined();
  });

  test("e2e and the guides follow the declared rules, which refuse an empty change", () => {
    const owned = new Map([["policy", ["tests/policy.test.ts"]]]);
    const select = (changed: string[]) =>
      selectByReach({ cwd: repo, declaration, domains: owned, changed });
    // Another suite's test file reaches neither the images nor the guides.
    expect(select(["tests/architecture.test.ts"])).toMatchObject({
      domains: ["policy"],
      product: false,
    });
    expect(select([".github/workflows/ci.yml"])).toEqual({
      domains: ["policy"],
      product: true,
      reason:
        ".github/workflows/ci.yml: CI workflows, scripts and actions (1 of 1 files)",
      files: undefined,
    });
    expect(() => select([])).toThrow("no changed paths to select by");
  });

  test("prints the plan lines ci-plan.sh reads, and fails on a list it cannot read", async () => {
    const root = await mkdtemp(join(tmpdir(), "select-observe-select-"));
    try {
      await writeFile(join(root, "paths"), ".github/workflows/ci.yml\0");
      const run = (...args: string[]) =>
        Bun.spawnSync(["bun", script, "select", ...args], {
          stderr: "pipe",
          stdout: "pipe",
        });
      const ok = run(join(root, "paths"));
      expect(ok.exitCode).toBe(0);
      const owned = assign(suiteFiles(repo), readJobs(declaration));
      expect(ok.stdout.toString()).toBe(
        `domains=${JSON.stringify([...owned.keys()])}\nproduct=true\n`,
      );
      expect(ok.stderr.toString()).toContain(
        "domains: .github/workflows/ci.yml: CI workflows, scripts and actions",
      );
      for (const bad of [[join(root, "missing")], [], ["a", "b"]]) {
        const failed = run(...bad);
        expect(failed.exitCode).not.toBe(0);
        expect(failed.stdout.toString()).toBe("");
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);
});

/**
 * The calls by which a test file lists a directory tree rather than import
 * what it reads: git ls-files, readdir with `recursive` or a walk of its own
 * (a readdir and an isDirectory test), a glob scan, and suiteFiles, which
 * lists the checkout's test files.
 */
function listsTree(text: string): string[] {
  const code = text.replace(/^\s*\/\/.*$/gm, "");
  const recursive = /\breaddir(?:Sync)?\([^)]*\brecursive\s*:\s*true/;
  return [
    /["'`]ls-files["'`]|\bgit\s+ls-files\b/.test(code) && "git ls-files",
    recursive.test(code) && "readdir recursive",
    !recursive.test(code) &&
      /\breaddir(?:Sync)?\(/.test(code) &&
      /\.isDirectory\(\)/.test(code) &&
      "readdir walk",
    /\bnew\s+(?:Bun\.)?Glob\(/.test(code) &&
      /\.scan(?:Sync)?\(/.test(code) &&
      "glob scan",
    /(?<![\w"'`])globSync\(|\bfs\.glob\(/.test(code) && "globSync",
    /\bsuiteFiles\(/.test(code) && "suiteFiles",
  ].filter((kind): kind is string => typeof kind === "string");
}

/**
 * The files that list the tree and that neither `reads_tree` names nor the
 * policy domain owns, nor `notTheCheckout` exempts.
 */
function unlistedTreeReaders(input: {
  domains: Map<string, string[]>;
  text: (file: string) => string;
  readers: string[];
  notTheCheckout: Record<string, string>;
}): string[] {
  const { domains, text, readers, notTheCheckout } = input;
  return [...domains]
    .filter(([domain]) => domain !== "policy")
    .flatMap(([, files]) => files)
    .filter((file) => listsTree(text(file)).length > 0)
    .filter((file) => !readers.some((prefix) => file.startsWith(prefix)))
    .filter((file) => !(file in notTheCheckout))
    .sort();
}

// Test files whose tree listing reads only a directory they make themselves
// (a temporary repository, workspace or home), never the checkout: a changed
// path cannot reach what they list, so `reads_tree` does not name them.
const NOT_THE_CHECKOUT: Record<string, string> = {
  "apps/worker/src/capture-submodules.test.ts":
    "git ls-tree and ls-files in the temporary repositories it captures and restores",
  "apps/worker/src/checkpoint-remote-base.test.ts":
    "git ls-files in the temporary repositories it captures and restores",
  "apps/worker/src/checkpoint-restore.test.ts":
    "git ls-files in the repositories it restores into",
  "apps/worker/src/contents-on-demand.test.ts":
    "git ls-files in the temporary workspaces it clones and restores",
  "apps/worker/src/conversation/topic-sessions.test.ts":
    "readdir of its own topic root; isDirectory is about what the code made",
  "apps/worker/src/conversation/turn-runner.integration.test.ts":
    "walks the temporary folders its engine writes under",
  "apps/worker/src/extension-bundles.test.ts":
    "lists the temporary workspace and home it installs bundles into",
  "apps/worker/src/instruction-files.test.ts":
    "git ls-files in the temporary repository it builds",
  "apps/worker/src/package-managers.test.ts":
    "readdir of its own temporary workspace and home",
  "apps/worker/src/session-checkpoints-light.test.ts":
    "readdir and git ls-files in its own temporary workspaces",
  "apps/worker/src/session-checkpoints-scenes.test.ts":
    "lists the temporary workspaces its random scenes make and restore",
  "apps/worker/src/session-checkpoints.test.ts":
    "readdir of its own temporary workspace",
  "apps/worker/src/turn-files.test.ts":
    "lists the temporary directory it lays a turn's files out in",
  "apps/worker/src/workspace-capture.test.ts":
    "git ls-files in the temporary repository it captures",
  "apps/worker/src/workspace.test.ts":
    "adds up the files of the temporary workspace it prepares",
  "packages/adapters/forge/github/src/push-secrets.test.ts":
    "names git ls-files to fail it, in the temporary repository it pushes from",
  "packages/adapters/runtimes/claude/src/engine-memory.integration.test.ts":
    "lists the transcript directory of its own temporary engine home",
  "packages/adapters/runtimes/claude/src/judged-groups.integration.test.ts":
    "names git ls-files in the shell lines it has judged, in its own temporary workspace",
  "tests/checkpoint-pins.test.ts":
    "lists the objects it wrote to its own temporary directory",
  "tests/conversation-runtime-flow.test.ts":
    "walks the temporary root its runtime writes under",
  "tests/package-routes.test.ts":
    "walks the temporary root its package managers install under",
  "tests/prepare-xfs.test.ts": "walks the temporary root it prepares",
  "tests/release-pr.test.ts":
    "git ls-files in a clone of the temporary repository it releases from",
};

/**
 * What keeps NOT_THE_CHECKOUT from growing where a reviewer does not see it:
 * one object literal whose entries are each a file and a reason, read only by
 * Object.keys and by the one guard call that passes it as it is. The other
 * call, `offenders`, passes on what its tests give it for domains of their
 * own, which hold no suite file.
 */
function exemptionFaults(text: string): string[] {
  const source = ts.createSourceFile(
    "select-observe.test.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const at = (node: ts.Node) =>
    `line ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const name = "NOT_THE_CHECKOUT";
  const declarations: ts.VariableDeclaration[] = [];
  const uses: ts.Identifier[] = [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name)
      declarations.push(node);
    else if (
      ts.isIdentifier(node) &&
      node.text === name &&
      !ts.isVariableDeclaration(node.parent)
    )
      uses.push(node);
    else if (
      ts.isCallExpression(node) &&
      node.expression.getText() === "unlistedTreeReaders"
    )
      calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const faults: string[] = [];
  const [declaration] = declarations;
  if (declarations.length !== 1 || !declaration)
    return [`${declarations.length} declarations of ${name}`];
  const list = declaration.initializer;
  if (!list || !ts.isObjectLiteralExpression(list)) {
    faults.push(`${at(declaration)}: ${name} is not an object literal`);
  } else {
    for (const entry of list.properties) {
      if (
        !ts.isPropertyAssignment(entry) ||
        !ts.isStringLiteral(entry.name) ||
        !ts.isStringLiteralLike(entry.initializer) ||
        entry.initializer.text.trim() === ""
      )
        faults.push(`${at(entry)}: an entry is not a file with its reason`);
    }
  }
  const passed = new Set<ts.Node>();
  let guards = 0;
  let passedOn = 0;
  for (const call of calls) {
    const [input] = call.arguments;
    const given =
      input && ts.isObjectLiteralExpression(input)
        ? input.properties.find((p) => p.name?.getText() === "notTheCheckout")
        : undefined;
    if (
      !input ||
      !ts.isObjectLiteralExpression(input) ||
      input.properties.some(ts.isSpreadAssignment)
    ) {
      faults.push(`${at(call)}: its input is not an object literal of its own`);
    } else if (
      given &&
      ts.isPropertyAssignment(given) &&
      ts.isIdentifier(given.initializer) &&
      given.initializer.text === name
    ) {
      guards++;
      passed.add(given.initializer);
    } else if (given && ts.isShorthandPropertyAssignment(given)) {
      passedOn++;
    } else {
      faults.push(`${at(call)}: it is not given ${name} as it is`);
    }
  }
  if (guards !== 1 || passedOn !== 1)
    faults.push(
      `${guards} guard calls and ${passedOn} calls that pass a list on`,
    );
  for (const use of uses) {
    const keys =
      ts.isCallExpression(use.parent) &&
      use.parent.expression.getText() === "Object.keys";
    if (!keys && !passed.has(use))
      faults.push(`${at(use)}: ${name} is read other than as the guard's list`);
  }
  return faults;
}

describe("reads_tree", () => {
  const domains = new Map([
    ["worker", ["tests/lists.test.ts", "tests/imports.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const listing = [
    'Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });',
    "await readdir(root, { recursive: true });",
    "for (const e of readdirSync(dir)) if (e.isDirectory()) walk(e);",
    'for (const f of new Bun.Glob("**/*.ts").scanSync(root)) read(f);',
    'globSync("**/*.ts", { cwd: root });',
    "for (const file of suiteFiles(root)) read(file);",
  ];
  const offenders = (
    body: string,
    readers: string[] = [],
    notTheCheckout: Record<string, string> = {},
  ) =>
    unlistedTreeReaders({
      domains,
      text: (file) =>
        file === "tests/imports.test.ts" ? 'import { x } from "./x";' : body,
      readers,
      notTheCheckout,
    });

  test("a test file that lists the tree, with no place in reads_tree, is named", () => {
    for (const body of listing) {
      expect(listsTree(body)).toHaveLength(1);
      expect(offenders(body)).toEqual(["tests/lists.test.ts"]);
    }
  });

  test("reads_tree, the policy domain or a listed own directory takes it; a glob match, a tool named Glob or a comment lists nothing", () => {
    for (const body of listing) {
      expect(offenders(body, ["tests/lists."])).toEqual([]);
      expect(
        offenders(body, [], { "tests/lists.test.ts": "its own directory" }),
      ).toEqual([]);
    }
    for (const body of [
      'expect(new Bun.Glob("v*").match("ui-v0.1.0")).toBe(false);',
      'tools: ["Read", "Glob", "Grep"],',
      "// lists every *.sh with git ls-files",
      "readdirSync(dir).length;",
    ]) {
      expect(listsTree(body)).toEqual([]);
    }
  });

  test("every suite file that lists the tree is in reads_tree or the policy domain, or lists only its own directory", () => {
    const owned = assign(suiteFiles(repo), readJobs(declaration));
    const text = (file: string) => readFileSync(join(repo, file), "utf8");
    expect(
      unlistedTreeReaders({
        domains: owned,
        text,
        readers: treeReaders(declaration),
        notTheCheckout: NOT_THE_CHECKOUT,
      }),
    ).toEqual([]);
    // An entry that no longer lists anything, or moved into reads_tree or
    // policy, goes: the list holds only what the rule would name.
    const policy = owned.get("policy") ?? [];
    const readers = treeReaders(declaration);
    for (const file of Object.keys(NOT_THE_CHECKOUT)) {
      expect([...owned.values()].flat()).toContain(file);
      expect(listsTree(text(file)).length).toBeGreaterThan(0);
      expect(policy).not.toContain(file);
      expect(readers.some((prefix) => file.startsWith(prefix))).toBe(false);
    }
  });

  test("an exemption is a file and its reason in the one literal list, which the guard takes as it is", () => {
    const guarded = [
      "const NOT_THE_CHECKOUT: Record<string, string> = {",
      '  "tests/a.test.ts":',
      '    "lists its own temporary directory",',
      "};",
      "const offenders = (notTheCheckout: Record<string, string>) =>",
      "  unlistedTreeReaders({ domains, text, readers: [], notTheCheckout });",
      "unlistedTreeReaders({",
      "  domains: owned,",
      "  text,",
      "  readers: treeReaders(declaration),",
      "  notTheCheckout: NOT_THE_CHECKOUT,",
      "});",
      "for (const file of Object.keys(NOT_THE_CHECKOUT)) file;",
    ].join("\n");
    expect(exemptionFaults(guarded)).toEqual([]);
    const call = "notTheCheckout: NOT_THE_CHECKOUT,";
    for (const [how, changed] of [
      // An entry with no reason, or a blank one.
      ["no reason", guarded.replace("lists its own temporary directory", "")],
      [
        "blank reason",
        guarded.replace("lists its own temporary directory", " "),
      ],
      [
        "an entry by a name it computes",
        guarded.replace('"tests/a.test.ts":', "[file]:"),
      ],
      [
        "entries spread in",
        guarded.replace(
          '  "tests/a.test.ts":',
          '  ...more,\n  "tests/a.test.ts":',
        ),
      ],
      [
        "a list read from a file",
        guarded.replace(
          /= \{[\s\S]*?\};/,
          '= JSON.parse(readFileSync("exempt.json", "utf8"));',
        ),
      ],
      // The guard handed more than the list.
      [
        "a spread at the call",
        guarded.replace(
          call,
          'notTheCheckout: { ...NOT_THE_CHECKOUT, "tests/b.test.ts": "" },',
        ),
      ],
      [
        "a computed list at the call",
        guarded.replace(
          call,
          'notTheCheckout: Object.fromEntries(files.map((f) => [f, "x"])),',
        ),
      ],
      [
        "a list read from a file at the call",
        guarded.replace(
          call,
          'notTheCheckout: JSON.parse(readFileSync("exempt.json", "utf8")),',
        ),
      ],
      ["the input spread over", guarded.replace(call, `${call}\n  ...extra,`)],
      [
        "the list grown after it is made",
        `${guarded}\nNOT_THE_CHECKOUT["tests/b.test.ts"] = "x";`,
      ],
      [
        "the list grown by Object.assign",
        `${guarded}\nObject.assign(NOT_THE_CHECKOUT, more);`,
      ],
      [
        "a second guard call",
        `${guarded}\nunlistedTreeReaders({ domains: owned, notTheCheckout: NOT_THE_CHECKOUT });`,
      ],
    ] as const) {
      expect([how, exemptionFaults(changed).length > 0]).toEqual([how, true]);
    }
    expect(exemptionFaults(readFileSync(import.meta.path, "utf8"))).toEqual([]);
  });
});

describe("paths a test file names from its own place", () => {
  const options = { rootStrings: true, precision: "file" } as const;
  const owned = assign(suiteFiles(repo), readJobs(declaration));
  /** The files changedList picks among `files` for one changed path. */
  const picks = (files: string[], path: string) => {
    expect(existsSync(join(repo, path))).toBe(true);
    return changedList({
      cwd: repo,
      declaration,
      domains: new Map([["any", files]]),
      changed: [path],
    }).files;
  };

  // #3642 B1: the test failed on this fixture with sessions not selected.
  test("a change to a fixture a test joins onto import.meta.dir selects that test's domain", () => {
    const fixture =
      "packages/db/src/sessions/__fixtures__/proc-net/fib_trie.one-network.txt";
    const reader = "packages/db/src/sessions/database-server-addresses.test.ts";
    expect(owned.get("sessions")).toContain(reader);
    expect(picks([reader], fixture)).toEqual([reader]);
    expect(
      selectByReach({
        cwd: repo,
        declaration,
        domains: owned,
        changed: [fixture],
      }).domains,
    ).toContain("sessions");
  }, 120_000);

  test("a change to a module a test names by new URL(…, import.meta.url) selects that test", () => {
    const reader = "apps/egress-proxy/src/proxy-queue.test.ts";
    expect(readFileSync(join(repo, reader), "utf8")).toContain(
      'new URL("./testing/flood-peers.ts", import.meta.url)',
    );
    expect(
      picks([reader], "apps/egress-proxy/src/testing/flood-peers.ts"),
    ).toEqual([reader]);
  });

  // The paths both name through import.meta.dir, one by one.
  test.each([
    ["tests/checkpoint-pins.test.ts", "scripts/lib/checkpoint-pins-cli.ts"],
    ["tests/checkpoint-pins.test.ts", "scripts/verify-restore.sh"],
    [
      "tests/checkpoint-pins.test.ts",
      "apps/control-host/src/api/catalog-config.ts",
    ],
    ["tests/prepare-xfs.test.ts", "scripts/prepare-xfs.sh"],
    ["tests/prepare-xfs.test.ts", "tests/fixtures/prepare-xfs-bin/mount"],
  ])("%s runs for a change to %s", (reader, path) => {
    expect(picks([reader], path)).toEqual([reader]);
  });

  /**
   * The repository paths a test's text names by a literal joined onto its
   * own place, read without ownPaths: join or resolve onto import.meta.dir,
   * `${import.meta.dir}/…`, import.meta.dir + "…" and new URL("./…",
   * import.meta.url). A path that names no file reads the directory above.
   */
  function literalOwnPaths(file: string, text: string): string[] {
    const here = dirname(file);
    const pieces = [
      ...Array.from(
        text.matchAll(
          /\b(?:join|resolve)\(\s*import\.meta\.dir(?:name)?\s*,\s*((?:(["'`])[^"'`$]*\2\s*,\s*)*(["'`])[^"'`$]*\3)/g,
        ),
        ([, args = ""]) =>
          Array.from(args.matchAll(/["'`]([^"'`]*)["'`]/g), ([, p = ""]) => p),
      ),
      ...Array.from(
        text.matchAll(/`\$\{import\.meta\.dir(?:name)?\}([^`$?#]*)/g),
        ([, p = ""]) => [p],
      ),
      ...Array.from(
        text.matchAll(/import\.meta\.dir(?:name)?\s*\+\s*["']([^"'?#]*)/g),
        ([, p = ""]) => [p],
      ),
      ...Array.from(
        text.matchAll(
          /new URL\(\s*["'`](\.{1,2}\/[^"'`$?#]*)[^"'`]*["'`]\s*,\s*import\.meta\.url\s*\)/g,
        ),
        ([, p = ""]) => [p],
      ),
    ];
    return pieces.flatMap((parts) => {
      let path = normalize(join(here, ...parts)).replace(/\/$/, "");
      while (path !== "." && !existsSync(join(repo, path)))
        path = dirname(path);
      const own = path === here || here.startsWith(`${path}/`);
      return path === "." || path.startsWith("..") || own ? [] : [path];
    });
  }

  test("every path a suite test file names from its own place reaches the test, or the test runs for every change", () => {
    const always = new Set([
      ...(owned.get("policy") ?? []),
      ...[...owned.values()]
        .flat()
        .filter((file) =>
          treeReaders(declaration).some((prefix) => file.startsWith(prefix)),
        ),
    ]);
    const missed: string[] = [];
    let named = 0;
    for (const file of [...owned.values()].flat()) {
      const text = readFileSync(join(repo, file), "utf8");
      if (!text.includes("import.meta") || always.has(file)) continue;
      // A piece no literal gives: reach cannot follow it.
      for (const use of ownPaths(file, text).computed)
        missed.push(`${file}:${use}: built from pieces; put it in reads_tree`);
      const reached = reach([file], options);
      for (const path of literalOwnPaths(file, text)) {
        named++;
        const covered = reached.some(
          (entry) =>
            entry === path ||
            (entry.endsWith("/") && `${path}/`.startsWith(entry)),
        );
        if (!covered) missed.push(`${file}: ${path} selects no domain`);
      }
    }
    expect(named).toBeGreaterThan(100);
    expect(missed).toEqual([]);
  }, 60_000);
});
