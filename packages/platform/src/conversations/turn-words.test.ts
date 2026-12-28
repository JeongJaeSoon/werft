import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { conversationInputIdSchema } from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import { draftBlock } from "./conversation-tasks.ts";
import {
  CARD_DONE_WHEN,
  EARLIER_CHANGES_LINE,
  NO_PROPOSAL_NOTES,
  PROPOSED_TASK_LINE,
  proposedHead,
  readPlacesBlock,
  STARTER_WORDS_LABEL,
} from "./task-proposal-start.ts";
import { type StartedProposal, turnWordsOf } from "./turn-words.ts";

const draft = { goal: "find the cause", doneWhen: "written up in the thread" };
const brief = draft;
const reads: RepositoryReadLocation[] = [
  {
    kind: "file",
    repository: "acme/app",
    path: "a.ts",
    number: null,
    commit: randomBytes(20).toString("hex"),
  },
];
const proposal = (over: Partial<StartedProposal> = {}): StartedProposal => ({
  draft,
  offered: "I can look into it",
  startedByReply: true,
  turnSequences: [],
  repositoryReads: [],
  ...over,
});
const request = (text: string) => ({
  inputId: conversationInputIdSchema.parse(randomUUID()),
  text,
});
const interpretation = { ...draft, limits: { turns: 30, hours: 8 } };
const head = `${PROPOSED_TASK_LINE}\n${draftBlock(draft)}`;
const said = (words: string) => `\n\n${STARTER_WORDS_LABEL}\n${words}`;

/** The first turn of a session a proposal opened: its request is its message. */
const opened = (message: string, of: StartedProposal) =>
  turnWordsOf(
    { sequence: 1, message },
    { request: request(message), interpretation, proposals: [of] },
  );

describe("the person's words of a turn's message", () => {
  test("a request handed over is the person's, the reading after it the agent's", () => {
    const words = "why is the build red?\n\nPlease look at #12";
    const message = `${words}\n\nHow the conversation read the request above.\n${draftBlock(draft)}`;
    expect(
      turnWordsOf(
        { sequence: 1, message },
        { request: request(words), interpretation, proposals: [] },
      ),
    ).toEqual({ personMessage: words, brief });
  });

  test("a message that is the request itself, and a session that is no task, are the person's as they stand", () => {
    const message = `${head}${said("go")}`;
    for (const of of [request(message), null]) {
      expect(
        turnWordsOf(
          { sequence: 1, message },
          { request: of, interpretation, proposals: [] },
        ),
      ).toBeNull();
    }
  });

  test("a proposal's start: the reply alone, and none for its button", () => {
    const places = readPlacesBlock(reads);
    const short = `${PROPOSED_TASK_LINE}\n${draftBlock({ goal: draft.goal })}`;
    for (const [start, told] of [
      [head, brief],
      [short, { ...brief, doneWhen: null }],
    ] as const) {
      expect(
        opened(
          `${start}${said("check the cache")}${places}`,
          proposal({ repositoryReads: reads }),
        ),
      ).toEqual({ personMessage: "check the cache", brief: told });
      expect(
        opened(
          `${start}${places}`,
          proposal({ startedByReply: false, repositoryReads: reads }),
        ),
      ).toEqual({ personMessage: null, brief: told });
    }
    // The places were left out for the message's size.
    expect(
      opened(
        `${head}${said("check the cache")}`,
        proposal({ repositoryReads: reads }),
      ),
    ).toEqual({ personMessage: "check the cache", brief });
  });

  test.each(
    [true, false].flatMap((changes) =>
      [true, false].flatMap((repository) =>
        (["ko", "en", "ja", null] as const).map(
          (language) => [changes, repository, language] as const,
        ),
      ),
    ),
  )(
    "what a start says of its changes (%p), its repository (%p) and its language (%p) is no one's words, whatever its card shows by now",
    (changes, repository, language) => {
      const places = readPlacesBlock(reads);
      const start = proposedHead(draft, { changes, repository, language });
      for (const offered of ["I can look into it", ""]) {
        const of = proposal({ offered, repositoryReads: reads });
        expect(opened(`${start}${said("go")}${places}`, of)).toEqual({
          personMessage: "go",
          brief,
        });
        expect(opened(`${start}${places}`, of)).toEqual({
          personMessage: null,
          brief,
        });
      }
    },
  );

  test("what an earlier release's start said of its changes is no one's words either", () => {
    const start = proposedHead(
      draft,
      { changes: true, repository: true, language: "ko" },
      EARLIER_CHANGES_LINE,
    );
    expect(opened(`${start}${said("go")}`, proposal())).toEqual({
      personMessage: "go",
      brief,
    });
  });

  test("a start with no notes is the one an earlier release wrote", () => {
    expect(proposedHead(draft, NO_PROPOSAL_NOTES)).toBe(head);
  });

  test("a start whose thread may not be told the goal says what its card did, and nothing of the draft", () => {
    const card = { goal: "I can look into it", doneWhen: CARD_DONE_WHEN };
    const of = proposal();
    const start = `${PROPOSED_TASK_LINE}\n${draftBlock(card)}`;
    expect(opened(`${start}${said("go")}`, of)).toEqual({
      personMessage: "go",
      brief: card,
    });
    // An introduction's card shows the goal: only when it is done is held.
    const shown = proposal({ offered: draft.goal });
    const introduced = { goal: draft.goal, doneWhen: CARD_DONE_WHEN };
    expect(
      opened(`${PROPOSED_TASK_LINE}\n${draftBlock(introduced)}`, shown),
    ).toEqual({ personMessage: null, brief: introduced });
  });

  test("a session opened by an earlier release: its goal alone, then the reply", () => {
    const label = "What the person who started this said:";
    const told = { ...brief, doneWhen: null };
    expect(
      opened(`${draft.goal}\n\n${label}\ncheck the cache`, proposal()),
    ).toEqual({ personMessage: "check the cache", brief: told });
    expect(opened(draft.goal, proposal({ startedByReply: false }))).toEqual({
      personMessage: null,
      brief: told,
    });
  });

  test("a reply that writes the platform's own labels is kept whole", () => {
    const words = `see below${said("nested")}\n\n${PROPOSED_TASK_LINE}`;
    expect(opened(`${head}${said(words)}`, proposal())).toEqual({
      personMessage: words,
      brief,
    });
  });

  test("what does not match the stored proposal is shown as it is", () => {
    const other = proposal({ draft: { ...draft, goal: "something else" } });
    expect(opened(`${head}${said("go")}`, other)).toBeNull();
    // Words the proposal has no reply for.
    expect(
      opened(`${head}${said("go")}`, proposal({ startedByReply: false })),
    ).toBeNull();
    expect(opened(`${head}\n\nand more`, proposal())).toBeNull();
  });

  test("a later turn is told apart only when it came from the proposal's own message", () => {
    const task = (turnSequences: number[]) => ({
      request: request("the first task"),
      interpretation,
      proposals: [proposal({ startedByReply: false, turnSequences })],
    });
    const turn = { sequence: 4, message: head };
    expect(turnWordsOf(turn, task([1, 4]))).toEqual({
      personMessage: null,
      brief,
    });
    expect(turnWordsOf(turn, task([1]))).toBeNull();
    // A person who writes a proposal's goal wrote it.
    expect(
      turnWordsOf({ sequence: 4, message: draft.goal }, task([4])),
    ).toBeNull();
  });
});
