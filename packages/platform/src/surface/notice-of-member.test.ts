import { expect, test } from "bun:test";
import { noticeTo } from "@werft-ai/contracts/notices";
import { noticeOf } from "./notice-of-member.ts";
import {
  MEMBER_NOTICE_TO,
  type MemberNotice,
  type NoticedConversation,
} from "./ports/member-notice-store.ts";

const talk = {
  agent_id: "agent-1",
  agent_name: "Deployer",
  place: "web",
  short_id: "1a2b3c4d",
} as const;
const taken = { name: "left-pad", version: "1.3.0" };
const nobody = {
  disabled: [],
  blocked: [],
  unmatched: [],
  held: [],
  held_off: [],
  unlinked: [],
  unlinked_off: [],
  primary_owner: [],
  renamed: [],
  unnumbered: [],
  sign_in_changed: [],
  stuck: [],
  agents: [],
};

/** One row of every kind of the ledger; one left out does not compile. */
const ROWS: { [Row in MemberNotice as Row["kind"]]: Row["facts"] } = {
  api_key_revoked: { key_name: "deploy script" },
  primary_owner_received: { from_name: "Mina" },
  primary_owner_given: { to_name: "Mina", by: "operator" },
  login_method_linked: { method: "google" },
  login_method_unlinked: { method: "google" },
  password_by_operator: { changed: true },
  admin_added: { via: "invite", owner_name: "Mina", by_name: null },
  member_access_ended: {
    how: "disabled",
    member_name: "Mina",
    agents: [],
    invites: 0,
  },
  company_accounts_off: {
    ...nobody,
    provider_id: "okta",
    provider_name: "Okta",
    disabled: ["Mina"],
    invites: 0,
  },
  company_accounts_unread: {
    provider_id: "okta",
    provider_name: "Okta",
    since: "2026-12-30T00:00:00.000Z",
  },
  app_disconnected: { by_name: "Mina" },
  conversation_hidden_yours: talk,
  conversation_deletion_scheduled: {
    ...talk,
    hidden_id: "hidden-1",
    booker_name: "Mina",
    requester_name: null,
    reason: "other",
    reason_written: false,
    delete_after: "2026-12-30T00:00:00.000Z",
  },
  conversation_deletion_scheduled_yours: {
    ...talk,
    delete_after: "2026-12-30T00:00:00.000Z",
  },
  conversation_deletion_cancelled: {
    hidden_id: null,
    short_id: talk.short_id,
    told_as: "speaker",
  },
  conversation_deletions_released: { count: 2 },
  slack_apps_to_approve: { count: 2 },
  malicious_package_found: taken,
  malicious_package_taken: taken,
  memory_secrets_found: { files: [], more: 0 },
  test: {},
};

test("what was written may stand in Slack as the ledger says, and by its place where an earlier release did not", () => {
  const inSlack = (facts: Pick<NoticedConversation, "place" | "in_slack">) =>
    noticeOf({
      kind: "conversation_hidden_yours",
      facts: { ...talk, ...facts },
    }).facts;
  expect(inSlack({ place: "dm", in_slack: false })).toMatchObject({
    in_slack: false,
  });
  expect(inSlack({ place: "web", in_slack: true })).toMatchObject({
    in_slack: true,
  });
  expect(inSlack({ place: "dm" })).toMatchObject({ in_slack: true });
  expect(inSlack({ place: "web" })).toMatchObject({ in_slack: false });
});

test("an address is its member's where the ledger says whose it is", () => {
  const member = crypto.randomUUID();
  const facts = {
    ...ROWS.company_accounts_off,
    held: ["mina@example.com", "constructor"],
    stuck: ["mina@example.com"],
    address_ids: { "mina@example.com": member },
  };
  const drawn = noticeOf({ kind: "company_accounts_off", facts });
  const mina = { holder: member, mail: "mina@example.com" };
  expect(drawn.facts).toMatchObject({
    held: [mina, { holder: "", mail: "constructor" }],
    stuck: [mina],
  });
  expect(drawn.facts).not.toHaveProperty("address_ids");
});

test("[보안] each kind of the ledger is for the same person as the notice it is drawn from", () => {
  const drawnFor = Object.fromEntries(
    Object.entries(ROWS).map(([kind, facts]) => [
      kind,
      noticeTo(noticeOf({ kind, facts } as MemberNotice)),
    ]),
  );
  expect(drawnFor).toEqual({ ...MEMBER_NOTICE_TO });
});
