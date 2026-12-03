import type { GitHubRepositoryId } from "@werft-ai/contracts";
import type { SkillCalling } from "@werft-ai/runtime-core";
import { pluginNamesApart } from "../skills/skill-names.ts";
import type { BundleManifest } from "./bundle-validator.ts";

export const EXTENSION_MODES = ["required", "forbidden"] as const;

export type ExtensionMode = (typeof EXTENSION_MODES)[number];

/**
 * Outermost first: a later scope can only narrow what an earlier one set.
 * `session` is only read back: a session once turned a bundle on itself.
 */
export const EXTENSION_SCOPES = ["workspace", "agent", "session"] as const;
export type ExtensionScope = (typeof EXTENSION_SCOPES)[number];

export type ExtensionRef = {
  bundleId: string;
  name: string;
  digest: string;
  manifest: BundleManifest;
  /** The GitHub repository the version was read from; null or absent for an upload. */
  source?: GitHubRepositoryId | null;
};

export type ScopeEntry = {
  mode: ExtensionMode;
  ref: ExtensionRef;
};

export type ResolvedExtension = {
  bundleId: string;
  name: string;
  digest: string;
  scope: ExtensionScope;
  /** The plugin name the engine is given instead of the stored one (`pluginNamesApart`). */
  pluginName?: string;
};

export type ExtensionRefusalCode =
  | "required_removed"
  | "required_replaced"
  | "forbidden_revived"
  | "bundle_not_found"
  | "bundle_not_approved"
  /** A required attachment follows a skill that has no current version. */
  | "no_current_version"
  | "skill_name_collision"
  | "feature_unsupported"
  | "skill_tool_not_allowed";

export type ExtensionRefusal = {
  code: ExtensionRefusalCode;
  name: string;
  message: string;
};

export type ExtensionResolution =
  | { ok: true; extensions: ResolvedExtension[] }
  | { ok: false; refusal: ExtensionRefusal };

type State = {
  mode: ExtensionMode;
  ref: ExtensionRef;
  scope: ExtensionScope;
};

const refuse = (
  code: ExtensionRefusalCode,
  name: string,
  message: string,
): ExtensionResolution => ({ ok: false, refusal: { code, name, message } });

/**
 * Folds the scopes, outermost first, into the bundle list a session runs with.
 */
export function resolveExtensions(input: {
  scopes: Partial<Record<Exclude<ExtensionScope, "session">, ScopeEntry[]>>;
  /** The runtime's descriptor entry; null when it takes no skills. */
  skills: SkillCalling | null;
  tools: readonly string[];
}): ExtensionResolution {
  const states = new Map<string, State>();

  for (const scope of EXTENSION_SCOPES) {
    if (scope === "session") break;
    const entries = input.scopes[scope] ?? [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const name = entry.ref.name;
      if (seen.has(name)) {
        return refuse(
          "skill_name_collision",
          name,
          `The ${scope} scope names two versions of "${name}"`,
        );
      }
      seen.add(name);
      const outer = states.get(name);
      if (outer?.mode === "forbidden" && entry.mode !== "forbidden") {
        return refuse(
          "forbidden_revived",
          name,
          `"${name}" is forbidden by the ${outer.scope} scope; the ${scope} scope cannot bring it back`,
        );
      }
      if (outer?.mode === "required") {
        if (entry.mode !== "required") {
          return refuse(
            "required_removed",
            name,
            `"${name}" is required by the ${outer.scope} scope; the ${scope} scope cannot drop it`,
          );
        }
        if (entry.ref.digest !== outer.ref.digest) {
          return refuse(
            "required_replaced",
            name,
            `"${name}" is required by the ${outer.scope} scope at another version`,
          );
        }
        continue;
      }
      states.set(name, {
        mode: entry.mode,
        ref: entry.ref,
        scope,
      });
    }
  }

  const applied: ResolvedExtension[] = [];
  const judged = [...states.values()].filter(
    (state) => state.mode === "required",
  );
  const apart = pluginNamesApart(
    judged.map((state) => ({
      name: state.ref.name,
      slug: state.ref.manifest.slug,
      source: state.ref.source ?? null,
    })),
  );
  for (const state of judged) {
    const pluginName = apart.get(state.ref.name);
    applied.push({
      bundleId: state.ref.bundleId,
      name: state.ref.name,
      digest: state.ref.digest,
      scope: state.scope,
      ...(pluginName === undefined ? {} : { pluginName }),
    });
  }

  // Keyed by the name the engine shows, which is what the model calls.
  const shownBy = new Map<string, string>();
  for (const state of judged) {
    const skills = state.ref.manifest.skills;
    if (skills.length === 0) continue;
    const calling = input.skills;
    if (calling === null) {
      return refuse(
        "feature_unsupported",
        state.ref.name,
        `"${state.ref.name}" carries skills, which this release's runtime does not offer`,
      );
    }
    if (calling.tool !== null && !input.tools.includes(calling.tool)) {
      return refuse(
        "skill_tool_not_allowed",
        state.ref.name,
        `"${state.ref.name}" carries skills, which the model uses only through the "${calling.tool}" tool, and this release's tools do not list it.`,
      );
    }
    for (const skill of skills) {
      const shown =
        calling.names === "bundle_qualified"
          ? `${apart.get(state.ref.name) ?? state.ref.manifest.slug}:${skill.name}`
          : skill.name;
      const other = shownBy.get(shown);
      if (other !== undefined) {
        return refuse(
          "skill_name_collision",
          state.ref.name,
          other === state.ref.name
            ? `Skill "${shown}" is listed twice`
            : `"${other}" and "${state.ref.name}" both give the engine a skill named "${shown}"`,
        );
      }
      shownBy.set(shown, state.ref.name);
    }
  }

  applied.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { ok: true, extensions: applied };
}
