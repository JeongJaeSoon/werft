import {
  checkSkillRepositoryResponseSchema,
  putSkillRepositoryRefRequestSchema,
  putSkillRepositoryRefResponseSchema,
  putSkillRepositorySkillSwitchRequestSchema,
  putSkillRepositorySkillSwitchResponseSchema,
  registerSkillRepositoryRequestSchema,
  registerSkillRepositoryResponseSchema,
  removeSkillRepositoryResponseSchema,
  setSkillRepositoryAccessRequestSchema,
  setSkillRepositoryAccessResponseSchema,
  skillRepositoryDetailSchema,
  skillRepositoryListSchema,
  skillRepositoryParamsSchema,
  skillRepositorySkillParamsSchema,
  skillRepositoryUsageSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../../define.ts";
import {
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_SKILL_VERSION_ID,
  EXAMPLE_USER_ID,
  SKILL_MANAGERS,
} from "../../shared.ts";

const EXAMPLE_SKILL_REPOSITORY_ID = "5b8d2f60-9c1e-4a37-b2d4-6e0f1a3c5d79";

const EXAMPLE_SKILL_REPOSITORY = {
  id: EXAMPLE_SKILL_REPOSITORY_ID,
  repository_id: 123456789,
  repository: "acme/skills",
  source_name: "skills",
  ref: "main",
  generation: 1,
  access: "public",
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  installation_id: 4242,
  owner_id: 9919,
  license: "Apache-2.0",
  state: "active",
  last_commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
  last_sync: {
    at: "2026-11-28T09:00:00.000Z",
    trigger: { kind: "register", user_id: EXAMPLE_USER_ID },
    commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
    result: "listed",
    issues: [],
  },
  checking: false,
  discovery: "marketplace",
  plugins: [
    {
      name: "release-skills",
      external: false,
      paths: ["skills/release-notes"],
    },
  ],
  skill_count: 1,
  attention_count: 0,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-11-28T09:00:00.000Z",
  removed_by: null,
  removed_at: null,
};

const EXAMPLE_SKILL_REPOSITORY_DETAIL = {
  repository: EXAMPLE_SKILL_REPOSITORY,
  skills: [
    {
      id: "0e4a7c19-3b5d-4f82-9a6c-1d2e3f4a5b6c",
      path: "skills/release-notes",
      name: "release-notes",
      skill_name: "skills:release-notes",
      description: "Drafts release notes from merged pull requests.",
      license: "Apache-2.0",
      status: "off",
      issues: [],
      name_owner: null,
      name_shared: false,
      present: true,
      enabled: false,
      current_version_id: null,
      pending_version: null,
      notice: null,
      last_check: null,
      tree_sha: "9d1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
      file_count: 3,
      size_bytes: 4096,
      has_scripts: false,
    },
  ],
};

const SKILL_REPOSITORY_LISTING =
  "The listing reads the tree of the ref's commit once. A repository with `.claude-plugin/marketplace.json` at its root lists only the skill directories its plugins name (`discovery` `marketplace`): each plugin's `source` is a path in the repository and its `skills` are paths under it, or, without `skills`, every directory `skills/*` under the source holding a `SKILL.md` file; a path two plugins name is one entry. A plugin whose source is not a path (a GitHub repository, a URL, a package) names no skill and is kept by its name with `plugins[].external` true. A named path with no `SKILL.md`, or that is no directory, is listed with `missing_skill_file`, and one through a symlink or a submodule with `unsupported_entry_kind`. A marketplace file over 64 KiB by the tree's size (`marketplace_too_large`, not fetched); one that is no regular file or sits under a `.claude-plugin` that is a symlink or a submodule, not JSON in UTF-8, without a `plugins` array, or with a plugin lacking a `name` or a `source` (`marketplace_invalid`); or a path that is absolute or holds a `..` step, a backslash or a NUL (`path_outside_repository`) refuses the whole listing, which never falls back to the folders. Without the file (no `.claude-plugin` directory, or a plain file of that name) every directory holding a `SKILL.md` is one entry (`discovery` `folders`). Of the contents only that file and the `SKILL.md` files are read, with the parser an upload meets: each entry has its `name`, `description` and `license`. What the tree alone refuses is judged before any `SKILL.md` is fetched and listed in the entry's `issues` (`status` `unavailable` while it is switched off): a symlink or a submodule (by the entry's mode), a path the checker never accepts, another `SKILL.md` below it, more than 255 files, a file over 1 MiB, more than 8 MiB together, or a `SKILL.md` over 64 KiB, which is not fetched. A name another skill of the workspace holds is `conflict`. A tree GitHub cut short, a skill directory whose path is over 1024 bytes (`path_too_long`), or more than 4 MiB of `SKILL.md` files to fetch (by the tree's sizes; one over 64 KiB is not fetched and not counted) refuse the whole listing. Skill directories, plugins and the paths plugins name are not counted.";

const SKILL_REPOSITORY_CHECK =
  "After a listing that reads (`listed`), every skill switched on is checked at that commit: its files are read, the checker an upload meets and then the automatic gate judge them, away from the API's event loop, and only content that passes is stored, as the skill's next version, waiting for an owner's approval (`pending_version`); the version the skill had stays current until then. The gate refuses a file that is neither UTF-8 text nor one of nine media types (`file_type`), tag characters and bidi overrides or isolates (`hidden_override`), and what the rules of the secret check match (`secret`, by rule and path, never the value); the rest it reports (`warnings`, `notices`). Refused content is not stored, the version the skill had stays current, and the skill's `last_check` says why: `blocked`, `rejected` (the checker's `issues`), `source_missing`, `github_unavailable`, `gate_unavailable` (the gate or the scan gave no answer, which is never a pass), `withheld` (the content is a version an owner rejected or archived), `baseline_changed` (another version was approved or rejected while the gate ran) or `name_conflict`. Content that is an earlier version a person approved over a check's pass becomes its current version again; other earlier content waits for approval again once the check passes it, unless an owner rejected or archived it. A repository whose owning account is no longer the one that registered it is not read at all (`last_sync.result` `owner_changed`): its skills keep the versions they have and take no update until it is removed and registered again. Each check asks GitHub, before any of the repository's data, whether it still reads as its `access` says. Read through `installation`, an installation of its App must still cover it, unsuspended and granted contents; else nothing is read (`access_lost`), the versions its skills have stay in use, and a version waiting cannot be approved (`repository_unreadable`). The App installed again on it moves the repository and its skills' source rows to the new installation under a new `generation`, and the check goes on with it. Read as `public`, an installation of its App that covers it now stops the check before anything is read (`access_changed`), as that installation's token would read the repository even once it turned private: an owner reads it with the installation (`POST /v1/workspace/skill-repositories/{id}/access`). A repository that follows a branch or a tag is also checked about once a day. GitHub's rate limit, at any step, fails nothing: the check stops there, the listing and the skills' checks read before stay, and `last_sync.result` is `github_waiting` with `retry_at`, when the limit resets; the daily pass, which runs every 10 minutes, reads the repository again after that, and a limit met again waits for its next reset. A reset more than a day off is not waited for: the repository is read again at the usual daily time, and `retry_at` is that time.";

const SKILL_GITHUB_WAIT =
  "Here GitHub's rate limit adds `details.retry_at`, when it resets: send the request again after it. Nothing is scheduled.";

const SKILL_REPOSITORY_IF_MATCH =
  "The repository's `generation` as last read, as a number (an entity tag's quotes are allowed). One the repository has left since (it was removed, registered again or pointed at another ref) answers `412 VERSION_MISMATCH` and nothing is written or started. A repository removed and not registered again answers `400` `repository_removed` first, whatever this says. Optional for now: a call without it is not checked against a generation. A later release requires it.";

const SKILL_REPOSITORY_MISMATCH =
  "Here `If-Match` named another `generation` than the repository's now: it was removed, registered again or pointed at another ref since it was read (`reason_code` `repository_changed`, `details.current_generation`). Read it again and send the change again.";

const SKILL_REPOSITORIES_ID_PARAMETER = "The skill repository's id.";

export const skillRepositoriesApi = defineApi({
  listSkillRepositories: {
    method: "get",
    path: "/v1/workspace/skill-repositories",
    tag: "Workspace settings",
    summary: "List the workspace's skill repositories",
    description:
      "Every GitHub repository the workspace registered for its skills, oldest first, removed ones too (`state` `removed`). Each carries the ref it follows, the commit and result of its last listing (`last_sync`) and how many skill directories that listing found. Owners read it.",
    auth: "session",
    success: {
      status: 200,
      schema: skillRepositoryListSchema,
      description: "The repositories.",
      example: { items: [EXAMPLE_SKILL_REPOSITORY] },
    },
    errors: [401, 403, 503],
  },
  registerSkillRepository: {
    method: "post",
    path: "/v1/workspace/skill-repositories",
    tag: "Workspace settings",
    summary: "Register a public GitHub repository for its skills",
    description: `${SKILL_MANAGERS} Registering is the approval: no review follows. \`url\` is \`https://github.com/<owner>/<name>\`; \`ref\` is a branch, a tag or a commit SHA, and left out it is the repository's default branch as it is named now, kept by that name. An installation of the workspace's author Apps that covers the repository, is not suspended and grants contents reads it (\`access\` \`installation\`), public or private: the oldest such App's. With none covering it, the repository must be public (GitHub's \`visibility\` \`public\`; private and internal are refused) and is read with an installation of the workspace's oldest author App that has one (\`access\` \`public\`); an installation that covers it but is suspended or lacks contents is not passed over for that path. ${SKILL_REPOSITORY_LISTING} Every skill is listed switched off, so registering makes no skill version; a skill is switched on by its own call. The repository takes a source name for good (\`source_name\`): its name, lowered with dots and underscores as hyphens, or \`<owner>-<name>\` when another repository of the workspace holds that; each of its skills is named \`<source>:<SKILL.md name>\` in the workspace and in sessions, and the engine calls a version written under that name by it too. Registering a repository that was removed brings the same row back (\`outcome\` \`restored\`), at the ref given, with every switch off. Refused with 400 \`reason_code\` \`no_installation\`, \`repository_not_reachable\` (GitHub answers no repository there that the App may read: one that is not there and a private one the App is not installed on look the same), \`repository_not_public\`, \`ref_not_found\` or \`listing_refused\` (with \`details.issues\`); a repository the workspace already follows is 409 \`ALREADY_EXISTS\` \`repository_already_registered\`, and one whose two source names other repositories of the workspace hold, removed ones too, is 409 \`ALREADY_EXISTS\` \`source_name_taken\` with \`details.holders\` naming each of them once (\`skill_repository_id\`, \`repository\`, \`source_name\`). Two source names are the same when they match after Unicode NFC, lowering, turning each run of characters other than \`a-z0-9\` into one hyphen, dropping hyphens at either end and cutting to 63; GitHub unreachable or refusing the App is 502 \`GITHUB_UNAVAILABLE\`. Writes a \`register_skill_repository\` receipt with the address, the repository's and its owner's GitHub ids, the ref, the commit and the license GitHub names.`,
    auth: "session",
    body: registerSkillRepositoryRequestSchema,
    requestExample: { url: "https://github.com/acme/skills" },
    success: {
      status: 201,
      schema: registerSkillRepositoryResponseSchema,
      description: "The repository and its listing.",
      example: {
        outcome: "registered",
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 502, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"], 502: ["GITHUB_UNAVAILABLE"] },
    errorNotes: { GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT },
    idempotent: false,
  },
  getSkillRepository: {
    method: "get",
    path: "/v1/workspace/skill-repositories/{id}",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "One skill repository and the skills it lists",
    description:
      "The repository and every skill directory its listings found, by path. A directory gone from the repository stays with `present: false`. `status` is `off`, `unavailable` (with `issues`) or `conflict` (`name_owner` is the source of the workspace skill that holds the name); `name_shared` says another listed directory, here or in another registered repository, reads the same name. Owners read it.",
    auth: "session",
    success: {
      status: 200,
      schema: skillRepositoryDetailSchema,
      description: "The repository and its skills.",
      example: EXAMPLE_SKILL_REPOSITORY_DETAIL,
    },
    errors: [401, 403, 404, 503],
  },
  removeSkillRepository: {
    method: "delete",
    path: "/v1/workspace/skill-repositories/{id}",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Remove a skill repository",
    description: `${SKILL_MANAGERS} The repository becomes \`removed\` and a check that was running writes nothing: no listing, no skill version. Its skills are withdrawn: a new session leaves them out, even where an agent requires one, and a session that runs keeps the version it started with. No row and no version is deleted: registering the same repository again brings it back, every switch off. Writes a \`remove_skill_repository\` receipt; one already removed answers \`receipt_id: null\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: removeSkillRepositoryResponseSchema,
      description: "The repository, removed.",
      example: {
        repository: {
          ...EXAMPLE_SKILL_REPOSITORY,
          state: "removed",
          removed_by: EXAMPLE_USER_ID,
          removed_at: "2026-11-29T09:00:00.000Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  checkSkillRepository: {
    method: "post",
    path: "/v1/workspace/skill-repositories/{id}/check",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Read a skill repository's listing again now",
    description: `${SKILL_MANAGERS} Resolves the ref to a commit again and reads the listing there. ${SKILL_REPOSITORY_LISTING} One listing holds a repository at a time; while it does this answers \`queued\` and the process that runs it reads once more when it ends. A read that outlasts its hold may overlap the next and writes nothing. Should the process that holds the repository stop first, or fail to start the queued read, that request may be lost; checks answer \`queued\` until its hold (5 minutes) has passed, and one made after that reads the listing. A listing that reads GitHub for longer than the request's 30 seconds answers 503 and goes on: what it read is recorded unless the repository was removed, restored or pointed elsewhere meanwhile or another check took it over, and a check queued behind it is then read. GitHub is asked whether the repository is public before any file is read and again after. \`last_sync\` records the time, who asked, the commit and the result: \`listed\`, \`source_missing\` (the ref or the repository is gone, or it is no longer public), \`rejected\` with \`issues\`, or \`github_unavailable\`. Only \`listed\` changes the skills shown. ${SKILL_REPOSITORY_CHECK} The answer is \`lease_lost\`, never \`checked\`, when another process took the repository over before this check had written everything. A removed repository is 400 \`repository_removed\`. One sent with an \`If-Match\` the repository's \`generation\` has moved past is 412 \`VERSION_MISMATCH\` and reads nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: checkSkillRepositoryResponseSchema,
      description: "The listing ran, or was queued behind one that runs.",
      example: { outcome: "checked", ...EXAMPLE_SKILL_REPOSITORY_DETAIL },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 412, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    errorNotes: { VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH },
    idempotent: false,
  },
  putSkillRepositoryRef: {
    method: "put",
    path: "/v1/workspace/skill-repositories/{id}/ref",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Point a skill repository at another ref",
    description: `${SKILL_MANAGERS} The repository must still read as its \`access\` says, asked as a check asks before the ref is resolved: read as \`public\`, still public (400 \`repository_not_public\`) and covered by no installation of its App (400 \`access_changed\`); read through \`installation\`, still covered by an installation of its App that may read it (400 \`repository_not_reachable\`); and under the account that owned it when it was registered (400 \`owner_changed\`). GitHub must then resolve \`ref\` to a commit first (400 \`ref_not_found\`; GitHub not answering is 502 \`GITHUB_UNAVAILABLE\`). The repository then follows it, a listing that was running at the old ref writes nothing, and the listing is read at the new one, with every skill switched on checked there: \`check\` says whether it ended (\`checked\`), waits behind a running one (\`queued\`) or was taken over (\`lease_lost\`). Writes an \`update_skill_repository_ref\` receipt with the ref before and after; the ref it already follows answers \`receipt_id: null\` and reads nothing. The listing starts even when the request's 30 seconds end just after the change commits; should the process stop between the two, or the deadline cut off the answer of the commit itself, \`last_sync\` is left as it was, and sending the same ref again reads nothing, so run a check. The repository may change while this call checks its ref: removed since, it answers 404; already at \`ref\`, 200 with \`receipt_id: null\`; restored or pointed elsewhere, 409 \`REVISION_CONFLICT\` (\`repository_changed\`) and nothing is written. Sent with \`If-Match\`, a \`generation\` the repository has moved past is 412 \`VERSION_MISMATCH\` instead, before GitHub is asked when it had already moved and even when the repository already follows \`ref\`, and nothing is written. An \`Idempotency-Key\` is not read: sending the call again is a new change. A removed repository is 400 \`repository_removed\`.`,
    auth: "session",
    body: putSkillRepositoryRefRequestSchema,
    requestExample: { ref: "v2" },
    success: {
      status: 200,
      schema: putSkillRepositoryRefResponseSchema,
      description: "The repository at the new ref.",
      example: {
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        repository: { ...EXAMPLE_SKILL_REPOSITORY, ref: "v2" },
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 502, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      502: ["GITHUB_UNAVAILABLE"],
    },
    errorNotes: {
      GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT,
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REVISION_CONFLICT:
        "Here no revision is sent, and only a call without `If-Match` gets this (with one, a moved repository answers 412 first): the repository was restored or pointed at another ref while this call checked its ref (`reason_code` `repository_changed`). Read it again and send the change again.",
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if its ref is still not the one wanted.",
    },
    idempotent: false,
  },
  setSkillRepositoryAccess: {
    method: "post",
    path: "/v1/workspace/skill-repositories/{id}/access",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Read a skill repository with the App installation that covers it",
    description: `${SKILL_MANAGERS} For a repository read as \`public\` whose last check found an installation of the App covering it (\`last_sync.result\` \`access_changed\`): from now on it is read with the oldest author App's installation that covers it, is not suspended and grants contents (\`access\` \`installation\`), the repository and its skills' source rows together under a new \`generation\`, and it is checked with that installation at once (\`check\`). The versions its skills have stay; content the check reads is stored only after the gate passes it, and waits for an owner's approval as any new version does. No installation of the workspace's author Apps covers it, or none of them may read it, is 400 \`repository_not_reachable\`; another account owning it than when it was registered is 400 \`owner_changed\`; GitHub not answering is 502 \`GITHUB_UNAVAILABLE\`. Writes an \`update_skill_repository_access\` receipt with the access before and after and the installation; a repository already read with an installation answers \`receipt_id: null\` and reads nothing. Restored, pointed elsewhere or read another way while this call looked its installation up, it is 409 \`REVISION_CONFLICT\` (\`repository_changed\`) and nothing is written; sent with \`If-Match\`, a \`generation\` the repository has moved past is 412 \`VERSION_MISMATCH\`. A removed repository is 400 \`repository_removed\`.`,
    auth: "session",
    body: setSkillRepositoryAccessRequestSchema,
    requestExample: { access: "installation" },
    success: {
      status: 200,
      schema: setSkillRepositoryAccessResponseSchema,
      description: "The repository, read with the installation.",
      example: {
        ...EXAMPLE_SKILL_REPOSITORY_DETAIL,
        repository: { ...EXAMPLE_SKILL_REPOSITORY, access: "installation" },
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 502, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      502: ["GITHUB_UNAVAILABLE"],
    },
    errorNotes: {
      GITHUB_UNAVAILABLE: SKILL_GITHUB_WAIT,
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REVISION_CONFLICT:
        "Here no revision is sent, and only a call without `If-Match` gets this (with one, a moved repository answers 412 first): the repository was restored, pointed at another ref or read another way while this call looked its installation up (`reason_code` `repository_changed`). Read it again and send the change again.",
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if its `access` is still not `installation`.",
    },
    idempotent: false,
  },
  putSkillRepositorySkillSwitch: {
    method: "put",
    path: "/v1/workspace/skill-repositories/{id}/skills/{skill_id}/switch",
    params: skillRepositorySkillParamsSchema,
    parameters: {
      id: SKILL_REPOSITORIES_ID_PARAMETER,
      skill_id:
        "The listed skill directory's id, as the repository's `skills` give it.",
    },
    tag: "Workspace settings",
    summary: "Switch a repository's skill on or off",
    description: `${SKILL_MANAGERS} On: the skill becomes one agents can be given: its current version if it has one, otherwise a version an owner approved over a check's pass, either an earlier one the repository goes back to or a waiting or new one that passes and is then approved. The call takes a new grant for the switch, then reads the listing again and checks this one skill: \`check\` says whether that ended (\`checked\`), waits behind a running check (\`queued\`) or was taken over (\`lease_lost\`), and the skill's \`status\` and \`last_check\` hold the result: \`on\` with a current version, \`awaiting_approval\` with none current and a version waiting for approval, \`failed\` with neither, \`checking\` before the first check has written. ${SKILL_REPOSITORY_CHECK} A check that fails leaves the switch on: the daily check and a check asked for try again. Refused with 400 \`skill_listing_refused\` (the listing's \`issues\`), \`skill_missing\` (the directory is gone from the repository) or \`repository_removed\`, and with 409 \`ALREADY_EXISTS\` \`skill_name_conflict\` when another skill of the workspace holds the name (\`details.name_owner\`): an upload, a GitHub skill added on its own, a directory of another repository, or a directory of this one not gone from it; and, when the one holding it is gone and switching this one on would move the skill here, when this directory is the source of a skill of another name. A name belongs to the first skill to have a version, so two directories of one name can both be switched on, and the later one to pass is switched off again (\`name_conflict\`). A directory gone from the repository lets go of its name: switching on another directory of the same repository under that name moves the skill there with its versions, switches the one it left off, and takes the skill from the agents it was required for (\`detached_agents\`, present only when there were any, and the receipt's \`detached\` beside \`moved_from\`); a forbidding attachment stays. Moved back, the name stays until the directory it came back to is switched on. A directory with no version yet whose \`SKILL.md\` is found to name another skill is switched off too: switch it on again under the name it shows. Off: the skill is hidden. A new session leaves it out, even where an agent requires it, and a session that runs keeps the version it started with; its versions and the agents' attachments stay, and a check that was reading it writes nothing. Switching it on again takes up where it was. A repository's skill takes no auto-approval, revert or sync setting of its own (its versions are approved through the review endpoint): those calls answer 400 \`repository_skill\`, and a workspace-wide attachment \`repository_skill_workspace\`. A manager can still reject its current version, and a rejected version stays out whatever the repository holds. Writes a \`set_skill_repository_switch\` receipt (\`action\` \`on\` or \`off\`) with the repository, the directory and its name and, on, the commit and the licenses; a switch already in that state answers \`receipt_id: null\` and checks nothing. A check that runs for longer than the request's 30 seconds answers 503 and goes on, as a listing does. One sent with an \`If-Match\` the repository's \`generation\` has moved past is 412 \`VERSION_MISMATCH\` and changes nothing, even a switch already in that state; so is turning on a directory a listing renamed after the call read it: read the listing again. An \`Idempotency-Key\` is not read.`,
    auth: "session",
    body: putSkillRepositorySkillSwitchRequestSchema,
    requestExample: { enabled: true },
    success: {
      status: 200,
      schema: putSkillRepositorySkillSwitchResponseSchema,
      description: "The repository and its skills after the change.",
      example: {
        repository: EXAMPLE_SKILL_REPOSITORY,
        skills: [
          {
            ...EXAMPLE_SKILL_REPOSITORY_DETAIL.skills[0],
            status: "on",
            name_owner: "github",
            enabled: true,
            current_version_id: EXAMPLE_SKILL_VERSION_ID,
            last_check: {
              at: "2026-11-28T09:05:00.000Z",
              trigger: { kind: "enable", user_id: EXAMPLE_USER_ID },
              commit: "4f1c2e3d5b6a7980a1b2c3d4e5f60718293a4b5c",
              result: "passed",
              version_id: EXAMPLE_SKILL_VERSION_ID,
              issues: [],
              blocks: [],
              warnings: [
                {
                  rule: "license_notice_missing",
                  paths: ["skills/release-notes/SKILL.md"],
                  samples: [],
                },
              ],
              notices: [],
            },
          },
        ],
        receipt_id: EXAMPLE_RECEIPT_ID,
        check: "checked",
      },
    },
    ifMatchSent: SKILL_REPOSITORY_IF_MATCH,
    errors: [400, 401, 403, 404, 409, 412, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"], 412: ["VERSION_MISMATCH"] },
    errorNotes: {
      VERSION_MISMATCH: SKILL_REPOSITORY_MISMATCH,
      REQUEST_TIMEOUT:
        "Here no key is read; nothing was changed, so send the request again.",
      BACKEND_UNAVAILABLE:
        "Here no key is read, and a change this call committed before the deadline stands: read the repository again, and send the change again only if the switch is still not as wanted.",
    },
    idempotent: false,
  },
  getSkillRepositoryUsage: {
    method: "get",
    path: "/v1/workspace/skill-repositories/{id}/usage",
    params: skillRepositoryParamsSchema,
    parameters: { id: SKILL_REPOSITORIES_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Who uses a skill repository's skills",
    description:
      "The agents and the sessions not ended that use the repository's skills now, in total and for each listed directory: what removing the repository, or switching a skill off, takes from them. An agent counts where a skill is attached to it as `required` or `optional` and it is not archived. A session counts where it started with a version of the skill and has not ended; it keeps that version to its end. The totals count an agent or a session once, however many of the repository's skills it has. A removed repository answers too. Owners read it.",
    auth: "session",
    success: {
      status: 200,
      schema: skillRepositoryUsageSchema,
      description: "Who uses the repository's skills.",
      example: {
        agents: 2,
        sessions: 1,
        skills: [
          {
            skill_id: EXAMPLE_SKILL_REPOSITORY_DETAIL.skills[0]?.id,
            agents: 2,
            sessions: 1,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
});
