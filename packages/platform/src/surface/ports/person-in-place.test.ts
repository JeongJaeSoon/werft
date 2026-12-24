import { describe, expect, test } from "bun:test";
import type { ChannelMembership } from "./channel-member-checkable.ts";
import {
  type PeoplePlace,
  type PlacePerson,
  personInPlace,
} from "./person-in-place.ts";

const PERSON = "a11ce000-0000-7000-8000-000000000001";
const OTHER = "b0b00000-0000-7000-8000-000000000002";
const user: PlacePerson = { kind: "user", id: PERSON };
const slack = (installationId: string | null): PlacePerson => ({
  kind: "slack_user",
  id: "U1",
  installationId,
});
const open: PeoplePlace = { kind: "channel", channelId: "C1", private: false };
const closed: PeoplePlace = { kind: "channel", channelId: "C1", private: true };
const dmOf = (personUserId: string): PeoplePlace => ({
  kind: "dm",
  personUserId,
});

async function ask(
  place: PeoplePlace,
  person: PlacePerson,
  answer: ChannelMembership,
) {
  const asked: unknown[] = [];
  const got = await personInPlace(
    {
      membership: async (question) => {
        asked.push(question);
        return answer;
      },
      slackMembership: async (question) => {
        asked.push(question);
        return answer;
      },
    },
    { workspaceId: "w", agentId: "a", place, person },
  );
  return { got, asked };
}

describe("whether a person is in a place now", () => {
  test.each([
    ["a public channel, a Werft user", open, user, "open"],
    ["a public channel, a Slack account", open, slack("i"), "open"],
    ["the person's own DM", dmOf(PERSON), user, "member"],
    ["it in capitals", dmOf(PERSON.toUpperCase()), user, "member"],
    ["someone else's DM", dmOf(OTHER), user, "not_member"],
    ["a DM, a Slack account", dmOf(PERSON), slack("i"), "not_member"],
    [
      "a private channel, a Slack account of no known install",
      closed,
      slack(null),
      "unconfirmed",
    ],
  ] as const)("%s: answered with no one asked", async (_, place, who, want) => {
    expect(await ask(place, who, "member")).toEqual({ got: want, asked: [] });
  });

  test.each(["member", "not_member", "unconfirmed"] as const)(
    "a private channel answers %s as its member list does, of the person it was asked about",
    async (answer) => {
      const channel = { workspaceId: "w", agentId: "a", channelId: "C1" };
      expect(await ask(closed, user, answer)).toEqual({
        got: answer,
        asked: [{ ...channel, userId: PERSON }],
      });
      expect(await ask(closed, slack("i"), answer)).toEqual({
        got: answer,
        asked: [{ ...channel, installationId: "i", slackUserId: "U1" }],
      });
    },
  );
});
