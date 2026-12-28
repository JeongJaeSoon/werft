import {
  type CompanyRules,
  checkedWith,
  companyRuleName,
} from "@werft-ai/system";
import {
  fileOfRules,
  overriddenNames,
  rulesInFile,
} from "./masking-rule-file.ts";
import type {
  MaskingRuleFinder,
  MaskingRuleSet,
  MaskingRuleSetOwner,
  MaskingRuleStore,
} from "./ports/masking-rules.ts";

// A workspace's masking rules where a text is checked: the company
// repository's and the screen's together, read again once either changed.

/** Workspaces whose rules are kept read. A rule file may be 1 MiB. */
const HELD_MAX = 100;

/**
 * Runs `run` with the rules of the workspace the text belongs to beside
 * Werft's, as `checkedWith` does. Throws `SecretFilterError` when a text could
 * not be checked by either, and what reading the rules threw.
 */
export type CheckedForWorkspace = <T>(
  owner: MaskingRuleSetOwner,
  run: () => T,
  /** `pushBlockingOnly`: leaves out the rules that do not block a push. */
  options?: { pushBlockingOnly?: boolean },
) => Promise<T>;

export type CompanyMasking = {
  /** The rules in use; null for a workspace that has none of its own. */
  rulesOf(owner: MaskingRuleSetOwner): Promise<CompanyRules | null>;
  checked: CheckedForWorkspace;
};

/** The rule files in use: of two rules of one name, the repository's. */
function filesOf(set: MaskingRuleSet): string[] {
  const company = set.repository?.file?.text ?? null;
  const overridden = overriddenNames(company);
  const added = set.rules.filter(({ name }) => !overridden.has(name));
  return [
    ...(company === null || rulesInFile(company).length === 0 ? [] : [company]),
    ...(added.length === 0
      ? []
      : [
          fileOfRules(
            added.map(({ name, regex, blocksPush }) => ({
              name,
              regex,
              blocks_push: blocksPush,
            })),
          ),
        ]),
  ];
}

function rulesFrom(
  files: readonly string[],
  finder: MaskingRuleFinder,
): CompanyRules | null {
  if (files.length === 0) return null;
  return {
    names: new Set(
      files.flatMap((file) =>
        rulesInFile(file).map(({ name }) => companyRuleName(name)),
      ),
    ),
    async find(texts) {
      const byFile = await Promise.all(
        files.map((file) => finder.find(file, texts)),
      );
      if (byFile.some((found) => found.length !== texts.length)) {
        throw new Error("a rule file did not answer for every text");
      }
      return texts.map((_, at) =>
        byFile.flatMap((found) =>
          (found[at] ?? []).map((match) => ({
            ...match,
            name: companyRuleName(match.name),
          })),
        ),
      );
    },
  };
}

export function createCompanyMasking(deps: {
  store: Pick<MaskingRuleStore, "revisionOf" | "read">;
  finder: MaskingRuleFinder;
}): CompanyMasking {
  const { store, finder } = deps;
  const held = new Map<
    string,
    { revision: number; rules: CompanyRules | null }
  >();

  const rulesOf: CompanyMasking["rulesOf"] = async (owner) => {
    const now = await store.revisionOf(owner);
    if (now === null) return null;
    const { workspaceId, revision } = now;
    let known = held.get(workspaceId);
    if (known?.revision !== revision) {
      const set = await store.read(workspaceId);
      known = {
        revision: set.revision,
        rules: rulesFrom(filesOf(set), finder),
      };
    }
    // Again at the end: the one unused for longest goes first.
    held.delete(workspaceId);
    held.set(workspaceId, known);
    if (held.size > HELD_MAX) {
      const [oldest] = held.keys();
      if (oldest !== undefined) held.delete(oldest);
    }
    return known.rules;
  };

  return {
    rulesOf,
    async checked(owner, run, options = {}) {
      const rules = await rulesOf(owner);
      return checkedWith(rules && { rules, ...options }, run);
    },
  };
}
