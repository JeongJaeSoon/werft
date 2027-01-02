import { z } from "zod";

import {
  agentIdSchema,
  receiptIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import {
  githubRepositoryIdSchema,
  registeredSkillNameSchema,
  SKILL_CHECK_OUTCOME_VALUES,
  skillGitRefSchema,
  skillIssueSchema,
  skillNameSchema,
  skillVersionIdSchema,
} from "./skills.ts";

// Skill repositories: a workspace registers a GitHub repository, public or
// one the workspace's App is installed on, and registering is the approval.
// Every `SKILL.md` directory in it is listed, each switched off. A manager
// switches a skill on; its content then passes the automatic gate and waits
// for a manager's approval before it becomes the current version.

export const SKILL_REPOSITORY_ACCESS_VALUES = [
  // A public repository, read with an installation of the workspace's App
  // that does not cover it.
  "public",
  // Read with the installation of the workspace's App that covers it, public
  // or private.
  "installation",
] as const;
export type SkillRepositoryAccess =
  (typeof SKILL_REPOSITORY_ACCESS_VALUES)[number];

export const SKILL_REPOSITORY_DISCOVERY_VALUES = [
  // The repository's `.claude-plugin/marketplace.json`: only the directories
  // its plugins name.
  "marketplace",
  // No marketplace file: every directory holding a `SKILL.md`.
  "folders",
] as const;
export type SkillRepositoryDiscovery =
  (typeof SKILL_REPOSITORY_DISCOVERY_VALUES)[number];

export const SKILL_REPOSITORY_TRIGGER_VALUES = [
  "register",
  "manual",
  "ref",
  // The daily pass.
  "daily",
  // A skill's switch turned on, by a person: that skill is checked.
  "enable",
  // A push the App's webhook delivered for the ref the repository follows.
  "push",
] as const;
export type SkillRepositoryTriggerKind =
  (typeof SKILL_REPOSITORY_TRIGGER_VALUES)[number];

export const SKILL_REPOSITORY_SYNC_RESULT_VALUES = [
  // The listing was read and written.
  "listed",
  "github_unavailable",
  // GitHub's rate limit refused the read: the daily pass reads it again once
  // `retry_at` has passed. The listing read before stays.
  "github_waiting",
  // The repository, or its ref, is gone, or it is no longer public.
  "source_missing",
  // Read through `installation`, the App's installation no longer covers it,
  // is suspended or lost its contents permission. Nothing of it is read.
  "access_lost",
  // Read as `public`, an installation of its App covers it now: it is not
  // read through the public path until a manager reads it with that
  // installation.
  "access_changed",
  // The tree is past what a listing reads; `issues` says which limit.
  "rejected",
  // Another account owns the repository than when it was registered. Nothing
  // of it is read until it is removed and registered again.
  "owner_changed",
] as const;
export type SkillRepositorySyncResult =
  (typeof SKILL_REPOSITORY_SYNC_RESULT_VALUES)[number];

export const SKILL_REPOSITORY_SKILL_STATUS_VALUES = [
  // Listed and switched off.
  "off",
  // The listing check refused it; `issues` says why.
  "unavailable",
  // Another skill of the workspace holds its name.
  "conflict",
  // Switched on, and not checked yet.
  "checking",
  // Switched on with a current version: an agent can be given it.
  "on",
  // Switched on, its first version waiting for a manager's approval.
  "awaiting_approval",
  // Switched on with no current version; `last_check` says why.
  "failed",
] as const;
export type SkillRepositorySkillStatus =
  (typeof SKILL_REPOSITORY_SKILL_STATUS_VALUES)[number];

export const SKILL_REPOSITORY_CHECK_RESULT_VALUES = [
  // The content passed the gate, or is a version that already had: it is the
  // skill's current version.
  "passed",
  // The gate refused the content; `blocks` says by which rules. None of it
  // is stored.
  "blocked",
  // The checker refused the tree; `issues` says why.
  "rejected",
  // The directory is gone at that commit.
  "source_missing",
  "github_unavailable",
  // The gate or the secret scan gave no answer (busy, out of time, failed).
  // That is never a pass: the next check runs them again.
  "gate_unavailable",
  // The content is a version an owner rejected or archived: it stays out.
  "withheld",
  // Another version of the skill was approved or rejected while the gate
  // ran; the next check judges again.
  "baseline_changed",
  // Another skill of the workspace took the name first; the switch is off.
  "name_conflict",
] as const;
export type SkillRepositoryCheckResult =
  (typeof SKILL_REPOSITORY_CHECK_RESULT_VALUES)[number];

/**
 * `https://github.com/<owner>/<name>`, with or without `.git` or a last
 * slash. A name of `.` or `..` is a path step, never a repository.
 */
export const SKILL_REPOSITORY_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(?!\.\.?(?:\.git)?\/?$)([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

export const registerSkillRepositoryRequestSchema = z
  .object({
    url: z.string().max(300).regex(SKILL_REPOSITORY_URL).meta({
      description:
        "The repository's address on github.com: `https://github.com/<owner>/<name>`.",
    }),
    ref: skillGitRefSchema.optional().meta({
      description:
        "A branch, a tag or a 40-character commit. Left out, the repository's default branch as it is named now.",
    }),
  })
  .strict();
export type RegisterSkillRepositoryRequest = z.infer<
  typeof registerSkillRepositoryRequestSchema
>;

export const putSkillRepositoryRefRequestSchema = z
  .object({ ref: skillGitRefSchema })
  .strict();
export type PutSkillRepositoryRefRequest = z.infer<
  typeof putSkillRepositoryRefRequestSchema
>;

export const setSkillRepositoryAccessRequestSchema = z
  .object({
    access: z.literal("installation").meta({
      description:
        "Read the repository with the installation of its App that covers it from now on.",
    }),
  })
  .strict();
export type SetSkillRepositoryAccessRequest = z.infer<
  typeof setSkillRepositoryAccessRequestSchema
>;

export const skillRepositoryParamsSchema = z.object({ id: z.uuid() }).strict();
export const skillRepositorySkillParamsSchema = z
  .object({ id: z.uuid(), skill_id: z.uuid() })
  .strict();

export const putSkillRepositorySkillSwitchRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict();
export type PutSkillRepositorySkillSwitchRequest = z.infer<
  typeof putSkillRepositorySkillSwitchRequestSchema
>;

const skillRepositoryTriggerSchema = z
  .object({
    kind: z.enum(SKILL_REPOSITORY_TRIGGER_VALUES),
    user_id: userIdSchema.nullable(),
  })
  .strict();

export const skillGateFindingSchema = z
  .object({
    rule: z.string().meta({
      description:
        "The gate rule: `file_type`, `hidden_override` or `secret` among `blocks`; `hidden_unicode`, `instruction_like`, `host_not_allowlisted`, `network_call`, `media_run` (a text has a command that runs an image, a font or another media file of the skill), `license_missing`, `license_unclassified` or `license_notice_missing` among `warnings`; `license_changed`, `binary_added`, `module_missing` (a Python script under `scripts/` imports a module the worker image does not hold) or `modules_unjudged` (the image that started last has no package list naming its modules, or a script has a string that never closes) among `notices`. A later version may name more.",
    }),
    paths: z.array(z.string()).meta({
      description:
        "Up to 20 stored-tree paths the rule matched; a `secret` one is `<path>:<line>`.",
    }),
    samples: z.array(z.string()).meta({
      description:
        "Up to 20 values of at most 200 characters: hosts, code points (`U+202E`), matched rule ids, module names. Never a matched secret.",
    }),
  })
  .strict();
export type SkillGateFindingView = z.infer<typeof skillGateFindingSchema>;

export const skillRepositorySkillCheckSchema = z
  .object({
    at: timestampSchema,
    trigger: skillRepositoryTriggerSchema,
    commit: z.string().nullable().meta({
      description: "The commit the content was read at; null when none was.",
    }),
    result: z.enum(SKILL_REPOSITORY_CHECK_RESULT_VALUES),
    version_id: skillVersionIdSchema.nullable().meta({
      description:
        "The version the content is, when it is one (`passed`, `withheld`); null otherwise.",
    }),
    issues: z.array(skillIssueSchema).meta({
      description: "Why the checker refused the tree; empty unless `rejected`.",
    }),
    blocks: z.array(skillGateFindingSchema).meta({
      description:
        "The rules that refused the content; empty unless `blocked`.",
    }),
    warnings: z.array(skillGateFindingSchema).meta({
      description:
        "What the gate found and let through, in what changed since the approved version before it.",
    }),
    notices: z.array(skillGateFindingSchema),
  })
  .strict();
export type SkillRepositorySkillCheckView = z.infer<
  typeof skillRepositorySkillCheckSchema
>;

export const skillRepositorySyncSchema = z
  .object({
    at: timestampSchema,
    trigger: skillRepositoryTriggerSchema,
    commit: z.string().nullable().meta({
      description: "The commit the ref named; null when it was not resolved.",
    }),
    result: z.enum(SKILL_REPOSITORY_SYNC_RESULT_VALUES),
    issues: z.array(skillIssueSchema).meta({
      description: "Why the listing was refused; empty otherwise.",
    }),
    // `github_waiting` only: when GitHub's rate limit resets.
    retry_at: timestampSchema.optional(),
  })
  .strict();

/** One version a notice spans from or to. */
const skillRepositoryNoticePointSchema = z
  .object({
    version_id: skillVersionIdSchema,
    version: z.number().int().positive(),
    commit: z.string().nullable().meta({
      description: "The commit the version was read at.",
    }),
  })
  .strict();

export const skillRepositoryNoticeSchema = z
  .object({
    at: timestampSchema.meta({
      description: "When the last version it spans became the current one.",
    }),
    from: skillRepositoryNoticePointSchema.meta({
      description:
        "The approved version the change is measured from. A notice not yet acknowledged keeps `from` and takes each current version as `to`; `findings` holds what the versions after `from` up to `to` brought. It is hidden while the current version is at or before `from`, and cleared when none is left. Rejecting the current version drops what it brought. An acknowledged notice gives way to the next with something to tell, starting at its `to`.",
    }),
    to: skillRepositoryNoticePointSchema,
    findings: z.array(skillGateFindingSchema).meta({
      description:
        "What changed that a manager should know, one entry per rule, merged over the versions the notice spans: `large_change`, `scripts_added`, `description_changed`, `new_url`, the gate's warnings (`hidden_unicode`, `instruction_like`, `host_not_allowlisted`, …) and notices (`license_changed`, `binary_added`). A later version may name more.",
    }),
    compare_url: z.string().nullable().meta({
      description:
        "GitHub's comparison of the two commits; null when either is unknown or they are the same.",
    }),
    acknowledged_at: timestampSchema.nullable(),
    acknowledged_by: userIdSchema.nullable(),
  })
  .strict();
export type SkillRepositoryNoticeView = z.infer<
  typeof skillRepositoryNoticeSchema
>;

/** Why approving a repository's version waiting would be refused (409). */
export const SKILL_VERSION_APPROVAL_REFUSAL_VALUES = [
  // The approved version before it is not the one its gate measured from.
  "baseline_changed",
  // It is not the one version of the skill waiting.
  "not_latest",
  // The repository's generation, the switch's grant or the tree moved since.
  "repository_changed",
  // GitHub no longer answers for the repository, or it or the skill is gone or off.
  "repository_unreadable",
] as const;

export const skillRepositoryPendingVersionSchema = z
  .object({
    version_id: skillVersionIdSchema,
    version: z.number().int().positive(),
    commit: z.string().nullable().meta({
      description: "The commit the version was read at.",
    }),
    baseline: skillRepositoryNoticePointSchema.nullable().meta({
      description:
        "The approved version its security scan measured it from; null for a first version.",
    }),
    current: skillRepositoryNoticePointSchema.nullable().meta({
      description:
        "The version agents are given now, which approving this one replaces whatever the two numbers; null when there is none.",
    }),
    compare_url: z.string().nullable().meta({
      description:
        "GitHub's comparison of the baseline's commit and this one; null when either is unknown or they are the same.",
    }),
    checked_at: timestampSchema.nullable().meta({
      description: "When the security scan passed it.",
    }),
    warnings: z.array(skillGateFindingSchema).meta({
      description:
        "What the security scan found and let through, in what changed since the baseline.",
    }),
    notices: z.array(skillGateFindingSchema).meta({
      description:
        "What changed that a manager should know before approving: `large_change`, `scripts_added`, `description_changed`, `new_url`, and the check's notices (`license_changed`, `binary_added`, `module_missing`, `modules_unjudged`). A later version may name more.",
    }),
    refusal: z.enum(SKILL_VERSION_APPROVAL_REFUSAL_VALUES).nullable().meta({
      description:
        "Why an approval would be refused now; null when it would be taken (GitHub is asked once more at approval). `baseline_changed` and `repository_changed` clear once the repository is checked again.",
    }),
  })
  .strict();
export type SkillRepositoryPendingVersionView = z.infer<
  typeof skillRepositoryPendingVersionSchema
>;

export const skillRepositoryPluginSchema = z
  .object({
    name: z.string(),
    external: z.boolean().meta({
      description:
        "Its `source` is not a path in the repository (a GitHub repository, a URL, a package): such a source is not read, and the plugin names no skill.",
    }),
    paths: z.array(z.string()).meta({
      description:
        "The skill directories it names, from the repository's root, each a `path` of `skills`. Two plugins that name one path name one skill.",
    }),
  })
  .strict();
export type SkillRepositoryPluginView = z.infer<
  typeof skillRepositoryPluginSchema
>;

/**
 * Rises when the repository is removed, registered again or pointed at
 * another ref. A write sends the one it read as `If-Match`.
 */
export const skillRepositoryGenerationSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)
  .brand<"SkillRepositoryGeneration">();
export type SkillRepositoryGeneration = z.infer<
  typeof skillRepositoryGenerationSchema
>;

/** A registered repository's row id; a type only, so no client carries a schema for it. */
export type SkillRepositoryId = string & z.core.$brand<"SkillRepositoryId">;

export const skillRepositorySchema = z
  .object({
    id: z.uuid(),
    repository_id: githubRepositoryIdSchema,
    /** `owner/name` when it was registered; the id is what is matched. */
    repository: z.string(),
    source_name: z.string().meta({
      description:
        "What its skills' names start with, `<source_name>:<name>`: the repository's name, or `<owner>-<name>` when another repository of the workspace took that first. Taken at the first registration and kept through a rename on GitHub and a removal.",
    }),
    ref: z.string(),
    generation: skillRepositoryGenerationSchema.meta({
      description:
        "Rises when the repository is removed, registered again or pointed at another ref. Send it as `If-Match` with a change, so a change made from what was read before is refused.",
    }),
    access: z.enum(SKILL_REPOSITORY_ACCESS_VALUES).meta({
      description:
        "How it is read: `public`, a public repository read with an installation of the App that does not cover it; `installation`, with the installation of the App that covers it, public or private.",
    }),
    /** The workspace's author App connection that reads it. */
    connection_id: z.uuid(),
    installation_id: z.number().int().positive().meta({
      description:
        "The installation whose token reads it: under `installation` the one that covers it, under `public` any one of the App's.",
    }),
    owner_id: z.number().int().positive().meta({
      description: "The owning GitHub account's id when it was registered.",
    }),
    license: z.string().nullable().meta({
      description:
        "The repository's license as GitHub names it (an SPDX id) at the last listing; null when GitHub names none.",
    }),
    state: z.enum(["active", "removed"]).meta({
      description:
        "`removed`: its skills are withdrawn. Registering the same repository again brings the row back.",
    }),
    last_commit: z.string().nullable().meta({
      description: "The commit of the listing shown.",
    }),
    last_sync: skillRepositorySyncSchema.nullable(),
    checking: z.boolean().meta({
      description:
        "A check holds the repository now: one still running, or one that arrived meanwhile and runs after it. `last_sync` is written while the hold lasts, before the skills are checked, so a check has ended only once this is false. A host that stopped mid-check holds it until its hold (5 minutes) passes.",
    }),
    discovery: z.enum(SKILL_REPOSITORY_DISCOVERY_VALUES).nullable().meta({
      description:
        "How the last listing found the skills: `marketplace`, the repository's `.claude-plugin/marketplace.json` and only the directories its plugins name; `folders`, every directory holding a `SKILL.md`. A check that reads no listing keeps the last one's. Null when not known: before a listing, or when a host from before this field wrote the last check.",
    }),
    plugins: z.array(skillRepositoryPluginSchema).meta({
      description:
        "The plugins the marketplace file names, in its order; empty unless `discovery` is `marketplace`.",
    }),
    skill_count: z.number().int().nonnegative().meta({
      description: "Skill directories the last listing found.",
    }),
    attention_count: z.number().int().nonnegative().meta({
      description:
        "Skills switched on that a manager should look at: an update the gate or the checker held back or a version a manager refused came back (`withheld`), or no version after a check (`failed`). Zero for a removed repository. They leave the count only when a later check clears them. Versions waiting for approval are counted with the workspace's skills (`pending_count`), not here.",
    }),
    created_by: userIdSchema,
    created_at: timestampSchema,
    removed_by: userIdSchema.nullable(),
    removed_at: timestampSchema.nullable(),
  })
  .strict();
export type SkillRepositoryView = z.infer<typeof skillRepositorySchema>;

export const skillRepositorySkillSchema = z
  .object({
    id: z.uuid(),
    path: z.string().meta({
      description:
        "The directory holding `SKILL.md`, or the path a marketplace file names, which may hold none (`missing_skill_file`); empty for the root.",
    }),
    name: skillNameSchema.nullable().meta({
      description:
        "The `SKILL.md` frontmatter `name`; null when it could not be read.",
    }),
    skill_name: registeredSkillNameSchema.nullable().meta({
      description:
        "The workspace skill's name: the one its first version took, else the one switching it on takes, `<source_name>:<name>`. Null when `name` is and no version took one.",
    }),
    description: z.string().nullable(),
    license: z.string().nullable(),
    status: z.enum(SKILL_REPOSITORY_SKILL_STATUS_VALUES),
    issues: z.array(skillIssueSchema).meta({
      description:
        "What the listing check refused, from the tree's paths, modes and sizes and from `SKILL.md`; a skill with any cannot be switched on.",
    }),
    name_owner: z.enum(["upload", "github"]).nullable().meta({
      description:
        "The source of the workspace skill that holds this name; null when none does. On a directory in the repository that switching on would move the skill to (the directory holding the name is gone from this repository) it is null too, unless this directory is the source of a skill of another name: then `github`, and the move is refused. On a gone directory that let the name go it is null.",
    }),
    name_shared: z.boolean().meta({
      description:
        "This directory is in the repository and another of its listed directories reads the same name.",
    }),
    present: z.boolean().meta({
      description: "False once the directory is gone from the repository.",
    }),
    enabled: z.boolean().meta({
      description:
        "The switch. On, the skill is checked at once and by the daily pass; its current version, once it has one, is what agents can be given.",
    }),
    current_version_id: skillVersionIdSchema.nullable().meta({
      description:
        "The skill's current version; null while it has none, and for a directory that holds no skill of the workspace.",
    }),
    notice: skillRepositoryNoticeSchema.nullable().meta({
      description:
        "Always null: a manager's approval of each version (`pending_version`) took the place of the notice. Kept for consoles that read it.",
    }),
    pending_version: skillRepositoryPendingVersionSchema.nullable().meta({
      description:
        "The one version of the skill waiting for a manager's approval, as its security scan passed it; null when none waits. Approving it (`POST /v1/workspace/skills/versions/{id}/review`) makes it the current version.",
    }),
    last_check: skillRepositorySkillCheckSchema.nullable().meta({
      description:
        "The last check of the content since the switch was last turned on; null before the first. Anything but `passed` beside a current version means the update is held back and that version stays.",
    }),
    tree_sha: z.string(),
    file_count: z.number().int().nonnegative(),
    size_bytes: z.number().int().nonnegative(),
    has_scripts: z.boolean().meta({
      description:
        "A file with an execute bit or without a document extension, as the tree names them.",
    }),
  })
  .strict();
export type SkillRepositorySkillView = z.infer<
  typeof skillRepositorySkillSchema
>;

export const skillRepositoryListSchema = z
  .object({ items: z.array(skillRepositorySchema) })
  .strict();
export type SkillRepositoryList = z.infer<typeof skillRepositoryListSchema>;

export const skillRepositoryDetailSchema = z
  .object({
    repository: skillRepositorySchema,
    skills: z.array(skillRepositorySkillSchema).meta({
      description: "Every skill directory listed, by path.",
    }),
  })
  .strict();
export type SkillRepositoryDetail = z.infer<typeof skillRepositoryDetailSchema>;

export const registerSkillRepositoryResponseSchema = skillRepositoryDetailSchema
  .extend({
    outcome: z.enum(["registered", "restored"]).meta({
      description:
        "`restored`: the repository was registered before and removed; the same row is active again, every skill switched off.",
    }),
    receipt_id: receiptIdSchema,
  })
  .strict();
export type RegisterSkillRepositoryResponse = z.infer<
  typeof registerSkillRepositoryResponseSchema
>;

export const removeSkillRepositoryResponseSchema = z
  .object({
    repository: skillRepositorySchema,
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when it already was removed.",
    }),
  })
  .strict();
export type RemoveSkillRepositoryResponse = z.infer<
  typeof removeSkillRepositoryResponseSchema
>;

export const checkSkillRepositoryResponseSchema = skillRepositoryDetailSchema
  .extend({
    outcome: z.enum(SKILL_CHECK_OUTCOME_VALUES).meta({
      description:
        "`queued`: a check of the repository was running, and the process that runs it reads once more when it ends. Should that process stop first, or fail to start that read, the queued request may be lost; checks answer `queued` until its hold (5 minutes) has passed, and one made after that, or the daily pass, reads it. `lease_lost`: another process took the repository over before this check had written everything. `running`: the check took longer than an answer waits for (20 seconds); it goes on, and what it records shows under the repository's last check. Checks that arrived meanwhile run after the answer.",
    }),
  })
  .strict();
export type CheckSkillRepositoryResponse = z.infer<
  typeof checkSkillRepositoryResponseSchema
>;

export const putSkillRepositoryRefResponseSchema = skillRepositoryDetailSchema
  .extend({
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when the repository already followed that ref.",
    }),
    check: z.enum(SKILL_CHECK_OUTCOME_VALUES).nullable().meta({
      description:
        "The check this call ran at the new ref; null when the ref did not change. `running` when it took longer than an answer waits for; it goes on. Checks that arrived meanwhile run after the answer.",
    }),
  })
  .strict();
export type PutSkillRepositoryRefResponse = z.infer<
  typeof putSkillRepositoryRefResponseSchema
>;

export const setSkillRepositoryAccessResponseSchema =
  skillRepositoryDetailSchema
    .extend({
      receipt_id: receiptIdSchema.nullable().meta({
        description:
          "Null when the repository already was read with an installation.",
      }),
      check: z.enum(SKILL_CHECK_OUTCOME_VALUES).nullable().meta({
        description:
          "The check this call ran with the installation; null when nothing changed. `running` when it took longer than an answer waits for; it goes on. Checks that arrived meanwhile run after the answer.",
      }),
    })
    .strict();
export type SetSkillRepositoryAccessResponse = z.infer<
  typeof setSkillRepositoryAccessResponseSchema
>;

export const putSkillRepositorySkillSwitchResponseSchema =
  skillRepositoryDetailSchema
    .extend({
      receipt_id: receiptIdSchema.nullable().meta({
        description: "Null when the switch already was in that state.",
      }),
      check: z.enum(SKILL_CHECK_OUTCOME_VALUES).nullable().meta({
        description:
          "The check turning the switch on ran; the skill's `last_check` holds its result. Checks that arrived for the repository meanwhile run after the answer. `queued` when another check held the repository; it runs this one after its own. `running` when it took longer than an answer waits for (20 seconds); it goes on, and `last_check` shows its result once it ends. Null when the call turned it off or changed nothing, and when the check failed after turning it on moved the skill and took it from agents: the move stands, `detached_agents` names them, and the daily check tries again.",
      }),
      detached_agents: z
        .array(
          z
            .object({
              agent_id: agentIdSchema,
              mode: z.enum(["required"]),
            })
            .strict(),
        )
        .optional()
        .meta({
          description:
            "Present only when turning this directory on moved the skill here from a directory gone from the repository and took it from agents: each agent that had the skill required. A forbidding attachment stays. Give it to them again to have them use it.",
        }),
    })
    .strict();
export type PutSkillRepositorySkillSwitchResponse = z.infer<
  typeof putSkillRepositorySkillSwitchResponseSchema
>;
const skillRepositoryUseSchema = {
  agents: z.number().int().nonnegative().meta({
    description:
      "Agents not archived with the skill attached as `required` or `optional`; `forbidden` uses nothing.",
  }),
  sessions: z.number().int().nonnegative().meta({
    description:
      "Sessions not ended (`failed`, `stopped`) that started with a version of the skill. They keep that version to their end, whatever happens to the repository.",
  }),
};

export const skillRepositoryUsageSchema = z
  .object({
    ...skillRepositoryUseSchema,
    skills: z
      .array(
        z.object({ skill_id: z.uuid(), ...skillRepositoryUseSchema }).strict(),
      )
      .meta({
        description:
          "Every listed directory, by path. The totals above count an agent or a session once, however many of the repository's skills it has.",
      }),
  })
  .strict()
  .meta({
    description:
      "Who uses the repository's skills now: what removing it, or switching a skill off, takes from them.",
  });
export type SkillRepositoryUsage = z.infer<typeof skillRepositoryUsageSchema>;
