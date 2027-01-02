import type { SlackNoticeName, UserLocale } from "@werft-ai/contracts";
import type { SurfacePersonNotice } from "../../surface/ports/person-notice.ts";
import type { SurfaceFootLine } from "../../surface/ports/surface-thread-line.ts";
import type { SurfaceOutboxFact } from "../surface-outbox-said.ts";
import type { SurfaceOutboxLook } from "./kind.ts";

/** What a row of any kind may say. */
export type SharedBody = {
  text: string;
  /**
   * The last lines of `text`, Werft's own, kept whole where a long `text` is
   * cut. `text` still holds them: a sender that reads no `tail` sends it all.
   */
  tail?: string;
  /** What `tail` is made of, each drawn as a grey line under the post. */
  facts?: readonly SurfaceOutboxFact[];
  /**
   * What `tail`, or all of `text` without one, says instead where, as the row
   * is sent, everyone who reads the channel is known to be of the company: a
   * name or an address no one else may read, which `text` itself never holds.
   */
  for_members?: string;
  /** The receipts that count this line as told, set right if it is not sent. */
  receipt_ids?: string[];
  link_url?: string;
  /** `link_url` is shown only where the post holds no more than a first part. */
  link_when_cut?: true;
  /**
   * The addresses Werft itself links in `text`, shown by their labels. Any
   * other link that has a label is written out with where it goes.
   */
  own_links?: readonly string[];
  /**
   * The language of the words the platform adds, the link's label included;
   * rows from before it have none and read English.
   */
  locale?: UserLocale;
  /** The only Slack users the text may notify (a reply's requester). */
  mention_user_ids?: string[];
  /** Block Kit, shown in place of `text`, which stays the notification. */
  blocks?: unknown[];
  /**
   * A line of Werft's own in a kind that is otherwise the agent's words, or
   * the agent's own in a kind that is otherwise Werft's.
   */
  look?: SurfaceOutboxLook | undefined;
  /** The agent's own question, in a kind whose other cards are Werft's. */
  from?: "agent" | undefined;
  /** The notice a row of Werft's is; rows from before it have none. */
  tells?: SlackNoticeName | undefined;
  /**
   * The notice a direct message to one person is, which its post is drawn
   * from. `text` is for a release that does not know it, and names no session.
   */
  person_notice?: SurfacePersonNotice;
  /** What a notice that stood says once over, where its row knows more of it. */
  over?: string;
  /**
   * On a line of Werft's own (`surfaceOutboxLook` `notice`): an emergency stop
   * of its agent or workspace does not end it. `goes`: the one answer to what
   * a person just did in Slack, or word no other place has. `only`: it says
   * the agent is stopped, so it ends unsent once the stop is over. A stop of
   * its channel ends either.
   */
  under_stop?: "goes" | "only";
  /** The one grey Werft line under the post; `for_members` as above. */
  foot?: SurfaceFootLine;
  /** Of a DM's own talk, at the top of the DM: every other row is refused there. */
  in_talk?: true;
  /** The line ends in a link to its row's session. */
  opens_session?: true;
  /**
   * On a line of a thread its row names no session of: the work it tells of,
   * which goes on elsewhere. An emergency stop there ends the line.
   */
  work_session_id?: string;
};
