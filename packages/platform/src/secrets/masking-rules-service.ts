import {
  type DeleteMaskingRuleFileResponse,
  type DeleteMaskingRuleResponse,
  type MaskingRepository,
  type MaskingRule,
  type MaskingRuleFileIssue,
  type MaskingRuleId,
  type MaskingRuleInput,
  type MaskingRuleList,
  type MaskingRuleResponse,
  parseMaskingRuleId,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  ifMatchOf,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import { githubFailureOf, githubUnavailable } from "../github/index.ts";
import { GitHubAppCheckError } from "../github/ports/github-app-store.ts";
import {
  fileOfRules,
  overriddenNames,
  rulesInFile,
} from "./masking-rule-file.ts";
import type {
  MaskingRepositoryRecord,
  MaskingRuleReader,
  MaskingRuleRecord,
  MaskingRuleSet,
  MaskingRuleStore,
} from "./ports/masking-rules.ts";

// The masking rules a workspace adds on its settings screen, and those of its
// company repository beside them, read only. Who may change them is who may
// read them: a rule says what the company's own numbers and keys look like.

export type MaskingRuleServiceDeps = {
  authorization: AuthorizationPolicy;
  store: MaskingRuleStore;
  reader: MaskingRuleReader;
  /**
   * Reads the company repository now, and says whether it could be seen;
   * throws when that is not known.
   */
  repositorySeen: (workspaceId: string) => Promise<boolean>;
  newId?: () => string;
};

/** How often a change is judged again beside a set that moved meanwhile. */
const JUDGE_TRIES = 5;

const refused = (reasonCode: string, message: string, details = {}) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reasonCode,
    ...details,
  });

const MISMATCH = (current: number) =>
  new SessionServiceError(
    "VERSION_MISMATCH",
    "It changed since it was read; read it again",
    undefined,
    { current_version: current },
  );

const inputOf = (rule: MaskingRuleRecord): MaskingRuleInput => ({
  name: rule.name,
  regex: rule.regex,
  blocks_push: rule.blocksPush,
});

const viewOf = (
  rule: MaskingRuleRecord,
  overridden: ReadonlySet<string>,
): MaskingRule => ({
  id: rule.id,
  ...inputOf(rule),
  revision: rule.revision,
  overridden: overridden.has(rule.name),
  updated_by:
    rule.updatedBy === null
      ? null
      : {
          user_id: rule.updatedBy.userId,
          display_name: rule.updatedBy.displayName,
        },
  updated_at: rule.updatedAt.toISOString(),
});

const repositoryView = (
  repository: MaskingRepositoryRecord,
): MaskingRepository => ({
  full_name: repository.fullName,
  branch: repository.branch,
  state: repository.state,
  commit: repository.file?.commit ?? null,
  applied_at: repository.file?.appliedAt.toISOString() ?? null,
  checked_at: repository.checkedAt.toISOString(),
  issues: repository.issues,
  rules:
    repository.file === null
      ? []
      : rulesInFile(repository.file.text).map(({ names: _, ...rule }) => rule),
});

/** Who may read and change the rules: an admin, signed in to the console. */
export async function maskingRuleManager(
  authorization: AuthorizationPolicy,
  caller: Caller,
) {
  await requirePermitted(authorization, caller, "workspace.manage", {
    kind: "workspace",
    id: caller.ownerId,
  });
  const user = consoleUserOf(caller);
  if (user === null) {
    throw consoleSessionRequired(
      "Masking rules are read and changed from a signed-in console session, not with an API key",
    );
  }
  return {
    principal: caller,
    actorUserId: user.id,
    workspaceId: caller.ownerId,
  };
}

/** A rule that cannot be used, whatever stands beside it. */
export const ruleRefused = (issues: readonly MaskingRuleFileIssue[]) =>
  refused("regex_invalid", "The rule cannot be used", {
    issues: issues.map(({ message }) => message),
  });

export function createMaskingRuleService(deps: MaskingRuleServiceDeps) {
  const { authorization, store, reader } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const manager = (caller: Caller) => maskingRuleManager(authorization, caller);

  /** Refuses a rule the masking could not use, alone or beside the others. */
  async function judge(
    set: MaskingRuleSet,
    rule: MaskingRuleInput,
    replaces: MaskingRuleId | null,
  ): Promise<void> {
    const others = set.rules.filter(({ id }) => id !== replaces).map(inputOf);
    const whole = await reader.read(fileOfRules([...others, rule]));
    if (whole.kind === "rules") return;
    const alone = await reader.read(fileOfRules([rule]));
    if (alone.kind === "invalid") throw ruleRefused(alone.issues);
    throw refused(
      "rules_unusable",
      "With this rule, the workspace's rules cannot be used together",
      { issues: whole.issues.map(({ message }) => message) },
    );
  }

  /** Judges a change beside the set it is written into. */
  async function judged<R extends { outcome: string }>(
    workspaceId: string,
    rule: MaskingRuleInput,
    replaces: MaskingRuleId | null,
    write: (setRevision: number) => Promise<R>,
  ) {
    for (let tries = 0; tries < JUDGE_TRIES; tries += 1) {
      const set = await store.read(workspaceId);
      const taken = set.rules.some(
        ({ id, name }) => id !== replaces && name === rule.name,
      );
      // Told before the reader does, which would call it a rule named twice.
      if (taken) throw NAME_TAKEN();
      await judge(set, rule, replaces);
      const written = await write(set.revision);
      if (written.outcome !== "set_changed") {
        return {
          set,
          written: written as Exclude<R, { outcome: "set_changed" }>,
        };
      }
    }
    throw new SessionServiceError(
      "REVISION_CONFLICT",
      "The workspace's masking rules kept changing; send the change again",
      undefined,
      { reason_code: "rules_changing" },
    );
  }

  const overriddenIn = (set: MaskingRuleSet) =>
    overriddenNames(set.repository?.file?.text ?? null);

  return {
    async list(caller: Caller): Promise<MaskingRuleList> {
      const { workspaceId } = await manager(caller);
      const set = await store.read(workspaceId);
      const overridden = overriddenIn(set);
      return {
        revision: set.revision,
        repository:
          set.repository === null ? null : repositoryView(set.repository),
        items: set.rules.map((rule) => viewOf(rule, overridden)),
      };
    },

    async add(
      caller: Caller,
      rule: MaskingRuleInput,
    ): Promise<MaskingRuleResponse> {
      const by = await manager(caller);
      const id = parseMaskingRuleId(newId());
      if (id === null) throw new Error("a masking rule id is not a UUID");
      const receiptId = newId();
      const { set, written } = await judged(
        by.workspaceId,
        rule,
        null,
        (setRevision) => store.add({ ...by, receiptId, setRevision, id, rule }),
      );
      if (written.outcome !== "saved") throw REFUSALS[written.outcome]();
      return {
        rule: viewOf(written.rule, overriddenIn(set)),
        receipt_id: receiptId,
      };
    },

    /** Replaces the whole rule; `ifMatch` is the raw `If-Match` header. */
    async update(
      caller: Caller,
      rawId: string,
      rule: MaskingRuleInput,
      ifMatch: string | undefined,
    ): Promise<MaskingRuleResponse> {
      const by = await manager(caller);
      const id = parseMaskingRuleId(rawId);
      if (id === null) throw NOT_FOUND();
      const expected = ifMatchOf(ifMatch);
      // Before the rule is judged: one another person changed is told so,
      // whatever is wrong with this one.
      const held = (await store.read(by.workspaceId)).rules.find(
        (one) => one.id === id,
      );
      if (held === undefined) throw NOT_FOUND();
      if (held.revision !== expected) throw MISMATCH(held.revision);
      const receiptId = newId();
      const { set, written } = await judged(
        by.workspaceId,
        rule,
        id,
        (setRevision) =>
          store.update({
            ...by,
            receiptId,
            setRevision,
            id,
            ifMatch: expected,
            rule,
          }),
      );
      if (written.outcome === "mismatch") throw MISMATCH(written.current);
      if (written.outcome !== "saved") throw REFUSALS[written.outcome]();
      return {
        rule: viewOf(written.rule, overriddenIn(set)),
        receipt_id: written.changed ? receiptId : null,
      };
    },

    async remove(
      caller: Caller,
      rawId: string,
      ifMatch: string | undefined,
    ): Promise<DeleteMaskingRuleResponse> {
      const by = await manager(caller);
      const id = parseMaskingRuleId(rawId);
      if (id === null) throw NOT_FOUND();
      const receiptId = newId();
      const removed = await store.remove({
        ...by,
        receiptId,
        id,
        ifMatch: ifMatchOf(ifMatch),
      });
      if (removed.outcome === "mismatch") throw MISMATCH(removed.current);
      if (removed.outcome !== "removed") throw REFUSALS[removed.outcome]();
      return { id, deleted: true, receipt_id: receiptId };
    },

    /**
     * Deletes the rules of a company repository that can no longer be seen,
     * once GitHub has just said so again. `ifMatch` is the list's revision.
     */
    async removeFile(
      caller: Caller,
      ifMatch: string | undefined,
    ): Promise<DeleteMaskingRuleFileResponse> {
      const by = await manager(caller);
      const expected = ifMatchOf(ifMatch);
      const { repository } = await store.read(by.workspaceId);
      if (!repository?.file) throw NOT_FOUND();
      if (repository.state !== "unreachable") throw REPOSITORY_VISIBLE();
      let seen: boolean;
      try {
        seen = await deps.repositorySeen(by.workspaceId);
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw githubUnavailable(
          githubFailureOf(error),
          "GitHub did not say whether the repository can be seen, so nothing was deleted",
          new Date(),
          "github_unreachable",
        );
      }
      if (seen) throw REPOSITORY_VISIBLE();
      const receiptId = newId();
      const removed = await store.removeFile({
        ...by,
        receiptId,
        ifMatch: expected,
      });
      if (removed.outcome === "mismatch") throw MISMATCH(removed.current);
      if (removed.outcome !== "removed") throw REFUSALS[removed.outcome]();
      return { names: removed.names, receipt_id: receiptId };
    },
  };
}

const REPOSITORY_VISIBLE = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "Nothing was deleted: the repository can be seen again",
    undefined,
    { reason_code: "masking_repository_visible" },
  );

const NAME_TAKEN = () =>
  new SessionServiceError(
    "ALREADY_EXISTS",
    "The workspace already has a masking rule of this name",
    undefined,
    { reason_code: "masking_rule_name_taken" },
  );

const REFUSALS = {
  actor_inactive: ACTOR_INACTIVE,
  not_found: NOT_FOUND,
  name_taken: NAME_TAKEN,
  visible: REPOSITORY_VISIBLE,
};

export type MaskingRuleService = ReturnType<typeof createMaskingRuleService>;
