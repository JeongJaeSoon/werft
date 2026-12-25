import type { connectionKindSchema } from "@werft-ai/contracts";
import type { z } from "zod";

type ConnectionKind = z.infer<typeof connectionKindSchema>;

/** How a kind's provider answers `GET /v1/models`. */
type ModelListing = {
  /** Followed page by page by `after_id`; otherwise one read. */
  paged: boolean;
  /** The provider wants the `anthropic-version` header. */
  anthropicVersion: boolean;
  /** An item's `display_name` is the model's name. */
  displayNames: boolean;
};

type ConnectionKindTraits = {
  /**
   * Filled in when a settings entry leaves its endpoint empty, only at
   * write. Null: a proxy the operator runs, which has to name its own.
   */
  endpointDefault: string | null;
  /** Whether a release runs an agent on it. */
  runsAgents: boolean;
  /**
   * Whether its Messages API holds an answer to a JSON schema
   * (`output_config.format`). A proxy in front of any model may drop the
   * field or refuse it, so it is not asked.
   */
  jsonAnswers: boolean;
  /** Null: no agent runs on it, so no one picks from its models. */
  modelListing: ModelListing | null;
};

/**
 * What differs between connection kinds, in one place: a kind added to the
 * contracts' list fails typecheck here until its row is written. The auth
 * shapes stay in the catalog schema's discriminated union.
 */
export const CONNECTION_KINDS = {
  anthropic: {
    endpointDefault: "https://api.anthropic.com",
    runsAgents: true,
    jsonAnswers: true,
    modelListing: { paged: true, anthropicVersion: true, displayNames: true },
  },
  litellm: {
    endpointDefault: null,
    runsAgents: true,
    jsonAnswers: false,
    modelListing: {
      paged: false,
      anthropicVersion: false,
      displayNames: false,
    },
  },
  // The achievement judge's Luna: no runtime speaks the Decisions API.
  openai_decisions: {
    endpointDefault: "https://api.openai.com",
    runsAgents: false,
    jsonAnswers: false,
    modelListing: null,
  },
} as const satisfies Readonly<Record<ConnectionKind, ConnectionKindTraits>>;

/** The kind's row, or undefined for a string no kind has. */
export function connectionKindOf(
  kind: unknown,
): ConnectionKindTraits | undefined {
  return typeof kind === "string" && Object.hasOwn(CONNECTION_KINDS, kind)
    ? CONNECTION_KINDS[kind as ConnectionKind]
    : undefined;
}
