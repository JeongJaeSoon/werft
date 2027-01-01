import type { SurfaceOutboxKind } from "../../ports/surface-outbox-store.ts";
import type { SharedChannelUse } from "../shared-channel-use.ts";

/** What has to hold of a post's place, as of the moment it goes. */
export type PostCheck =
  /** No other organization that the post is not for reads the channel. */
  | "sharing"
  /** The post's session may say there what it was told of other channels. */
  | "told"
  /** Everyone in a code channel could read where its work came from. */
  | "code_channel"
  /** The one person it is for is in each private channel it tells of. */
  | "member"
  /** Who had it posted from a session of their own is in that private channel. */
  | "poster"
  /** The one person it is for may read the channel the work was asked in. */
  | "finish"
  /** What the turn read of other channels may still be told there. */
  | "channel_reads"
  /** Nobody there is a guest or of another organization. */
  | "members_only";

type PostRule = {
  /** What posting it is, in a channel another organization shares. */
  as: SharedChannelUse;
  /** What it is asked beyond `EVERY_POST`, in order. */
  asks: readonly PostCheck[];
};

const EVERY_POST = ["sharing", "told", "code_channel"] as const;

const TO_ONE_PERSON: PostRule = { as: "call", asks: ["member"] };
const WORDS: PostRule = {
  as: "call",
  asks: ["channel_reads", "members_only"],
};
const FOR_MEMBERS: PostRule = { as: "call", asks: ["members_only"] };
const ANY_READER: PostRule = { as: "call", asks: [] };

/** What each kind of post is asked before it goes. A new kind has to say. */
const POSTS: Record<SurfaceOutboxKind, PostRule> = {
  instruction: WORDS,
  reply: WORDS,
  notice: TO_ONE_PERSON,
  failure_notice: TO_ONE_PERSON,
  input_notice: ANY_READER,
  welcome: WORDS,
  action_notice: TO_ONE_PERSON,
  model_notice: TO_ONE_PERSON,
  input_mirror: WORDS,
  channel_notice: WORDS,
  progress: WORDS,
  reaction: WORDS,
  conversation_reply: WORDS,
  emergency_stop_notice: WORDS,
  approval_dm: TO_ONE_PERSON,
  task_proposal: WORDS,
  routine_notice: FOR_MEMBERS,
  routine_proposal: WORDS,
  channel_introduction: WORDS,
  publish_notice: WORDS,
  channel_scope_notice: WORDS,
  agent_admin_dm: TO_ONE_PERSON,
  listen_change: WORDS,
  publish_dm: WORDS,
  look_around_post: { ...FOR_MEMBERS, as: "listen" },
  look_around_proposal: { ...FOR_MEMBERS, as: "listen" },
  budget_notice: { ...FOR_MEMBERS, as: "recall" },
  finish_dm: { as: "call", asks: ["finish", "members_only"] },
  thread_post: { as: "own_account", asks: ["poster", "members_only"] },
  // Each look at it is judged as it is drawn (`handoffLines`).
  handoff_line: ANY_READER,
  file_post: { ...FOR_MEMBERS, as: "files" },
};

export type PostFact = "yes" | "no" | "unknown";

/**
 * A post, and how its place stands now: each is asked only when it decides.
 * One its asker left out is not known.
 */
export type PostSituation = {
  kind: SurfaceOutboxKind;
  /** Shown to one person alone in the channel, whoever else reads it. */
  toOnePerson: boolean;
  sharing(as: SharedChannelUse): Promise<"internal" | "external" | null>;
} & { [Check in Exclude<PostCheck, "sharing">]?: () => Promise<PostFact> };

export type PostAnswer =
  | { may: "send" }
  /** `hold`: never there. `ask_again`: nobody could say now. */
  | { may: "hold" | "ask_again"; by: PostCheck; as: SharedChannelUse };

/**
 * Whether a post may go where it is bound, now: the one place that decides it.
 * What is not known is not taken as a yes.
 */
export async function mayPost(post: PostSituation): Promise<PostAnswer> {
  const { as, asks } = POSTS[post.kind];
  for (const by of [...EVERY_POST, ...asks]) {
    const fact =
      by === "sharing"
        ? await internal(post, as)
        : ((await post[by]?.()) ?? "unknown");
    if (fact !== "yes") {
      return { may: fact === "no" ? "hold" : "ask_again", by, as };
    }
  }
  return { may: "send" };
}

async function internal(
  post: PostSituation,
  as: SharedChannelUse,
): Promise<PostFact> {
  if (post.kind === "notice" && post.toOnePerson) return "yes";
  const sharing = await post.sharing(as);
  if (sharing === null) return "unknown";
  return sharing === "internal" ? "yes" : "no";
}

/** Where a session told of other channels would speak, and who reads there. */
export type ToldSituation = {
  dm: boolean;
  /** The DM's person is known. */
  person: boolean;
  /** The channels it was told of; null from before they were kept. */
  channelsKept: boolean;
  sharing(): Promise<"internal" | "external" | null>;
  outsiders(): Promise<"absent" | "present" | "unknown">;
  /** The stored list has members alone there, now. */
  membersAlone(): Promise<boolean>;
  /** The place's readers could read each channel where it was written. */
  couldRead(): Promise<PostFact>;
};

/**
 * Whether a session told of other channels may speak in a place now: who
 * reads there, then whether they could read each channel it was told of.
 */
export async function mayTellThere(at: ToldSituation): Promise<PostFact> {
  if (at.dm) {
    if (!at.person) return "no";
    return at.channelsKept ? at.couldRead() : "unknown";
  }
  const [sharing, outsiders] = await Promise.all([
    at.sharing(),
    at.outsiders(),
  ]);
  if (sharing === "external" || outsiders === "present") return "no";
  if (sharing !== "internal" || outsiders !== "absent") return "unknown";
  // Someone may have joined since: the stored list says so.
  if (!(await at.membersAlone())) return "unknown";
  // With no channels kept, its readers are all there is to go by.
  return at.channelsKept ? at.couldRead() : "yes";
}

/** A Slack thread a session's work is linked to. */
export type NoticeThread = {
  muted: boolean;
  /** It is told how the session's turns end. */
  reports: boolean;
  closedAt: Date | null;
  createdAt: Date;
};

/**
 * Which of a session's threads its notices go to: the oldest open one that
 * reports turns. `through_mute` is for a line `!mute` does not keep back. `any`
 * is for the one line that a session is about to be deleted: an open thread,
 * else the one closed last, muted or silent too.
 */
export function sessionThreadOf<Thread extends NoticeThread>(
  threads: readonly Thread[],
  tells: "reporting" | "through_mute" | "any",
): Thread | undefined {
  const takes = threads.filter(
    (thread) =>
      tells === "any" ||
      (thread.closedAt === null &&
        thread.reports &&
        (tells === "through_mute" || !thread.muted)),
  );
  const closed = ({ closedAt }: Thread) => closedAt?.getTime() ?? Infinity;
  return takes.sort((a, b) =>
    closed(a) === closed(b)
      ? a.createdAt.getTime() - b.createdAt.getTime()
      : closed(b) - closed(a),
  )[0];
}

/**
 * Where a routine's line about itself goes: the thread it was made in, else
 * the top of its channel. One that paused for its maker, or whose place could
 * not be reached, says so at the top: Slack takes a line into a thread it no
 * longer has without a refusal, and no one would read it.
 */
export const routineLineThread = (routine: {
  threadTs: string | null;
  pausedForMaker: boolean;
  placeUnreachable: boolean;
}): string =>
  routine.pausedForMaker || routine.placeUnreachable
    ? ""
    : (routine.threadTs ?? "");

/**
 * The channel a look-around posts in: its routine's own, or the agent's home
 * once it watched any other. Null with no home to post in.
 */
export const lookAroundChannel = (run: {
  watchedOthers: boolean;
  routineChannel: string;
  home: string | null;
}): string | null => (run.watchedOthers ? run.home : run.routineChannel);
