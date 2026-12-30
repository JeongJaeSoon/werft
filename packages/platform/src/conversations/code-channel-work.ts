import { isChannelThread } from "@werft-ai/contracts";

/**
 * Whether what is said where work came from may go to the work under a code
 * channel's link: only `yes` may. `unknown`: Slack did not say who is there;
 * `refused`: nor will it until a person puts the app right. Null once the
 * channel is open no more.
 */
export type CodeChannelJudge = {
  ofLink(linkId: string): Promise<"yes" | "no" | "unknown" | "refused" | null>;
};

type Place = { channelId: string; threadTs: string };

/**
 * Whether what was asked for in `askedIn` is kept from the work of `linkId`,
 * asked right before it would be written there. What is said in the code
 * channel itself is the work's own, and work in a thread is judged by none.
 * `unknown` when only Slack's silence keeps it.
 */
export async function keptFromCodeChannel(
  judge: CodeChannelJudge,
  work: Place & { linkId: string },
  askedIn: Place,
): Promise<false | "kept" | "unknown"> {
  if (
    !isChannelThread(work.threadTs) ||
    (work.channelId === askedIn.channelId && work.threadTs === askedIn.threadTs)
  ) {
    return false;
  }
  const judged = await judge.ofLink(work.linkId);
  if (judged === "yes") return false;
  return judged === "unknown" ? judged : "kept";
}
