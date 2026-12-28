import type {
  CompanyMasking,
  MaskingRuleSetOwner,
  PushScanFile,
  PushScanFinding,
  PushScanner,
  PushScanResult,
  SecretScanner,
} from "@werft-ai/platform";
import type { CompanyFound } from "@werft-ai/system";
import type { skillSecretScanner, WerftScanner } from "./secret-scan.ts";
import { failed, failureOf, newlines, piecesOf } from "./secret-scan-files.ts";

// The scans of what leaves for GitHub, and of a skill, by the workspace's own
// rules after Werft's. The rules are read here, on the serving thread: a scan
// thread has none of them.

const COMPANY_SCAN_MS = 60_000;

type RulesOf = CompanyMasking["rulesOf"];

/** Each line a rule of the workspace matched on, once by each rule. */
async function companyScan(
  rulesOf: RulesOf,
  owner: MaskingRuleSetOwner,
  files: readonly PushScanFile[],
  counts: (found: CompanyFound) => boolean,
): Promise<PushScanResult> {
  const end = performance.now() + COMPANY_SCAN_MS;
  const findings = new Map<string, PushScanFinding>();
  try {
    const rules = await rulesOf(owner);
    if (rules === null) return { kind: "scanned", findings: [] };
    for (const [at, file] of files.entries()) {
      for await (const { text, above } of piecesOf(file)) {
        if (performance.now() > end) {
          return failed("timeout", `over ${COMPANY_SCAN_MS}ms`);
        }
        const [found] = await rules.find([text]);
        if (found === undefined) {
          return failed("tool_failed", "the rules did not answer");
        }
        let line = above + 1;
        let read = 0;
        for (const match of found
          .filter(counts)
          .sort((a, b) => a.start - b.start)) {
          line += newlines(text.slice(read, match.start));
          read = match.start;
          const lastLine = line + newlines(text.slice(match.start, match.end));
          const place = `${at} ${line} ${match.name}`;
          findings.set(place, {
            at,
            rule: match.name,
            line,
            lastLine: Math.max(lastLine, findings.get(place)?.lastLine ?? 0),
            byWorkspace: true,
          });
        }
      }
    }
  } catch (error) {
    return failureOf(error);
  }
  return { kind: "scanned", findings: [...findings.values()] };
}

const both = async (
  werft: PushScanResult,
  company: () => Promise<PushScanResult>,
): Promise<PushScanResult> => {
  if (werft.kind === "failed") return werft;
  const own = await company();
  return own.kind === "failed"
    ? own
    : { kind: "scanned", findings: [...werft.findings, ...own.findings] };
};

/** A push is held back by the rules set to; a text on GitHub by all. */
export function companyPushScanner(
  scanner: WerftScanner,
  rulesOf: RulesOf,
  what: "push" | "text",
): PushScanner {
  return {
    scan: async (files, sessionId) =>
      both(await scanner.scan(files), () =>
        companyScan(
          rulesOf,
          { sessionId },
          files,
          ({ blocksPush }) => what === "text" || blocksPush,
        ),
      ),
  };
}

/** A skill is held back by the rules a push is. */
export function companySkillScanner(
  scanner: ReturnType<typeof skillSecretScanner>,
  rulesOf: RulesOf,
): SecretScanner {
  return {
    async scan(files, scheduled, workspaceId) {
      const werft = await scanner.scan(files, scheduled);
      if (werft.kind === "failed") return werft;
      const own = await companyScan(
        rulesOf,
        { workspaceId },
        files,
        ({ blocksPush }) => blocksPush,
      );
      if (own.kind === "failed") return own;
      return {
        kind: "scanned",
        findings: [
          ...werft.findings,
          ...own.findings.map(({ at, rule, line }) => ({
            rule,
            path: files[at]?.path ?? "",
            line,
          })),
        ],
      };
    },
  };
}
