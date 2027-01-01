#!/usr/bin/env bun
// Selecting integration tests by what each test file reaches. A pull request
// runs the domains that hold a file of the new list (`select`, which
// ci-plan.sh calls), and every file of each.
//
// usage:
//   select-observe.ts select <code paths, NUL-separated>      `domains=<JSON array>`,
//                                                            `product=true|false`, and
//                                                            `files=<JSON array>` when
//                                                            only those are to run

import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { GENERATED } from "../../scripts/generate-api.ts";
import {
  type AlwaysWith,
  alwaysWith,
  alwaysWithFiles,
  assign,
  readJobs,
  runAllReason,
  type Selection,
  selectDomains,
  treeReaders,
} from "./integration-jobs.ts";
import { reach } from "./reach.ts";
import { suiteFiles, TEST_FILE } from "./test-files.ts";

export type NewList = { files: string[]; reason: string; deleted: string[] };

const REACHED = "what the changed paths reach";

/**
 * The test files a change would run when each file is chosen by what it
 * reaches. Everything runs for a path runAllReason names (contracts aside,
 * which reach covers) and for one the bunfig preload reaches; the policy
 * domain and the files under `treeReaders` prefixes list the tree rather than
 * import what they check, so any change runs them. A changed path under an
 * `always_with` group's `when` runs that group's files too. A path the tree
 * no longer has cannot be followed: it runs the files of the domains the
 * declared rules give it.
 */
export function newList(input: {
  domains: Map<string, string[]>;
  changed: string[];
  exists: (path: string) => boolean;
  reachOf: (file: string) => string[];
  preload: string[];
  treeReaders: string[];
  declaration: string;
  alwaysWith?: AlwaysWith[];
}): NewList {
  const {
    domains,
    changed,
    exists,
    reachOf,
    preload,
    treeReaders,
    declaration,
    alwaysWith: groups = [],
  } = input;
  const every = [...domains.values()].flat().sort();
  const deleted = changed.filter((path) => !exists(path));
  const present = changed.filter(exists);
  for (const path of changed) {
    const reason = runAllReason(path);
    if (reason && reason !== "contracts") {
      return { files: every, reason: `${path}: ${reason}`, deleted };
    }
  }
  const touches = (reached: string[]) => {
    const paths = new Set(reached);
    const dirs = reached.filter((path) => path.endsWith("/"));
    return present.some(
      (path) => paths.has(path) || dirs.some((dir) => path.startsWith(dir)),
    );
  };
  if (touches(preload)) {
    return { files: every, reason: "a path the preload reaches", deleted };
  }
  const hit = new Set(domains.get("policy") ?? []);
  for (const file of every) {
    if (treeReaders.some((prefix) => file.startsWith(prefix))) hit.add(file);
  }
  const suite = new Set(every);
  // `domains` may be a part of the suite; "names suite files that some domain
  // runs" in tests/ci-plan.test.ts checks that every group file is in the
  // whole one.
  for (const file of alwaysWithFiles(groups, changed)) {
    if (suite.has(file)) hit.add(file);
  }
  for (const path of deleted) {
    for (const domain of selectDomains(declaration, [path]).domains) {
      for (const file of domains.get(domain) ?? []) hit.add(file);
    }
  }
  for (const file of every) {
    if (!hit.has(file) && touches(reachOf(file))) hit.add(file);
  }
  return {
    files: [...hit].sort(),
    reason: REACHED,
    deleted,
  };
}

/**
 * newList for a run's changed paths in the checkout at `cwd`, with what reach,
 * bunfig.toml's preload and the declaration's tree readers give it.
 */
export function changedList(input: {
  cwd: string;
  declaration: string;
  domains: Map<string, string[]>;
  changed: string[];
}): NewList {
  const { cwd, declaration, domains, changed } = input;
  if (changed.length === 0) {
    return {
      files: [...domains.values()].flat(),
      reason: "no changed paths were read",
      deleted: [],
    };
  }
  const options = { rootStrings: true, precision: "file" } as const;
  const preload = (
    Bun.TOML.parse(readFileSync(join(cwd, "bunfig.toml"), "utf8")) as {
      test: { preload: string[] };
    }
  ).test.preload.map((path) => normalize(path));
  return newList({
    domains,
    changed,
    // The plan job installs nothing, so the generated files are not there.
    exists: (path) => path in GENERATED || existsSync(join(cwd, path)),
    reachOf: (file) => reach([file], options),
    preload: reach(preload, options),
    treeReaders: treeReaders(declaration),
    declaration,
    alwaysWith: alwaysWith(declaration),
  });
}

/** The domains that hold a file of `list`, in declaration order. */
export function domainsOf(
  domains: Map<string, string[]>,
  list: NewList,
): string[] {
  const chosen = new Set(list.files);
  return [...domains]
    .filter(([, files]) => files.some((file) => chosen.has(file)))
    .map(([domain]) => domain);
}

// A change to product code or to what the services start from keeps its
// domains whole: that covers permissions, session isolation and secrets, which
// an import does not always lead to.
const PRODUCT_ROOT = /^(apps(?!\/docs\/)|packages|infra)\//;

/**
 * The files to run in place of the whole domains, for a change that holds no
 * product code and reaches at most half the suite (the list travels in an
 * environment variable). Undefined keeps the domains whole.
 */
export function narrowedFiles(
  changed: string[],
  list: NewList,
  every: number,
): string[] | undefined {
  const product = changed.some(
    (path) => PRODUCT_ROOT.test(path) && !TEST_FILE.test(path),
  );
  return !product && list.reason === REACHED && list.files.length <= every / 2
    ? list.files
    : undefined;
}

/**
 * What a pull request's changed code paths run: the domains that hold a file
 * of their new list, and the files where narrowedFiles gives them. e2e and the
 * guides still follow the declared rules (selectDomains), which also throw on
 * an empty list.
 */
export function selectByReach(input: {
  cwd: string;
  declaration: string;
  domains: Map<string, string[]>;
  changed: string[];
}): Selection & { files: string[] | undefined } {
  const { product } = selectDomains(input.declaration, input.changed);
  const list = changedList(input);
  const every = [...input.domains.values()].flat().length;
  const files = narrowedFiles(input.changed, list, every);
  return {
    domains: domainsOf(input.domains, list),
    product,
    reason: `${list.reason} (${list.files.length} of ${every} files${files ? ", only those run" : ""})`,
    files,
  };
}

function select(pathsFile: string) {
  const cwd = join(import.meta.dir, "..", "..");
  const declaration = readFileSync(
    join(cwd, ".github/integration-domains.yml"),
    "utf8",
  );
  const domains = assign(suiteFiles(cwd), readJobs(declaration));
  const changed = readFileSync(pathsFile, "utf8").split("\0").filter(Boolean);
  const {
    domains: chosen,
    product,
    reason,
    files,
  } = selectByReach({
    cwd,
    declaration,
    domains,
    changed,
  });
  console.error(`domains: ${reason}`);
  console.log(`domains=${JSON.stringify(chosen)}\nproduct=${product}`);
  if (files) console.log(`files=${JSON.stringify(files)}`);
}

function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === "select" && rest.length === 1) {
    // ci-plan.sh falls back to the declared rules on a failure here.
    try {
      select(rest[0] ?? "");
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
  console.error("usage: select-observe.ts select <paths, NUL-separated>");
  process.exit(2);
}

if (import.meta.main) main(process.argv.slice(2));
