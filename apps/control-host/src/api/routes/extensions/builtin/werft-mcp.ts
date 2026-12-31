import {
  type AccountNeedStore,
  type AuthorizationPolicy,
  type CodeChannelAsker,
  codeChannelPart,
  type DocumentPlaceReader,
  docsPart,
  documentPlacePart,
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
  type ThreadFileLister,
  type ThreadPeopleReader,
  type ThreadPostChannels,
  type ThreadPostStore,
  threadFilesPart,
  threadPeoplePart,
  threadPostPart,
  WAITS,
  type WaitArmStore,
  type WaitAskerTimeZone,
  type WaitEndText,
  type WaitGitHubReader,
  type WaitTimeText,
  type WebPageReader,
  type WerftMcpPart,
  type WerftMcpPartContext,
  waitPart,
  webReadPart,
} from "@werft-ai/platform";
import type { CheckedForWorkspace } from "@werft-ai/system";
import { installedWerftDocs } from "../../../werft-docs.ts";

/** What a part may read beyond the context. */
export type WerftMcpPartDeps = {
  progressNotes: ProgressNoteStore;
  threadPeople: ThreadPeopleReader;
  codeChannels: CodeChannelAsker;
  repositoryCommands: RepositoryCommandStore;
  /** Absent where the install keeps no copies of a session's files. */
  fileSender?: FileSender;
  threadFiles?: ThreadFileLister;
  documentPlaces: DocumentPlaceReader;
  /** The response language the session's agent fixes, if it fixes one. */
  responseLanguageOf: NonNullable<Parameters<typeof docsPart>[2]>;
  authorization: AuthorizationPolicy;
  lookAroundProposals: LookAroundProposalStore;
  lookAroundTargets: LookAroundTargetReader;
  lookAroundChanges: LookAroundChangeReader;
  waitArms: WaitArmStore;
  waitReader: Pick<WaitGitHubReader, "readToArm">;
  waitEndTextOf: WaitEndText;
  waitTimeZoneOf: WaitAskerTimeZone;
  waitTimeTextOf: WaitTimeText;
  waitReadErrorOf: Parameters<typeof waitPart>[0]["readErrorOf"];
  waits?: typeof WAITS;
  accountNeeds: AccountNeedStore;
  threadPosts: ThreadPostStore;
  webPages: WebPageReader;
  ownRoutines: OwnRoutines;
  /** What Slack says of a channel before a post goes there. */
  channels: ThreadPostChannels;
  /** Checks what the agent writes by its workspace's masking rules. */
  checked: CheckedForWorkspace;
  /** Where the screens an error names are; null when no console is known. */
  consoleOrigin: string | null;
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

    // The usage guide, its tool for an engine that takes no skill, and the
    // prompts for common checks.
    guidePart(context),
    repositoryCommandsPart(deps.repositoryCommands, deps.checked),

    // Where the session's work stands, for its thread and the web, and whom
    // that thread has to ask.
    progressPart(deps.progressNotes, deps.checked),
    threadPeoplePart(deps.threadPeople),
    // Where a person had the work moved to.
    codeChannelPart(deps.codeChannels),
    // The files of the session's Slack thread, in and out.
    ...(deps.threadFiles === undefined
      ? []
      : [threadFilesPart(deps.threadFiles)]),
    ...(deps.fileSender === undefined ? [] : [sendFilesPart(deps.fileSender)]),
    // Whether a new spreadsheet or slides are such a file or Google's.
    documentPlacePart(deps.documentPlaces),

    // A look-around run's proposals: seen and called in such a run alone.
    lookAroundPart({
      store: deps.lookAroundProposals,
      readTarget: deps.lookAroundTargets,
      readChange: deps.lookAroundChanges,
      logger: deps.logger,
    }),

    // Waiting for a pull request or a time, once waits are on.
    ...((deps.waits ?? WAITS) === "off"
      ? []
      : [
          waitPart({
            store: deps.waitArms,
            reader: deps.waitReader,
            endTextOf: deps.waitEndTextOf,
            timeZoneOf: deps.waitTimeZoneOf,
            timeTextOf: deps.waitTimeTextOf,
            readErrorOf: deps.waitReadErrorOf,
            consoleOrigin: deps.consoleOrigin,
          }),
        ]),

    // What a turn in a channel needs of its requester's own accounts.
    ownAccountPart({ needs: deps.accountNeeds }),

    // Posts of a personal session to the thread it is attached to.
    threadPostPart({
      posts: deps.threadPosts,
      channels: deps.channels,
      checked: deps.checked,
    }),

    // The web and its person's routines, for the assistant alone.
    webReadPart(deps.webPages),
    ownRoutinesPart(deps.ownRoutines),
  ];
}
