import type {
  Notice,
  NoticeAddress,
  NoticeAgent,
  NoticeFacts,
  NoticePerson,
} from "@werft-ai/contracts/notices";
import type { NewAdminFacts } from "../access-control/ports/identity-store.ts";
import type {
  MemberNotice,
  NoticedConversation,
} from "./ports/member-notice-store.ts";

/** By their id, or by the name an earlier release wrote alone. */
const person = (id: string | null | undefined, name: string): NoticePerson =>
  id ? { user: id } : { user: null, name };

const people = (names: readonly string[], ids: readonly string[] = []) =>
  names.map((name, index) => person(ids[index], name));

const agents = (
  names: readonly string[],
  ids: readonly string[] = [],
): NoticeAgent[] =>
  names.map((name, index) => ({ agent: ids[index] ?? "", name }));

const talkOf = (facts: NoticedConversation) => ({
  id: facts.short_id,
  agent: { agent: facts.agent_id, name: facts.agent_name },
});

const standsInSlack = ({ place, in_slack }: NoticedConversation) =>
  in_slack ?? place !== "web";

function ownerAdded(facts: NewAdminFacts): NoticeFacts<"owner_added"> {
  const { via, by_id, by_name } = facts;
  return {
    person: person(facts.owner_id, facts.owner_name),
    by: by_name === null ? null : person(by_id, by_name),
    via: via === "invite" || via === "own_invite" ? via : "role_change",
    you: via === "you_by_role_change" || via === "you_by_operator",
  };
}

function cancelled({
  facts,
}: Extract<MemberNotice, { kind: "conversation_deletion_cancelled" }>): Notice {
  const { hidden_id, returned = false } = facts;
  const talk = {
    id: facts.short_id,
    agent: { agent: facts.agent_id ?? "", name: facts.agent_name ?? null },
  };
  // An earlier release did not say who it is for: only who spoke in it was sure
  // to be given no id while it stays hidden. The rest read what suits both.
  const as =
    facts.told_as ??
    (hidden_id === null && !returned ? "speaker" : "primary_owner");
  const by = facts.by_id ? person(facts.by_id, "") : null;
  switch (as) {
    case "booker":
      return {
        kind: "your_deletion_cancelled",
        facts: { talk, hidden: returned ? null : hidden_id, by },
      };
    case "speaker":
      return {
        kind: "your_conversation_deletion",
        facts: { talk, in_slack: false, at: "", state: "cancelled", returned },
      };
    case "primary_owner":
      return {
        kind: "conversation_deletion",
        facts: {
          talk,
          hidden: hidden_id ?? "",
          by: person(null, ""),
          reason: "other",
          at: "",
          state: "cancelled",
          over: by,
          returned,
        },
      };
  }
}

/** The notice that the ledger's row is, as every place draws it. */
export function noticeOf(row: MemberNotice): Notice {
  switch (row.kind) {
    case "api_key_revoked":
      return { kind: row.kind, facts: { name: row.facts.key_name } };
    case "primary_owner_received": {
      const { from_id, from_name } = row.facts;
      return {
        kind: row.kind,
        facts: {
          from:
            from_id || from_name !== null
              ? person(from_id, from_name ?? "")
              : null,
          by_operator: from_name === null,
        },
      };
    }
    case "primary_owner_given":
      return {
        kind: row.kind,
        facts: {
          to: person(row.facts.to_id, row.facts.to_name),
          by_operator: row.facts.by === "operator",
        },
      };
    case "login_method_linked":
    case "login_method_unlinked":
      return {
        kind: "login_method_changed",
        facts: {
          method: row.facts.method,
          change: row.kind === "login_method_linked" ? "linked" : "unlinked",
        },
      };
    case "password_by_operator":
      return {
        kind: "login_method_changed",
        facts: {
          method: null,
          change: row.facts.changed ? "operator_changed" : "operator_set",
        },
      };
    case "admin_added":
      return { kind: "owner_added", facts: ownerAdded(row.facts) };
    case "member_access_ended": {
      const { facts } = row;
      const who = person(facts.member_id, facts.member_name);
      return {
        kind: row.kind,
        facts:
          facts.how === "disabled"
            ? {
                person: who,
                how: facts.how,
                agents: agents(facts.agents, facts.agent_ids),
                invites: facts.invites,
              }
            : facts.how === "blocked"
              ? {
                  person: who,
                  how: facts.how,
                  ...(facts.primary_owner && { primary_owner: true }),
                }
              : { person: who, how: facts.how },
      };
    }
    case "company_accounts_off": {
      const {
        provider_id: _,
        provider_name,
        disabled_ids,
        blocked_ids,
        blocked_primary_owner,
        blocked_primary_owner_id,
        agent_ids,
        address_ids,
        ...facts
      } = row.facts;
      const holders = new Map(Object.entries(address_ids ?? {}));
      const addresses = (of: readonly string[] = []): NoticeAddress[] =>
        of.map((mail) => ({ holder: holders.get(mail) ?? "", mail }));
      return {
        kind: row.kind,
        facts: {
          ...facts,
          unmatched: addresses(facts.unmatched),
          held: addresses(facts.held),
          held_off: addresses(facts.held_off),
          unlinked: addresses(facts.unlinked),
          unlinked_off: addresses(facts.unlinked_off),
          primary_owner: addresses(facts.primary_owner),
          renamed: addresses(facts.renamed),
          unnumbered: addresses(facts.unnumbered),
          sign_in_changed: addresses(facts.sign_in_changed),
          stuck: addresses(facts.stuck),
          from: provider_name,
          disabled: people(facts.disabled, disabled_ids),
          blocked: people(facts.blocked, blocked_ids),
          ...(blocked_primary_owner !== undefined && {
            blocked_primary_owner: person(
              blocked_primary_owner_id,
              blocked_primary_owner,
            ),
          }),
          agents: agents(facts.agents, agent_ids),
        },
      };
    }
    case "company_accounts_unread":
      return {
        kind: row.kind,
        facts: {
          from: row.facts.provider_name,
          provider: row.facts.provider_id,
          since: row.facts.since,
        },
      };
    case "app_disconnected":
      return {
        kind: "slack_app_disconnected",
        facts: {
          by:
            row.facts.by_name === null
              ? null
              : person(row.facts.by_id, row.facts.by_name),
        },
      };
    case "conversation_hidden_yours":
      return {
        kind: "your_conversation_hidden",
        facts: { talk: talkOf(row.facts), in_slack: standsInSlack(row.facts) },
      };
    case "conversation_deletion_scheduled": {
      const { facts } = row;
      return {
        kind: "conversation_deletion",
        facts: {
          talk: talkOf(facts),
          hidden: facts.hidden_id,
          by: person(facts.booker_id, facts.booker_name),
          reason: facts.reason_written ? "written" : facts.reason,
          at: facts.delete_after,
          state: "booked",
        },
      };
    }
    case "conversation_deletion_scheduled_yours":
      return {
        kind: "your_conversation_deletion",
        facts: {
          talk: talkOf(row.facts),
          in_slack: standsInSlack(row.facts),
          at: row.facts.delete_after,
          state: "booked",
        },
      };
    case "conversation_deletion_cancelled":
      return cancelled(row);
    case "conversation_deletions_released":
      return { kind: "deletions_released", facts: row.facts };
    case "slack_apps_to_approve":
      return { kind: row.kind, facts: row.facts };
    case "malicious_package_found":
    case "malicious_package_taken":
      return {
        kind: "malicious_package",
        facts: { ...row.facts, mine: row.kind === "malicious_package_taken" },
      };
    case "memory_secrets_found":
      return {
        kind: row.kind,
        facts: {
          files: row.facts.files.map(
            ({ agent_id, agent_name, document_id, ...file }) => ({
              ...file,
              agent: { agent: agent_id, name: agent_name },
              document: document_id,
            }),
          ),
          more: row.facts.more,
        },
      };
    case "test":
      return { kind: row.kind, facts: row.facts };
  }
}
