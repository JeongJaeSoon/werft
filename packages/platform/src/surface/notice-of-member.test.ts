import { expect, test } from "bun:test";
import { noticeTo } from "@werft-ai/contracts/notices";
import { noticeOf } from "./notice-of-member.ts";
import {
  MEMBER_NOTICE_TO,
  type MemberNotice,
} from "./ports/member-notice-store.ts";

type FactsOf<K extends MemberNotice["kind"]> = Extract<
  MemberNotice,
  { kind: K }
>["facts"];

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
const ROWS: { [K in MemberNotice["kind"]]: FactsOf<K> } = {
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
  test: {},
};

test("[보안] each kind of the ledger is for the same person as the notice it is drawn from", () => {
  const drawnFor = Object.fromEntries(
    Object.entries(ROWS).map(([kind, facts]) => [
      kind,
      noticeTo(noticeOf({ kind, facts } as MemberNotice)),
    ]),
  );
  expect(drawnFor).toEqual({ ...MEMBER_NOTICE_TO });
});
