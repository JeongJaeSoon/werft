import type { CanonicalBundleFile } from "../bundles/bundle-validator.ts";
import type { ScheduledCheck, SecretScanner } from "../bundles/secret-scan.ts";
import type { SkillGateFindingRecord } from "../ports/skill-repository-store.ts";
import type { SkillGateFinding } from "./skill-gate.ts";
import type { SkillGateRunner } from "./skill-gate-runner.ts";
import { storable } from "./skill-repository-listing.ts";

// The gate a version of a registered repository's skill passes before it is
// stored: the fixed rules (skill-gate.ts) and the secret scan, both run away
// from the caller's event loop. A run with no answer is never a pass.

export type RepositorySkillGate = {
  runner: SkillGateRunner;
  secrets: SecretScanner;
  /**
   * The hosts the skill's workspace lets its agents reach, with the
   * installation's own floor, read for each run.
   */
  allowedHosts: (workspaceId: string) => Promise<ReadonlySet<string>>;
  /**
   * The modules the worker image's Python imports, from the newest package
   * list a worker reported; null while none names them.
   */
  pythonModules: () => Promise<ReadonlySet<string> | null>;
};

export type RepositoryGateJudgment =
  | {
      kind: "passed";
      warnings: SkillGateFindingRecord[];
      notices: SkillGateFindingRecord[];
    }
  | { kind: "blocked"; blocks: SkillGateFindingRecord[] }
  /** The gate or the scan did not answer; `detail` is for logs. */
  | { kind: "unavailable"; detail: string };

const MAX_LISTED = 20;

/** A finding as it is stored and shown: nothing PostgreSQL refuses in it. */
const kept = (finding: SkillGateFinding): SkillGateFindingRecord => ({
  rule: finding.rule,
  paths: finding.paths.map(storable),
  samples: finding.samples.map(storable),
});

/**
 * The gate's blocks as a check's issues, by their path inside the skill: what
 * an upload's refusal and a repository skill's source row both say.
 */
export function gateBlockIssues(
  root: string,
  blocks: readonly SkillGateFindingRecord[],
): Array<{ path: string; code: string; message: string }> {
  return blocks
    .flatMap((block) =>
      block.paths.map((path) => ({
        path: path.startsWith(root) ? path.slice(root.length) : path,
        code: block.rule,
        message: "The automatic check refused this file.",
      })),
    )
    .slice(0, MAX_LISTED);
}

export async function judgeRepositoryVersion(
  gate: RepositorySkillGate,
  input: {
    workspaceId: string;
    /** The approved version the diff starts from; null when there is none. */
    before: readonly CanonicalBundleFile[] | null;
    after: readonly CanonicalBundleFile[];
    repositoryRootFiles: readonly string[];
  },
  /** Set when nobody waits on it: the push's check or the daily one. */
  scheduled?: ScheduledCheck,
): Promise<RepositoryGateJudgment> {
  const { workspaceId, ...versions } = input;
  let allowedHosts: ReadonlySet<string>;
  let pythonModules: ReadonlySet<string> | null;
  try {
    allowedHosts = await gate.allowedHosts(workspaceId);
  } catch {
    // A list that cannot be read is no pass, as a gate that does not answer.
    return { kind: "unavailable", detail: "allowed hosts unreadable" };
  }
  try {
    pythonModules = await gate.pythonModules();
  } catch {
    // Unread is not "no list": the notice would say what is not so.
    return { kind: "unavailable", detail: "image modules unreadable" };
  }
  const run = await gate.runner.run(
    { ...versions, allowedHosts, pythonModules },
    scheduled,
  );
  if (run.kind === "failed") {
    return { kind: "unavailable", detail: `gate ${run.reason}` };
  }
  const blocks = run.result.blocks.map(kept);
  // The scanner is given text and the media the gate lets in, nothing else:
  // a version with a refused file is blocked without it.
  if (run.result.blocks.some((finding) => finding.rule === "file_type")) {
    return { kind: "blocked", blocks };
  }
  const scan = await gate.secrets.scan(
    input.after.map((file) => ({ path: file.path, bytes: file.bytes })),
    scheduled,
  );
  if (scan.kind === "failed") {
    return { kind: "unavailable", detail: `secret scan ${scan.reason}` };
  }
  if (scan.findings.length > 0) {
    // The scanner's rule and the file, never the value it matched.
    const unique = (values: string[]) =>
      [...new Set(values)].slice(0, MAX_LISTED).map(storable);
    blocks.push({
      rule: "secret",
      paths: unique(scan.findings.map((finding) => finding.path)),
      samples: unique(scan.findings.map((finding) => finding.rule)),
    });
  }
  if (blocks.length > 0) return { kind: "blocked", blocks };
  return {
    kind: "passed",
    warnings: run.result.warnings.map(kept),
    notices: run.result.notices.map(kept),
  };
}
