import { z } from "zod";

import {
  receiptIdSchema,
  sha256HexSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { REQUEST_BODY_MAX_BYTES } from "./session.ts";
import { registeredSkillNameSchema, skillNameSchema } from "./skill-name.ts";

// Skills a workspace registers, approves and attaches. A skill is one `SKILL.md` directory; each
// registration of new content is its next version. Every write comes from a
// signed-in console session, never an API key.

/**
 * The API server's transport cap, which Bun applies to every route alike and
 * which it receives in full even when a handler refuses unread: raising it for
 * one route would raise it for unauthenticated ones too. A stored tree may
 * still hold 8 MiB; larger uploads need a path of their own.
 */
export const SKILL_UPLOAD_BODY_MAX_BYTES = REQUEST_BODY_MAX_BYTES * 2;
/** A stored tree holds 256 files, one of them the manifest the platform adds. */
export const SKILL_UPLOAD_FILES_MAX = 255;
export const SKILL_UPLOAD_PATH_MAX = 1024;

export { registeredSkillNameSchema, skillNameSchema };
export const skillVersionIdSchema = z.uuid();
export const skillReviewSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "superseded",
]);
export const skillAttachmentModeSchema = z.enum([
  "required",
  "optional",
  "forbidden",
]);

/**
 * Whether a new session may take the skill an attachment names. Only a skill
 * of a registered repository is ever anything but `ok`: `hidden` while its
 * switch is off, `withdrawn` once its repository is removed. A new session
 * leaves such an attachment out, but a `forbidden` one still keeps the name
 * out. A session that already runs keeps the version it started with either
 * way.
 */
export const SKILL_AVAILABILITY_VALUES = ["ok", "hidden", "withdrawn"] as const;
export type SkillAvailability = (typeof SKILL_AVAILABILITY_VALUES)[number];
export const skillAvailabilitySchema = z.enum(SKILL_AVAILABILITY_VALUES);

export const skillUploadFileSchema = z
  .object({
    path: z.string().min(1).max(SKILL_UPLOAD_PATH_MAX).meta({
      description:
        "The file's path inside the skill directory, `SKILL.md` at its root.",
    }),
    content_base64: z.base64(),
    executable: z.boolean().optional(),
  })
  .strict();

export const registerSkillRequestSchema = z
  .object({
    name: skillNameSchema.meta({
      description:
        "The skill's name: its directory and its `SKILL.md` frontmatter `name`.",
    }),
    files: z.array(skillUploadFileSchema).min(1).max(SKILL_UPLOAD_FILES_MAX),
  })
  .strict();
export type RegisterSkillRequest = z.infer<typeof registerSkillRequestSchema>;

// A skill from GitHub:
// its source is fixed by its first registration, and every later version
// comes from one check that resolves the ref again through the API.

export const SKILL_SYNC_TRIGGER_VALUES = [
  // The first registration, by a person.
  "register",
  "webhook",
  "daily",
  // "지금 확인", by a person.
  "manual",
  // Turning sync back on checks once, by a person.
  "resume",
  // Turning auto-approve on checks once, by a person.
  "auto_approve",
] as const;
export const skillSyncTriggerKindSchema = z.enum(SKILL_SYNC_TRIGGER_VALUES);
export type SkillSyncTriggerKind = z.infer<typeof skillSyncTriggerKindSchema>;

export const SKILL_SYNC_RESULT_VALUES = [
  // A new `pending` version.
  "created",
  // The content is a version the skill already has.
  "unchanged",
  // The ref or the path is gone.
  "source_missing",
  // The checker refused the tree; `issues` says why.
  "rejected",
  // GitHub did not answer, refused the App, or the App connection is gone.
  "github_unavailable",
  // Sync was paused while GitHub was read; nothing was written.
  "paused",
] as const;
export const skillSyncResultSchema = z.enum(SKILL_SYNC_RESULT_VALUES);
export type SkillSyncResult = z.infer<typeof skillSyncResultSchema>;

export const gitCommitSchema = z.string().regex(/^[0-9a-f]{40}$/);
export const githubRepositoryIdSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
/** A GitHub repository's numeric id; a type only, so no client carries a schema for it. */
export type GitHubRepositoryId = number & z.core.$brand<"GitHubRepositoryId">;

export const skillSyncTriggerSchema = z
  .object({
    kind: skillSyncTriggerKindSchema,
    /** The webhook delivery (`X-GitHub-Delivery`); null for other kinds. */
    delivery_id: z.string().nullable(),
    /**
     * The person who registered, pressed, resumed or turned auto-approve on;
     * null for the sync.
     */
    user_id: userIdSchema.nullable(),
  })
  .strict();
export type SkillSyncTrigger = z.infer<typeof skillSyncTriggerSchema>;

export const skillGitVersionSchema = z
  .object({
    repository_id: githubRepositoryIdSchema,
    path: z.string(),
    ref: z.string(),
    commit: gitCommitSchema,
    trigger: skillSyncTriggerSchema,
  })
  .strict();

export const skillIssueSchema = z
  .object({ path: z.string(), code: z.string(), message: z.string() })
  .strict();

export const SKILL_AUTO_APPROVAL_REASON_VALUES = [
  // The version failed a fixed-rule check; `checks` says which.
  "checks_failed",
  // Another version was approved while the checks ran; the next check
  // judges it again.
  "baseline_changed",
] as const;
export const skillAutoApprovalReasonSchema = z.enum(
  SKILL_AUTO_APPROVAL_REASON_VALUES,
);
export type SkillAutoApprovalReason = z.infer<
  typeof skillAutoApprovalReasonSchema
>;

export const SKILL_CHECK_RULE_VALUES = [
  // A file under `scripts/`, with the execute bit or not a document, that the approved version did not run.
  "scripts_added",
  // More than 300 changed text lines, or a change too large to diff.
  "large_change",
  // An added line names a URL host no file of the approved version does.
  "new_url",
  // Control (a NUL included), zero-width, bidi or tag characters in an added line or a new path.
  "hidden_unicode",
  // An added line reads as an instruction to the agent (ignore instructions, send credentials, hide from the user).
  "instruction_like",
  // The `SKILL.md` description, which decides when the skill is used, changed.
  "description_changed",
] as const;
export const skillCheckRuleSchema = z.enum(SKILL_CHECK_RULE_VALUES);
export type SkillCheckRule = z.infer<typeof skillCheckRuleSchema>;

export const skillCheckFindingSchema = z
  .object({
    rule: skillCheckRuleSchema,
    /** Up to 20 stored-tree paths that fail it. */
    paths: z.array(z.string()),
    /**
     * Up to 20 values: the new hosts, the hidden code points (`U+200B`), the
     * matched sentence ids, or the changed line count (`too_large`).
     */
    samples: z.array(z.string()),
  })
  .strict();
export type SkillCheckFinding = z.infer<typeof skillCheckFindingSchema>;

export const skillAutoApprovalSchema = z
  .object({
    result: z.enum(["approved", "pending"]),
    /** Why it stayed `pending`; null once approved. */
    reason: skillAutoApprovalReasonSchema.nullable(),
    checks: z.array(skillCheckFindingSchema).meta({
      description:
        "The fixed-rule checks the version failed against the approved version before it; empty when it failed none or was not checked.",
    }),
  })
  .strict();

export const skillSyncCheckSchema = z
  .object({
    at: timestampSchema,
    trigger: skillSyncTriggerSchema,
    /** What the ref resolved to; null when it did not resolve. */
    commit: gitCommitSchema.nullable(),
    result: skillSyncResultSchema,
    /** The version the content is (`created`, `unchanged`); null otherwise. */
    version_id: skillVersionIdSchema.nullable(),
    issues: z.array(skillIssueSchema).meta({
      description: "Why the checker refused the tree; empty otherwise.",
    }),
    auto_approval: skillAutoApprovalSchema.nullable().meta({
      description:
        "How auto-approve judged the version this content is, while it is on: a new version (`created`) or one still `pending` (`unchanged`); null otherwise.",
    }),
  })
  .strict();
export type SkillSyncCheck = z.infer<typeof skillSyncCheckSchema>;

export const SKILL_WEBHOOK_STATE_VALUES = [
  // GitHub can call this installation, and the App's secret is stored.
  "ready",
  // The installation has no address GitHub reaches: daily checks only.
  "no_public_url",
  // The App connection has no webhook secret stored, or is gone.
  "no_secret",
] as const;
export type SkillWebhookState = (typeof SKILL_WEBHOOK_STATE_VALUES)[number];

export const SKILL_GIT_ACCESS_VALUES = [
  // The App is installed on the repository; its installation's token reads it.
  "installation",
  // A public repository the App is not installed on, read with the token of
  // another installation of the same App.
  "public",
] as const;
export type SkillGitAccess = (typeof SKILL_GIT_ACCESS_VALUES)[number];

export const skillGitSourceSchema = z
  .object({
    /** The workspace's author App connection that reads it. */
    connection_id: z.uuid(),
    /** The installation whose token reads it; with `public` access, one that does not cover it. */
    installation_id: z.number().int().positive(),
    access: z.enum(SKILL_GIT_ACCESS_VALUES),
    repository_id: githubRepositoryIdSchema,
    /** `owner/name` when it was registered; the id is what is matched. */
    repository: z.string(),
    path: z.string(),
    ref: z.string(),
    sync_enabled: z.boolean(),
    skill_repository_id: z.uuid().nullable().meta({
      description:
        "The registered skill repository whose directory this skill is; null for a skill added alone. Such a skill takes versions from its repository's checks: it has no sync, auto-approval or workspace attachment of its own.",
    }),
    webhook: z.enum(SKILL_WEBHOOK_STATE_VALUES),
    auto_approve: z
      .object({
        state: z.enum(["off", "on"]),
        /** The manager who turned it on; null while off. */
        enabled_by: userIdSchema.nullable(),
      })
      .strict()
      .meta({
        description:
          "Auto-approve: while on, the sync approves a version that passes the fixed-rule checks, with no person's review.",
      }),
    last_check: skillSyncCheckSchema.nullable(),
  })
  .strict();
export type SkillGitSource = z.infer<typeof skillGitSourceSchema>;

export const skillVersionSchema = z
  .object({
    id: skillVersionIdSchema,
    name: registeredSkillNameSchema,
    version: z.number().int().positive().nullable().meta({
      description:
        "The registration order of this name: 1, 2, … Null on a bundle registered before skills, which no new version can join.",
    }),
    digest: sha256HexSchema,
    source: z.enum(["upload", "github"]),
    /** Where a GitHub version was read; null for an upload. */
    git: skillGitVersionSchema.nullable(),
    size_bytes: z.number().int().positive(),
    has_scripts: z.boolean(),
    review: skillReviewSchema.meta({
      description:
        "`superseded`: it was still `pending` when a newer version was approved or made current, so it no longer waits for review. A manager can still approve or reject it.",
    }),
    registered_by: userIdSchema.nullable().meta({
      description:
        "Who registered it; null for a version the Git sync made (`git.trigger` says what started it).",
    }),
    registered_at: timestampSchema,
    reviewed_by: userIdSchema.nullable().meta({
      description:
        "Who reviewed it; null while `pending`, and on a version the sync approved under auto-approve. On a `superseded` version, who approved or made current the newer one; null when the sync's auto-approve did, and on one the upgrade to migration 0306 closed.",
    }),
    reviewed_at: timestampSchema.nullable(),
    archived_at: timestampSchema.nullable(),
    current: z.boolean().meta({
      description:
        "The skill's current version: what a following attachment uses in a new session.",
    }),
  })
  .strict();
export type SkillVersion = z.infer<typeof skillVersionSchema>;

export const skillWorkspaceAttachmentSchema = z
  .object({
    version_id: skillVersionIdSchema.nullable().meta({
      description:
        "The version named; for a following attachment the current version, null while there is none.",
    }),
    follows: z.boolean(),
    mode: skillAttachmentModeSchema,
  })
  .strict();

export const skillSchema = z
  .object({
    name: registeredSkillNameSchema.meta({
      description:
        "An upload's name, or a repository skill's `<source>:<name>`: the repository's source name and its `SKILL.md` name.",
    }),
    /** Fixed by the first registration: a GitHub skill takes no upload. */
    source: z.enum(["upload", "github"]),
    /** The repository, path and ref and how its sync stands; null for an upload skill. */
    git: skillGitSourceSchema.nullable(),
    /** Versions waiting for review (not archived). */
    pending_count: z.number().int().nonnegative(),
    versions: z.array(skillVersionSchema).meta({
      description: "Every version of the name, oldest first.",
    }),
    workspace_attachment: skillWorkspaceAttachmentSchema.nullable(),
  })
  .strict();
export type Skill = z.infer<typeof skillSchema>;

const gitPathSegment = /^(?!\.{1,2}$)[^/\0]+$/;
export const skillGitPathSchema = z
  .string()
  .max(SKILL_UPLOAD_PATH_MAX)
  .refine(
    (path) =>
      path === "" ||
      path.split("/").every((segment) => gitPathSegment.test(segment)),
    {
      message:
        "must be a directory in the repository without leading or trailing slashes, `.` or `..`; empty for its root",
    },
  );

export const skillGitRefSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?!\/)(?!.*\/$)(?!.*\.\.)[^\s~^:?*[\\\0]+$/);

export const registerGitHubSkillRequestSchema = z
  .object({
    name: skillNameSchema.meta({
      description:
        "The skill's name; the `SKILL.md` at `path` must carry it as its frontmatter `name`.",
    }),
    repository: z
      .string()
      .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/)
      .meta({ description: "`owner/name` on GitHub." }),
    path: skillGitPathSchema.meta({
      description:
        "The skill directory, holding `SKILL.md`; empty for the repository root.",
    }),
    ref: skillGitRefSchema.meta({
      description:
        "A branch, a tag or a 40-character commit. A commit never moves, so it is never synced.",
    }),
    connection_id: z.uuid().optional().meta({
      description:
        "The author App connection that reads it; may be left out while the workspace has one.",
    }),
  })
  .strict();
export type RegisterGitHubSkillRequest = z.infer<
  typeof registerGitHubSkillRequestSchema
>;

export const SKILL_CHECK_OUTCOME_VALUES = [
  "checked",
  "queued",
  "lease_lost",
] as const;
export type SkillCheckOutcome = (typeof SKILL_CHECK_OUTCOME_VALUES)[number];

export const putSkillSyncRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict();
export type PutSkillSyncRequest = z.infer<typeof putSkillSyncRequestSchema>;

export const skillSyncResponseSchema = z
  .object({
    name: skillNameSchema,
    git: skillGitSourceSchema,
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when sync already was in that state.",
    }),
    check: z.enum(SKILL_CHECK_OUTCOME_VALUES).nullable().meta({
      description:
        "The check this call ran, on a resume or on turning auto-approve on. `queued`: a check of the skill was running, and it runs once more when it ends. `lease_lost`: another process took the skill over before this check had written its outcome. Null when the call ran none.",
    }),
  })
  .strict();
export type SkillSyncResponse = z.infer<typeof skillSyncResponseSchema>;

export const checkSkillResponseSchema = z
  .object({
    outcome: z.enum(SKILL_CHECK_OUTCOME_VALUES).meta({
      description:
        "`queued`: a check of the skill was running, and it runs once more when it ends. `lease_lost`: another process took the skill over before this check had written its outcome; `last_check` is that process's or an earlier one.",
    }),
    last_check: skillSyncCheckSchema.nullable(),
  })
  .strict();
export type CheckSkillResponse = z.infer<typeof checkSkillResponseSchema>;

/** What GitHub is answered: the checks it starts run after the answer. */
export const githubWebhookResponseSchema = z
  .object({ accepted: z.literal(true) })
  .strict();

export const skillListSchema = z
  .object({ items: z.array(skillSchema) })
  .strict();
export type SkillList = z.infer<typeof skillListSchema>;

export const registerSkillResponseSchema = z
  .object({
    outcome: z.enum(["registered", "already_registered"]),
    version: skillVersionSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type RegisterSkillResponse = z.infer<typeof registerSkillResponseSchema>;

export const skillVersionParamsSchema = z
  .object({ id: skillVersionIdSchema })
  .strict();
export const skillNameParamsSchema = z
  .object({ name: registeredSkillNameSchema })
  .strict();
export const agentSkillParamsSchema = z
  .object({ id: z.uuid(), name: registeredSkillNameSchema })
  .strict();

export const reviewSkillVersionRequestSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    checked_at: timestampSchema.optional().meta({
      description:
        "For a registered repository's version: the pending version's checked_at the approver saw. The approval is refused with 409 repository_changed when a later check replaced it.",
    }),
  })
  .strict();
export type ReviewSkillVersionRequest = z.infer<
  typeof reviewSkillVersionRequestSchema
>;

export const skillVersionChangeResponseSchema = z
  .object({
    version: skillVersionSchema,
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when the version already was in that state.",
    }),
  })
  .strict();
export type SkillVersionChangeResponse = z.infer<
  typeof skillVersionChangeResponseSchema
>;

export const putSkillAttachmentRequestSchema = z.union([
  z
    .object({
      version_id: skillVersionIdSchema,
      mode: skillAttachmentModeSchema,
    })
    .strict(),
  z
    .object({
      follow: z.literal(true).meta({
        description:
          "Follow the skill's current version: each new session takes the one current when it starts.",
      }),
      mode: z.enum(["required", "optional"]),
    })
    .strict(),
]);
export type PutSkillAttachmentRequest = z.infer<
  typeof putSkillAttachmentRequestSchema
>;

export const skillAttachmentResponseSchema = z
  .object({
    name: registeredSkillNameSchema,
    scope: z.enum(["workspace", "agent"]),
    agent_id: z.uuid().nullable(),
    attachment: skillWorkspaceAttachmentSchema.nullable().meta({
      description:
        "The version and mode the scope now names; null once taken back.",
    }),
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when nothing was attached to take back.",
    }),
  })
  .strict();
export type SkillAttachmentResponse = z.infer<
  typeof skillAttachmentResponseSchema
>;

export const agentSkillListSchema = z
  .object({
    items: z.array(
      z
        .object({
          name: registeredSkillNameSchema,
          scope: z.enum(["workspace", "agent"]),
          mode: skillAttachmentModeSchema,
          follows: z.boolean(),
          version: skillVersionSchema.nullable().meta({
            description:
              "The version named; for a following attachment the current version, null while there is none.",
          }),
          availability: skillAvailabilitySchema.meta({
            description:
              "Anything but `ok` and a new session leaves the attachment out, even a `required` one, while a `forbidden` one still keeps the name out; it can still be taken back.",
          }),
        })
        .strict(),
    ),
  })
  .strict();
export type AgentSkillList = z.infer<typeof agentSkillListSchema>;

export const putSkillAutoApproveRequestSchema = z
  .object({
    action: z.enum(["on", "off"]).meta({
      description: "One manager turns it on or off, at once.",
    }),
  })
  .strict();
export type PutSkillAutoApproveRequest = z.infer<
  typeof putSkillAutoApproveRequestSchema
>;

export const revertSkillResponseSchema = z
  .object({
    name: registeredSkillNameSchema,
    from: skillVersionSchema,
    to: skillVersionSchema,
    receipt_id: receiptIdSchema,
  })
  .strict();
export type RevertSkillResponse = z.infer<typeof revertSkillResponseSchema>;

export const skillFileSchema = z
  .object({
    path: z.string().meta({
      description:
        "The path in the stored tree (`skills/<name>/…`), which also holds the manifest the platform adds.",
    }),
    executable: z.boolean(),
    size_bytes: z.number().int().nonnegative(),
    sha256: sha256HexSchema,
    text: z.string().nullable().meta({
      description:
        "The file as UTF-8 text; null for a binary file. A document (`.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.csv`) that is not clean UTF-8 is still text: bad bytes as U+FFFD and control characters as their visible symbols (U+2400 to U+2421), as the fixed-rule checks read it.",
    }),
    change: z.enum(["added", "changed", "unchanged"]).meta({
      description:
        "Against the previous approved version; every file is `added` when there is none.",
    }),
    diff: z.string().nullable().meta({
      description:
        "A unified line diff from the previous approved version for a text file whose content changed; null otherwise (an execute bit alone shows in `executable`), and when the change is too large to show.",
    }),
  })
  .strict();

export const skillVersionFilesSchema = z
  .object({
    version: skillVersionSchema,
    previous_approved: skillVersionSchema.nullable(),
    files: z.array(skillFileSchema).meta({
      description: "Every file of the stored tree, by path.",
    }),
    removed: z
      .array(
        z
          .object({
            path: z.string(),
            size_bytes: z.number().int().nonnegative(),
            sha256: sha256HexSchema,
          })
          .strict(),
      )
      .meta({
        description: "Files of the previous approved version this one drops.",
      }),
    checks: z.array(skillCheckFindingSchema).meta({
      description:
        "The fixed-rule checks this version fails against `previous_approved`, one per rule; empty when it fails none. Shown to the reviewer; they never approve or reject.",
    }),
  })
  .strict();
export type SkillVersionFiles = z.infer<typeof skillVersionFilesSchema>;
