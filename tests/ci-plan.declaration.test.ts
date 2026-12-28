// The declared integration domains against the real reach of their test
// files. Moved out of ci-plan.test.ts unchanged, so the worker domain can run
// these walks on a shard of their own.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import {
  assign,
  readJobs,
  selectDomains,
} from "../.github/scripts/integration-jobs.ts";
import { reach } from "../.github/scripts/reach.ts";
import { suiteFiles } from "../.github/scripts/test-files.ts";

describe("the declared rules choose a pull request's integration domains when the selection by reach fails", () => {
  const declaration = readFileSync(
    join(import.meta.dir, "../.github/integration-domains.yml"),
    "utf8",
  );

  let ownership: Map<string, string[]> | undefined;
  /** What a domain's job loads: the bunfig preload, then its test files. */
  function jobEntries(domain: string) {
    const repo = join(import.meta.dir, "..");
    ownership ??= assign(suiteFiles(repo), readJobs(declaration));
    const owned = ownership.get(domain);
    expect(owned?.length).toBeGreaterThan(0);
    // bun test loads the root bunfig's preload before every file of a job.
    const { preload } = (
      Bun.TOML.parse(readFileSync(join(repo, "bunfig.toml"), "utf8")) as {
        test: { preload: string[] };
      }
    ).test;
    expect(preload.length).toBeGreaterThan(0);
    return [...preload.map((p) => normalize(p)), ...(owned ?? [])];
  }

  // Both guards below read a domain's package reach; it is walked once.
  const packageReach = new Map<string, string[]>();
  const reachOf = (domain: string) => {
    let reached = packageReach.get(domain);
    if (!reached) {
      reached = reach(jobEntries(domain), { rootStrings: true });
      packageReach.set(domain, reached);
    }
    return reached;
  };

  // The domains each path selects; the domains share most of their paths, and
  // each selection parses the declaration again.
  const selectedByPath = new Map<string, string[]>();
  const selects = (path: string) => {
    let domains = selectedByPath.get(path);
    if (!domains) {
      domains = selectDomains(declaration, [path]).domains;
      selectedByPath.set(path, domains);
    }
    return domains;
  };

  test.each(readJobs(declaration).map(({ domain }) => domain))(
    "every path the %s domain's test files reach selects it",
    (domain) => {
      // Not reads: a whole top-level directory is a root a test joins paths
      // onto ("../.."), and sessions.test.ts sends "../docs" as an escape.
      const missing = reachOf(domain).filter(
        (path) =>
          !/^[^/]+\/$/.test(path) &&
          path !== "apps/docs/" &&
          !selects(path).includes(domain),
      );
      expect(missing).toEqual([]);
    },
    // What ci.yml gives a test: walking a domain takes a busy Mac over 5 s.
    15_000,
  );

  // The guard above holds the declaration to the package rule, so a file
  // graph that only narrows it cannot select less than the declaration does.
  test.each(readJobs(declaration).map(({ domain }) => domain))(
    "the file graph of the %s domain's test files reaches only paths the package rule reaches",
    (domain) => {
      const byPackage = new Set(reachOf(domain));
      const byFile = reach(jobEntries(domain), {
        rootStrings: true,
        precision: "file",
      });
      expect(byFile.length).toBeGreaterThan(0);
      expect(byFile.filter((path) => !byPackage.has(path))).toEqual([]);
    },
  );
});
