import type {
  GitHubRepositoryId,
  RuntimeKind,
  SessionExtension,
} from "@werft-ai/contracts";
import type { SkillCalling } from "@werft-ai/runtime-core";
import type {
  ExtensionBundle,
  ExtensionBundleStore,
} from "../ports/extension-bundle-store.ts";
import { repositoryVersionUsable } from "../skills/repository-version-usable.ts";
import {
  type ExtensionRef,
  type ExtensionRefusal,
  type ExtensionResolution,
  resolveExtensions,
  type ScopeEntry,
} from "./resolve.ts";

export type SessionExtensionsDeps = {
  store: Pick<ExtensionBundleStore, "find" | "listAttachments">;
  skillCalling(runtimeKind: RuntimeKind): SkillCalling | null;
};

const refOf = (bundle: ExtensionBundle): ExtensionRef => ({
  bundleId: bundle.id,
  name: bundle.name,
  digest: bundle.digest,
  manifest: bundle.manifest,
  source: extensionSourceOf(bundle.git),
});

/**
 * The repository a version was read from, as its row stored it when it was
 * registered; null for an upload, and for a row that holds no usable id.
 */
export function extensionSourceOf(
  git: { repositoryId: number } | null,
): GitHubRepositoryId | null {
  const id = git?.repositoryId;
  return id !== undefined && Number.isSafeInteger(id) && id > 0
    ? (id as GitHubRepositoryId)
    : null;
}

async function scopesOf(
  deps: SessionExtensionsDeps,
  workspaceId: string,
  agentId: string | null,
): Promise<
  { workspace: ScopeEntry[]; agent: ScopeEntry[] } | ExtensionResolution
> {
  const attachments = await deps.store.listAttachments({
    workspaceId,
    ...(agentId === null ? {} : { agentId }),
  });
  const scopes = { workspace: [] as ScopeEntry[], agent: [] as ScopeEntry[] };
  for (const attachment of attachments) {
    // Switched off or withdrawn: a new session starts without it, even when
    // it is required. One already running keeps the version it pinned.
    if (attachment.availability !== "ok" && attachment.mode !== "forbidden") {
      continue;
    }
    // A following row is the skill's current version as of this start.
    if (attachment.bundle === null) {
      if (attachment.mode === "required") {
        return {
          ok: false,
          refusal: {
            code: "no_current_version",
            name: attachment.name,
            message: `"${attachment.name}" is required but the skill has no current version`,
          },
        };
      }
      continue;
    }
    // A registered repository's version only as `repositoryVersionUsable`
    // hands it out; a pin made before managers approved keeps its version.
    if (
      attachment.mode !== "forbidden" &&
      (attachment.ofRepository
        ? !repositoryVersionUsable(attachment.bundle, {
            pinnedBeforeApproval:
              !attachment.follows && attachment.pinnedBeforeApproval,
          })
        : attachment.bundle.review !== "approved")
    ) {
      if (attachment.mode === "required") {
        return {
          ok: false,
          refusal: {
            code: "bundle_not_approved",
            name: attachment.bundle.name,
            message: `"${attachment.bundle.name}" is required but its registered version is not approved`,
          },
        };
      }
      continue;
    }
    scopes[attachment.scope].push({
      mode: attachment.mode,
      ref: refOf(attachment.bundle),
    });
  }
  return scopes;
}

function isResolution(
  value: { workspace: ScopeEntry[]; agent: ScopeEntry[] } | ExtensionResolution,
): value is ExtensionResolution {
  return "ok" in value;
}

export async function resolveSessionExtensions(
  deps: SessionExtensionsDeps,
  input: {
    workspaceId: string;
    agentId: string | null;
    runtimeKind: RuntimeKind;
    tools: readonly string[];
  },
): Promise<ExtensionResolution> {
  const scopes = await scopesOf(deps, input.workspaceId, input.agentId);
  if (isResolution(scopes)) return scopes;
  return resolveExtensions({
    scopes,
    skills: deps.skillCalling(input.runtimeKind),
    tools: input.tools,
  });
}

/**
 * The skills a session of the agent holds on a release: what a new session
 * is created with, and what a session is pinned to again at a turn boundary.
 * `plugins` are the names the engine is given apart from the stored ones, as
 * the create receipt records them.
 */
export async function sessionExtensionsOf(
  deps: SessionExtensionsDeps,
  input: {
    workspaceId: string;
    agentId: string;
    runtimeKind: RuntimeKind;
    tools: readonly string[];
  },
): Promise<
  | {
      ok: true;
      extensions: SessionExtension[];
      plugins: { name: string; plugin_name: string }[];
    }
  | { ok: false; refusal: ExtensionRefusal }
> {
  const resolved = await resolveSessionExtensions(deps, input);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    extensions: resolved.extensions.map((e) => ({
      bundle_id: e.bundleId,
      name: e.name,
      digest: e.digest,
      scope: e.scope,
    })),
    plugins: resolved.extensions.flatMap((e) =>
      e.pluginName === undefined
        ? []
        : [{ name: e.name, plugin_name: e.pluginName }],
    ),
  };
}

/** Activation's check: the list each new session of the agent starts with. */
export function checkAgentExtensions(
  deps: SessionExtensionsDeps,
  input: {
    workspaceId: string;
    agentId: string;
    runtimeKind: RuntimeKind;
    tools: readonly string[];
  },
): Promise<ExtensionResolution> {
  return resolveSessionExtensions(deps, input);
}
