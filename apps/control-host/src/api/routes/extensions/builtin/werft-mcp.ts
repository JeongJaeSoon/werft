import {
  type AuthorizationPolicy,
  docsPart,
  guidePart,
  type LookAroundProposalStore,
  type LookAroundTargetReader,
  lookAroundPart,
  type RepositoryCommandStore,
  repositoryCommandsPart,
  statusPart,
  type WerftMcpPart,
  type WerftMcpPartContext,
  type WerftStatusStore,
} from "@werft-ai/platform";
import { installedWerftDocs } from "../../../werft-docs.ts";

/** What a part may read beyond the context. */
export type WerftMcpPartDeps = {
  statusStore: WerftStatusStore;
  repositoryCommands: RepositoryCommandStore;
  /** The response language the session's agent fixes, if it fixes one. */
  responseLanguageOf: NonNullable<Parameters<typeof docsPart>[2]>;
  authorization: AuthorizationPolicy;
  lookAroundProposals: LookAroundProposalStore;
  lookAroundTargets: LookAroundTargetReader;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
};

/**
 * The parts the built-in `werft` MCP server is made of, in the order their
 * tools, resources and prompts are listed. Each part is one area's: what it
 * takes from `deps` is passed on its own line here.
 */
export function werftMcpParts(
  context: WerftMcpPartContext,
  deps: WerftMcpPartDeps,
): WerftMcpPart[] {
  return [
    // The installed documentation: search, and the pages as resources.
    docsPart(context, installedWerftDocs(), deps.responseLanguageOf),

    // What this session's agent is connected to and may do.
    statusPart(context, {
      store: deps.statusStore,
      authorization: deps.authorization,
    }),

    // The usage guide, its tool for an engine that takes no skill, and the
    // prompts for common checks.
    guidePart(context),
    repositoryCommandsPart(deps.repositoryCommands),

    // A look-around run's proposals: seen and called in such a run alone.
    lookAroundPart({
      store: deps.lookAroundProposals,
      readTarget: deps.lookAroundTargets,
      logger: deps.logger,
    }),
  ];
}
