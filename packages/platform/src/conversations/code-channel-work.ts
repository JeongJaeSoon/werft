import { isChannelThread } from "@werft-ai/contracts";

/**
 * Whether what is said where work came from may go to the work under a code
 * channel's link: only `yes` may. Null once the channel is open no more.
 */
export type CodeChannelJudge = {
  ofLink(linkId: string): Promise<"yes" | "no" | "unknown" | null>;
};

type Place = { channelId: string; threadTs: string };

/**
 * Whether what was asked for in `askedIn` is kept from the work of `linkId`,
 * asked right before it would be written there. What is said in the code
 * channel itself is the work's own, and work in a thread is judged by none.
 */
export async function keptFromCodeChannel(
  judge: CodeChannelJudge,
  work: Place & { linkId: string },
  askedIn: Place,
): Promise<boolean> {
  return (
    isChannelThread(work.threadTs) &&
    (work.channelId !== askedIn.channelId ||
      work.threadTs !== askedIn.threadTs) &&
    (await judge.ofLink(work.linkId)) !== "yes"
  );
}
