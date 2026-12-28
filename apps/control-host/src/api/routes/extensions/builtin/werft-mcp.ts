import {
  type AccountNeedStore,
  type AuthorizationPolicy,
  type CodeChannelAsker,
  codeChannelPart,
  docsPart,
  type FileSender,
  guidePart,
  type LookAroundChangeReader,
  type LookAroundProposalStore,
  type LookAroundTargetReader,
  lookAroundPart,
  type OwnRoutines,
  ownAccountPart,
  ownRoutinesPart,
  type ProgressNoteStore,
  progressPart,
  type RepositoryCommandStore,
  repositoryCommandsPart,
  sendFilesPart,
  statusPart,
  type ThreadFileLister,
  type ThreadPeopleReader,
  type ThreadPostChannels,
  type ThreadPostStore,
  threadFilesPart,
  threadPeoplePart,
  threadPostPart,
  WAITS,
  type WaitArmStore,
  type WaitEndText,
  type WaitGitHubReader,
  type WebPageReader,
  type WerftMcpPart,
  type WerftMcpPartContext,
  type WerftStatusStore,
  waitPart,
  webReadPart,
} from "@werft-ai/platform";
import { installedWerftDocs } from "../../../werft-docs.ts";

/** What a part may read beyond the context. */
export type WerftMcpPartDeps = {
  statusStore: WerftStatusStore;
  progressNotes: ProgressNoteStore;
  threadPeople: ThreadPeopleReader;
  codeChannels: CodeChannelAsker;
  repositoryCommands: RepositoryCommandStore;
  /** Absent where the install keeps no copies of a session's files. */
  fileSender?: FileSender;
  threadFiles?: ThreadFileLister;
  /** The response language the session's agent fixes, if it fixes one. */
  responseLanguageOf: NonNullable<Parameters<typeof docsPart>[2]>;
  authorization: AuthorizationPolicy;
  lookAroundProposals: LookAroundProposalStore;
  lookAroundTargets: LookAroundTargetReader;
  lookAroundChanges: LookAroundChangeReader;
  waitArms: WaitArmStore;
  waitReader: Pick<WaitGitHubReader, "readToArm">;
  waitEndTextOf: WaitEndText;
  waits?: typeof WAITS;
  accountNeeds: AccountNeedStore;
  threadPosts: ThreadPostStore;
  webPages: WebPageReader;
  ownRoutines: OwnRoutines;
  /** What Slack says of a channel before a post goes there. */
  channels: ThreadPostChannels;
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
      accounts: deps.accountNeeds,
    }),

    // The usage guide, its tool for an engine that takes no skill, and the
    // prompts for common checks.
    guidePart(context),
    repositoryCommandsPart(deps.repositoryCommands),

    // Where the session's work stands, for its thread and the web, and whom
    // that thread has to ask.
    progressPart(deps.progressNotes),
    threadPeoplePart(deps.threadPeople),
    // Where a person had the work moved to.
    codeChannelPart(deps.codeChannels),
    // The files of the session's Slack thread, in and out.
    ...(deps.threadFiles === undefined
      ? []
      : [threadFilesPart(deps.threadFiles)]),
    ...(deps.fileSender === undefined ? [] : [sendFilesPart(deps.fileSender)]),

    // A look-around run's proposals: seen and called in such a run alone.
    lookAroundPart({
      store: deps.lookAroundProposals,
      readTarget: deps.lookAroundTargets,
      readChange: deps.lookAroundChanges,
      logger: deps.logger,
    }),

    // Waiting for a pull request, once waits are on.
    ...((deps.waits ?? WAITS) === "off"
      ? []
      : [
          waitPart({
            store: deps.waitArms,
            reader: deps.waitReader,
            endTextOf: deps.waitEndTextOf,
          }),
        ]),

    // What a turn in a channel needs of its requester's own accounts.
    ownAccountPart({ needs: deps.accountNeeds }),

    // Posts of a personal session to the thread it is attached to.
    threadPostPart({ posts: deps.threadPosts, channels: deps.channels }),

    // The web and its person's routines, for the assistant alone.
    webReadPart(deps.webPages),
    ownRoutinesPart(deps.ownRoutines),
  ];
}
