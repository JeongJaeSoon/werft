import { z } from "zod";
import { type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_THREAD_PEOPLE_TOOL = "people_in_thread";

/** One of the company who wrote in the thread of a session's work. */
export type ThreadPerson = {
  slackUserId: string;
  /** Null for one with no Werft account. */
  name: string | null;
  lastWroteAt: Date;
  /** Who the work was opened for. */
  opener: boolean;
};

export interface ThreadPeopleReader {
  /** Latest first; null when the session has no Slack thread. */
  peopleInThread(sessionId: string): Promise<ThreadPerson[] | null>;
}

const DESCRIPTION = [
  "Who has written in this session's Slack thread, latest first, with the text that calls each of them there.",
  "Look here before you ask someone other than the person whose message you are answering, for example when that person is away: decide from the conversation who can answer, and begin your question with their `call` text. Werft picks nobody for you.",
  "People outside the company are left out, as a post cannot call them.",
].join(" ");

export function threadPeoplePart(reader: ThreadPeopleReader): WerftMcpPart {
  return {
    tools: [
      werftTool({
        name: WERFT_THREAD_PEOPLE_TOOL,
        description: DESCRIPTION,
        input: z.strictObject({}),
        async call(_args, call) {
          const people = await reader.peopleInThread(call.sessionId);
          const text =
            people === null
              ? "This session has no Slack thread."
              : JSON.stringify({
                  people: people.map((person) => ({
                    call: `<@${person.slackUserId}>`,
                    ...(person.name === null ? {} : { name: person.name }),
                    last_wrote_at: person.lastWroteAt.toISOString(),
                    ...(person.opener ? { asked_for_this_work: true } : {}),
                  })),
                });
          return { content: [{ type: "text", text }] };
        },
      }),
    ],
  };
}
