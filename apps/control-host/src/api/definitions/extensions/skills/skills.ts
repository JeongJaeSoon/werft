import {
  agentIdParamsSchema,
  agentSkillListSchema,
  agentSkillParamsSchema,
  putSkillAttachmentRequestSchema,
  registerSkillRequestSchema,
  registerSkillResponseSchema,
  revertSkillRequestSchema,
  revertSkillResponseSchema,
  reviewSkillVersionRequestSchema,
  skillAttachmentResponseSchema,
  skillListSchema,
  skillNameParamsSchema,
  skillVersionChangeResponseSchema,
  skillVersionFilesSchema,
  skillVersionParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_SKILL_VERSION_ID,
  EXAMPLE_USER_ID,
  SKILL_MANAGERS,
} from "../../shared.ts";

const EXAMPLE_SKILL_VERSION = {
  id: EXAMPLE_SKILL_VERSION_ID,
  name: "release-notes",
  version: 2,
  digest: "9f2c4e6a8b0d1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e1a3c5b7d9f2e",
  source: "upload",
  git: null,
  size_bytes: 4608,
  has_scripts: true,
  description: "Writes release notes from the merged pull requests",
  review: "approved",
  registered_by: EXAMPLE_USER_ID,
  registered_at: "2026-11-20T09:00:00.000Z",
  reviewed_by: "5b9e2d7c-1a4f-4c3b-9e8d-7f6a5b4c3d21",
  reviewed_at: "2026-11-20T10:00:00.000Z",
  archived_at: null,
  current: true,
};

const EXAMPLE_SKILL_ATTACHMENT = {
  name: "release-notes",
  scope: "workspace",
  agent_id: null,
  attachment: {
    version_id: EXAMPLE_SKILL_VERSION_ID,
    follows: false,
    mode: "required",
  },
  receipt_id: EXAMPLE_RECEIPT_ID,
};

const SKILLS_NAME_PARAMETER = "The skill's name.";

const VERSIONS_ID_PARAMETER = "The skill version's id.";

export const skillsApi = defineApi({
  listSkills: {
    method: "get",
    path: "/v1/workspace/skills",
    tag: "Workspace settings",
    summary: "List the workspace's skills and their versions",
    description:
      "Every skill name with all its versions, oldest first, and the version and mode the workspace scope names. A bundle registered before skills shows with `version: null`. `source` is the skill's one source (`upload` or `github`); a GitHub skill carries `git`: where it syncs from, whether sync is on, whether this installation can take its push webhook (`webhook`: `ready`, `no_public_url`, or `no_secret` when the App's webhook secret is not stored; a public repository the App is not installed on (`access` `public`) takes no push and is `no_public_url`), and its last check. `pending_count` is how many of its versions wait for review. Every member of the workspace reads it.",
    auth: "session",
    success: {
      status: 200,
      schema: skillListSchema,
      description: "The skills by name.",
      example: {
        items: [
          {
            name: "release-notes",
            source: "upload",
            git: null,
            pending_count: 0,
            versions: [EXAMPLE_SKILL_VERSION],
            attachable_version_ids: [EXAMPLE_SKILL_VERSION_ID],
            workspace_attachment: null,
            agents: [{ id: EXAMPLE_AGENT_ID, name: "Release helper" }],
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  registerSkill: {
    method: "post",
    path: "/v1/workspace/skills",
    tag: "Workspace settings",
    summary: "Upload a skill as its next version",
    description: `${SKILL_MANAGERS} \`files\` is one skill directory: \`SKILL.md\` at its root and the files beside it, each as base64, up to 255 files (the stored tree adds a manifest of its own and holds at most 256). The body is at most 128 KiB for a console session of an owner and the usual 64 KiB for anyone else; past 128 KiB the server refuses it with 413 before any check. A stored tree may hold up to 8 MiB; larger trees will arrive through an upload path of their own. The platform keeps only what its checker allows, rebuilt into a tree of its own, and that tree's digest names the version. Refused with 400 \`reason_code\` \`skill_invalid\` and \`details.issues\` (each with the uploaded \`path\` and a \`code\`): a second \`SKILL.md\` (\`multiple_skills\`), an engine manifest such as \`.claude-plugin/plugin.json\` (\`engine_manifest\`), a frontmatter \`name\` other than the request's \`name\` (\`bad_frontmatter\`), \`allowed-tools\` or any key outside \`name\`, \`description\`, \`license\`, \`compatibility\`, \`metadata\`, \`disable-model-invocation\` and \`user-invocable\`, or both \`disable-model-invocation: true\` and \`user-invocable: false\`, which leave a skill no one can call (\`bad_frontmatter\`). \`metadata\` is a one-level map of one-line strings, up to 32 keys. Before anything is stored, the upload passes the security scan a registered repository's version passes, the same rules and secret scan: a file of a type it refuses (\`file_type\`), a hidden direction override (\`hidden_override\`) or a value shaped like a secret (\`secret\`) is the same 400 \`skill_invalid\`, each issue with the message \`The automatic check refused this file.\`; while other checks run, this one waits its turn inside the request, ahead of the daily repository check; a check that gives no answer (it ran out of time or failed) is 503 \`BACKEND_UNAVAILABLE\` \`gate_unavailable\`. Either way nothing is stored. Content the workspace already has under this name answers 200 with \`already_registered\` and that version, archived or not; the same content under another name, a skill from GitHub of this name, or the name the engine calls a repository skill \`<name>:<name>\` by is 409 \`ALREADY_EXISTS\` \`source_mismatch\`; the name of a GitHub skill registered by path, which was removed with its versions kept archived, is 409 \`ALREADY_EXISTS\` \`name_retired\`; a name an older multi-skill bundle holds is 409 \`ALREADY_EXISTS\`. A new version is \`pending\` until another manager reviews it, and writes a \`register_extension\` receipt.`,
    auth: "session",
    body: registerSkillRequestSchema,
    requestExample: {
      name: "release-notes",
      files: [
        {
          path: "SKILL.md",
          content_base64:
            "LS0tCm5hbWU6IHJlbGVhc2Utbm90ZXMKZGVzY3JpcHRpb246IFdyaXRlIHJlbGVhc2Ugbm90ZXMKLS0tCg==",
        },
      ],
    },
    success: {
      status: 201,
      schema: registerSkillResponseSchema,
      description:
        "201 with the new version; 200 with `already_registered` when the workspace has that content under this name.",
      example: {
        outcome: "registered",
        version: {
          ...EXAMPLE_SKILL_VERSION,
          review: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  revertSkill: {
    method: "post",
    path: "/v1/workspace/skills/{name}/revert",
    params: skillNameParamsSchema,
    parameters: { name: SKILLS_NAME_PARAMETER },
    tag: "Workspace settings",
    summary: "Make another approved version a skill's current one",
    description: `${SKILL_MANAGERS} \`version_id\` is an earlier version to go back to, or a later one to return to after that. It must be approved (400 \`version_not_approved\`) and not archived (400 \`version_archived\`). \`expected_version_id\` is the current version you read: when it no longer is, or already is the one asked for, the answer is 409 \`version_moved\` and nothing changes. An attachment that follows the skill takes the new version from each session's next turn, in running sessions too; one that names a version keeps it. The version left stays approved. A skill of a registered repository follows its repository and is refused with 400 \`repository_skill\`. Writes a \`revert_extension\` receipt with both versions.`,
    auth: "session",
    body: revertSkillRequestSchema,
    requestExample: {
      version_id: EXAMPLE_SKILL_VERSION_ID,
      expected_version_id: "2f6c1d8e-7b3a-4e59-9c04-5a1b8d7e6f30",
    },
    success: {
      status: 200,
      schema: revertSkillResponseSchema,
      description: "The version it left and the one now current.",
      example: {
        name: "release-notes",
        from: { ...EXAMPLE_SKILL_VERSION, version: 3, current: false },
        to: EXAMPLE_SKILL_VERSION,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here no revision is sent: the skill's current version is not `expected_version_id` any more. List the skills again and send the version that is current now.",
    },
    idempotent: false,
  },
  getSkillVersionFiles: {
    method: "get",
    path: "/v1/workspace/skills/versions/{id}/files",
    params: skillVersionParamsSchema,
    parameters: { id: VERSIONS_ID_PARAMETER },
    tag: "Workspace settings",
    summary:
      "Read a skill version's files and its diff from the last approved one",
    description:
      "Every file of the stored tree with its text (null for a binary file), its hash, and how it differs from the previous approved version of the name: `added`, `changed` with a unified line diff, or `unchanged`; `removed` lists what that version had and this one drops. `checks` holds the fixed-rule checks the version fails against that same version, one per rule (the ones that hold back protected-branch auto-approve); they never approve or reject. Owners read it from a signed-in console session, where they review it.",
    auth: "session",
    success: {
      status: 200,
      schema: skillVersionFilesSchema,
      description: "The files, in path order.",
      example: {
        version: {
          ...EXAMPLE_SKILL_VERSION,
          review: "pending",
          reviewed_by: null,
          reviewed_at: null,
        },
        previous_approved: null,
        files: [
          {
            path: "skills/release-notes/SKILL.md",
            executable: false,
            size_bytes: 61,
            sha256:
              "1d3f5b7a9c2e4f6a8b0d1c3e5f7a9b2d4c6e8f0a1b3d5c7e9f2a4b6c8d0e1f3a",
            text: "---\nname: release-notes\ndescription: Write release notes\n---\n",
            change: "added",
            diff: null,
          },
        ],
        removed: [],
        checks: [],
      },
    },
    errors: [401, 403, 404, 503],
  },
  reviewSkillVersion: {
    method: "post",
    path: "/v1/workspace/skills/versions/{id}/review",
    params: skillVersionParamsSchema,
    parameters: { id: VERSIONS_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Approve or reject a skill version",
    description: `${SKILL_MANAGERS} The one who registered the version may not review it while another live owner can (403 \`reason_code\` \`self_review\`); a workspace with one manager lets that person review, and the \`approve_extension\` receipt then says \`self_review: "sole_manager"\`. An archived version is not reviewed (400 \`version_archived\`). The same decision again changes nothing and answers \`receipt_id: null\`. Rejecting a version a scope attaches stays allowed, as a recall: a \`required\` attachment then refuses every session start it reaches and an \`optional\` one is left out, until the attachment is taken back. Approving a version whose number is higher than the skill's current version makes it current; rejecting the current version moves it back to the highest approved version below that is not archived, or to none; for a registered repository's skill, the highest of them that holds both a check's record and a person's approval. The receipt then records \`current\` with both version numbers. A registered repository's version is approved by any owner, the one who switched the skill on too, and only the one version of the skill waiting: the highest one a check stored since. It is approved only while its gate holds: the baseline it was measured against is still the last approved version below it, archived ones too, the repository's generation, grant and tree are the ones the check read, and GitHub still lets the repository be read; otherwise 409. Approved, it becomes the current version, whatever its number, and the receipt records the approver, the commit and the baseline. A version an upstream revert brings back becomes current again only if a person approved it over a check's pass; one an owner rejected or archived stays out. An uploaded version that waits is approved only after its tree passes the check an upload passes, run again as it is approved: what it refuses now is 400 \`skill_invalid\` with the issues an upload gets, and 503 \`BACKEND_UNAVAILABLE\` \`gate_unavailable\` when it gives no answer; the version keeps waiting. An approved upload is not checked again.`,
    auth: "session",
    body: reviewSkillVersionRequestSchema,
    requestExample: { decision: "approved" },
    success: {
      status: 200,
      schema: skillVersionChangeResponseSchema,
      description: "The version as it is now.",
      example: {
        version: EXAMPLE_SKILL_VERSION,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here no revision is sent: an approval of a registered repository's version that does not hold now (`reason_code` `baseline_changed`, `not_latest`, `repository_changed` or `repository_unreadable`). The `reason_code` explains this request. Read the repository again: `pending_version.refusal` tells whether the version waiting now can be approved, and that may be a newer version or the same one after a newer check; open the approval again to review what is waiting now.",
    },
    idempotent: false,
  },
  archiveSkillVersion: {
    method: "post",
    path: "/v1/workspace/skills/versions/{id}/archive",
    params: skillVersionParamsSchema,
    parameters: { id: VERSIONS_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Archive a skill version",
    description: `${SKILL_MANAGERS} An archived version is never attached again and is not reviewed; its tree stays, so a session that ran it can still be read. Refused with 400 while a workspace or agent scope names it (\`version_attached\`), while it is the skill's current version (\`version_current\`: make another version current first, or reject it) or sessions that have not ended run it (\`version_in_use\`, with how many as \`sessions\`), and with 403 \`self_review\` for the one who registered it while another manager can. Writes an \`archive_extension\` receipt; an archived version again answers \`receipt_id: null\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: skillVersionChangeResponseSchema,
      description: "The archived version.",
      example: {
        version: {
          ...EXAMPLE_SKILL_VERSION,
          archived_at: "2026-11-21T09:00:00.000Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  putWorkspaceSkillAttachment: {
    method: "put",
    path: "/v1/workspace/skills/{name}/attachment",
    params: skillNameParamsSchema,
    parameters: { name: SKILLS_NAME_PARAMETER },
    tag: "Workspace settings",
    summary: "Name the skill version every agent of the workspace gets",
    description: `${SKILL_MANAGERS} \`version_id\` must be a version of \`name\` (400 \`version_name_mismatch\`), approved (\`version_not_approved\`) and not archived (\`version_archived\`); \`mode: forbidden\` takes any version that is not archived, approved or not, since it only keeps the name out. \`follow: true\` (with \`required\`) instead follows the skill's current version: each turn takes the version current when it starts, so approving a higher version or changing the current one reaches running sessions from their next turn. Replaces what the scope named before: send that as \`expected_attachment\`. When it is not what the scope names now, or a request without it would replace one, the answer is 409 \`settings_changed\` and nothing changes. A session takes it from its next turn. A skill of a registered skill repository is refused in every mode (400 \`repository_skill_workspace\`): it is attached to an agent only. A skill is on (\`required\`) or kept out (\`forbidden\`): \`mode: optional\` was removed and is 400 \`skill_mode_removed\`, whose message says to send \`required\`. Writes an \`attach_extension\` receipt.`,
    auth: "session",
    body: putSkillAttachmentRequestSchema,
    requestExample: { version_id: EXAMPLE_SKILL_VERSION_ID, mode: "required" },
    success: {
      status: 200,
      schema: skillAttachmentResponseSchema,
      description: "What the workspace scope names now.",
      example: EXAMPLE_SKILL_ATTACHMENT,
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  deleteWorkspaceSkillAttachment: {
    method: "delete",
    path: "/v1/workspace/skills/{name}/attachment",
    params: skillNameParamsSchema,
    parameters: { name: SKILLS_NAME_PARAMETER },
    tag: "Workspace settings",
    summary: "Take a skill back from the workspace scope",
    description: `${SKILL_MANAGERS} Writes a \`detach_extension\` receipt; when the scope names nothing for \`name\`, nothing is written and \`receipt_id\` is null.`,
    auth: "session",
    success: {
      status: 200,
      schema: skillAttachmentResponseSchema,
      description: "The scope with nothing named.",
      example: { ...EXAMPLE_SKILL_ATTACHMENT, attachment: null },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  listAgentSkills: {
    method: "get",
    path: "/v1/agents/{id}/skills",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The skills the agent's sessions get",
    description:
      "The skills named for the agent and for the workspace, each with its scope, mode and version. Whoever manages the agent reads it, and so do the active people in its managing team and additional teams.",
    auth: "session",
    success: {
      status: 200,
      schema: agentSkillListSchema,
      description: "The skills by name and scope.",
      example: {
        items: [
          {
            name: "release-notes",
            scope: "workspace",
            mode: "required",
            follows: true,
            version: EXAMPLE_SKILL_VERSION,
            availability: "ok",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentSkillAttachment: {
    method: "put",
    path: "/v1/agents/{id}/skills/{name}",
    params: agentSkillParamsSchema,
    parameters: { name: SKILLS_NAME_PARAMETER },
    tag: "Agents",
    summary: "Name the skill version the agent gets",
    description: `The agent's managers (owners, the agent's own managers, and the team managers of its managing team and of its additional teams) signed in to the console. The version and mode rules, and what \`expected_attachment\` does, are the workspace scope's. A skill of a registered skill repository whose switch is off or whose repository was removed is refused (400 \`skill_unavailable\`, with its \`availability\`) unless the mode is \`forbidden\`. Writes an \`attach_extension\` receipt on the agent.`,
    auth: "session",
    body: putSkillAttachmentRequestSchema,
    requestExample: { version_id: EXAMPLE_SKILL_VERSION_ID, mode: "required" },
    success: {
      status: 200,
      schema: skillAttachmentResponseSchema,
      description: "What the agent scope names now.",
      example: {
        ...EXAMPLE_SKILL_ATTACHMENT,
        scope: "agent",
        agent_id: EXAMPLE_AGENT_ID,
        attachment: {
          version_id: EXAMPLE_SKILL_VERSION_ID,
          follows: false,
          mode: "required",
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  deleteAgentSkillAttachment: {
    method: "delete",
    path: "/v1/agents/{id}/skills/{name}",
    params: agentSkillParamsSchema,
    parameters: { name: SKILLS_NAME_PARAMETER },
    tag: "Agents",
    summary: "Take a skill back from the agent",
    description: `The agent's managers signed in to the console. Writes a \`detach_extension\` receipt on the agent; when it names nothing for \`name\`, nothing is written and \`receipt_id\` is null. An agent that never existed holds nothing, so an owner gets the same answer; a deleted agent is 404, as on every agent route, and one deleted while the request runs gets the answer for nothing named.`,
    auth: "session",
    success: {
      status: 200,
      schema: skillAttachmentResponseSchema,
      description: "The agent scope with nothing named.",
      example: {
        ...EXAMPLE_SKILL_ATTACHMENT,
        scope: "agent",
        agent_id: EXAMPLE_AGENT_ID,
        attachment: null,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
