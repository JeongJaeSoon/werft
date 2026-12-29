import type {
  ActionRefusal,
  GitHubRefusal,
  MergeToolRefusal,
} from "@werft-ai/contracts";

const ADMIN = "a workspace owner";
const ASK_ADMIN = `Tell the person that Werft, not GitHub, stopped the merge, and that ${ADMIN} can put it right`;

/** For an answer whose reason is not known here: none is made up. */
const UNKNOWN =
  "The merge did not go through as asked, and this answer does not give a reason you can use. Read the pull request on GitHub to see whether it was merged, and tell the person that, and that the reason is not known.";

/**
 * What a refused merge has the agent say: who stopped it, why, and what the
 * person can do. Null where the call itself was wrong, which the agent puts
 * right without them.
 */
const HINTS: Record<MergeToolRefusal, string | null> = {
  validation_error: null,
  internal_error:
    "Werft failed while it handled the merge, and GitHub may or may not have merged it. Read the pull request on GitHub before you say which, and tell the person.",
  forbidden:
    "Nothing was merged, and GitHub was not asked: Werft does not let the person this is done for merge from this session, or the merge needs an approval it does not have. When `details` does not say which, say so. Someone who may approve in this session can ask for it, or a person can merge it on GitHub.",
  github_disabled:
    "GitHub is off for this agent in Werft, so GitHub was not asked. Tell the person so, and that an agent manager or a workspace owner turns it on in the agent's GitHub settings.",
  // Merging has a switch of its own: `switchOffDetails` answers for it.
  feature_off: null,
  merge_off: null,
  missing_scope:
    "Werft stopped the merge: the key this session works with may not approve. Tell the person so, and that someone signed in to Werft can ask for it, or a person can merge it on GitHub.",
  unverified_principal:
    "Werft stopped the merge: it could not tell which person this is done for. Tell the person so, and that someone signed in to Werft can ask for it, or a person can merge it on GitHub.",
  not_found:
    "Werft found no such session or repository for this call. Look with `list_repositories`, and tell the person which repository you could not use.",
  no_repository:
    "The call named no repository and this session has none of its own. Call again with `repository_id`; when you do not know which repository is meant, ask the person.",
  catalog_changed: `The repository is no longer registered in Werft as it was when this session started. ${ASK_ADMIN} in App integrations > GitHub.`,
  no_forge:
    "Nothing was merged: Werft could not get access to GitHub for this repository. The answer does not say whether no GitHub App is connected for it or GitHub did not answer. Call once more. If that fails too, tell the person this, and that a workspace owner can check the connection in App integrations > GitHub.",
  github_settings_unsupported: `This version of Werft cannot read the agent's GitHub settings yet. ${ASK_ADMIN} by finishing the update.`,
  github_refused: null,
  forge_failed:
    "GitHub did not answer as it should, so whether it was merged is not known. Read the pull request on GitHub: if it is still open, call once more; if that fails too, tell the person that GitHub is not answering and that they can try again later.",
  // Of a merge it comes only from the check of who may, before the request.
  backend_unavailable:
    "Nothing was merged: Werft could not check whether this merge is allowed, because its own storage did not answer. GitHub was not asked to merge it. Call once more; if that fails too, tell the person that Werft is not answering and that they can ask again later.",
  head_moved:
    "Nothing was merged: the pull request has another commit now than the one you looked at. Look at what was added and at its checks. If the person's request still covers it, call again with the new commit; if not, tell them what changed and ask.",
  no_pull_request:
    "GitHub shows no pull request of this number in this repository. Check the number and the repository, and if they are what the person gave, tell them that it was not found there and ask which one they mean.",
  pull_request_differs:
    "Nothing was merged: the title or who opened it is not what GitHub has, which is in `details`. If GitHub's is the one the person asked for, call again with it; if not, tell them what that number is and ask which one they mean.",
  merge_blocked: null,
  pull_request_closed:
    "Nothing was merged: the pull request was already closed without being merged. Tell the person so, and that it has to be opened again first.",
};

const SETTINGS_STOPPED = `Werft's GitHub settings stopped the merge, and GitHub was not asked. ${ASK_ADMIN} in App integrations > GitHub, or a person can merge it on GitHub.`;

/** The gate's reasons, which come under `github_refused`. */
const GATE_HINTS: Partial<Record<GitHubRefusal, string>> = {
  session_stopped:
    "Werft stopped the merge because this session is stopped. Tell the person so, and that they can ask again once the session can be used again.",
  agent_deleted:
    "Werft stopped the merge because this agent was deleted. Tell the person that another agent can do it, or a person on GitHub.",
  github_disabled: HINTS.github_disabled as string,
  repository_not_allowed:
    "Werft stopped the merge, and GitHub was not asked: this session may not use that repository. Tell the person so. When `list_repositories` shows it as allowed, attach it and call again; when not, an agent manager or a workspace owner allows it in the agent's GitHub settings.",
  repository_none:
    "Werft stopped the merge, and GitHub was not asked: this agent may use no repository. Tell the person so, and that an agent manager or a workspace owner allows one in the agent's GitHub settings.",
  app_permission_missing: `The workspace's GitHub App has no permission to merge there. Tell the person so, and that ${ADMIN} gives the App write access to Contents and read access to Pull requests on GitHub, and accepts it for the installation.`,
  github_settings_unsupported: HINTS.github_settings_unsupported as string,
  github_host_unsupported:
    "Werft stopped the merge: it merges only on github.com. Tell the person so, and that a person can merge it on GitHub.",
  over_workspace_ceiling: SETTINGS_STOPPED,
  ambiguous_app: SETTINGS_STOPPED,
  pinned_app_removed: SETTINGS_STOPPED,
  app_required: SETTINGS_STOPPED,
};

const hintOf = ({ code, by, details }: ActionRefusal): string | null => {
  if (code === "merge_blocked") {
    return by === "github"
      ? "GitHub stopped the merge, by the repository's own rules or the state of the pull request. Tell the person that GitHub stopped it, and everything in `blockers`, each with its number or names: all of it has to be settled first. With no `blockers`, `reason` is all GitHub said; when that does not say why either, say that you do not know why, and give the pull request's `url`. Name nothing else as the reason: a failed check that is not in `blockers` is not it, and what `unknown` lists is not known. Do not send the merge again until that has changed."
      : "Werft stopped the merge, not GitHub: `reason` says why. When the reason lasts only for a time, call again after that time. Otherwise tell the person that Werft stopped it, that reason, and that a person can merge it on GitHub.";
  }
  const reason =
    code === "github_refused"
      ? details?.reason_code
      : // Not a code the tool lists.
        code === "session_stopped"
        ? code
        : null;
  if (typeof reason === "string" && Object.hasOwn(GATE_HINTS, reason)) {
    return GATE_HINTS[reason as GitHubRefusal] ?? UNKNOWN;
  }
  return code !== "github_refused" && Object.hasOwn(HINTS, code)
    ? HINTS[code as MergeToolRefusal]
    : UNKNOWN;
};

/** The refusal of a merge with what the agent tells the person of it. */
export function withMergeHint(refusal: ActionRefusal): ActionRefusal {
  const hint = refusal.details?.hint === undefined ? hintOf(refusal) : null;
  return hint === null
    ? refusal
    : { ...refusal, details: { ...refusal.details, hint } };
}
