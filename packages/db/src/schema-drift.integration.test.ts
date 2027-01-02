import { afterEach, expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readBaseline } from "./migration-journal.ts";
import * as schema from "./schema.ts";
import {
  diffCatalogs,
  type Execute,
  readCatalog,
  schemaStatements,
} from "./schema-drift.ts";

const integrationTest = testDatabaseUrl() ? test : test.skip;

// What the migrations hold that schema.ts cannot declare: Drizzle has no
// syntax for functions or triggers, so these are written by hand in SQL, and
// so is an index whose predicate calls one of those functions.
// Listed exactly, so a migration that loses, disables or rewrites one fails
// as well; a migration that changes one on purpose updates its line here.
const HAND_WRITTEN = [
  // An agent's managing team keeps an active member; checked at commit.
  "constraint agents.agents_managing_team_keep_one TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // An agent is made with a manager row; checked at commit.
  "constraint agents.agents_start_with_admin TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // 0549: older rows may hold a host past 253 characters, so the CHECK is added
  // NOT VALID and never validated; retention deletes those rows.
  "constraint egress_denials.egress_denials_host_check CHECK ((char_length(host) <= 253)) NOT VALID",
  "constraint member_team_members.member_team_members_keep_one TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint member_team_members.team_managers_keep_one TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint member_teams.member_teams_keep_one TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // Every workspace keeps a live owner; checked at commit.
  "constraint memberships.memberships_keep_admin_delete TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint memberships.memberships_keep_admin_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // 0671: the workspace's primary owner stays a live owner; checked at commit.
  "constraint memberships.memberships_keep_primary_owner_delete TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint memberships.memberships_keep_primary_owner_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // 0226: a state write marks the session's Slack thread status due at commit.
  "constraint pending_requests.pending_requests_slack_thread_status_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint pending_requests.pending_requests_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint provider_connections.provider_connections_console_value TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // 0236: a push intent or pull request stage change does the same.
  "constraint push_intents.push_intents_slack_thread_status_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint push_intents.push_intents_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint push_requests.push_requests_slack_thread_status_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint push_requests.push_requests_slack_thread_status_pr_state TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint push_requests.push_requests_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint session_links.session_links_slack_thread_status_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint session_links.session_links_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint sessions.sessions_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint turns.turns_charge_storage TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // turn_settled_totals: a settled turn is summed at commit.
  "constraint turns.turns_settled_count_delete TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint turns.turns_settled_count_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint turns.turns_settled_count_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint turns.turns_slack_thread_status_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint turns.turns_slack_thread_status_update TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint users.users_keep_admin TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint users.users_keep_admin_insert TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint users.users_keep_primary_owner TRIGGER DEFERRABLE INITIALLY DEFERRED",
  "constraint workspaces.workspaces_primary_owner_is_admin TRIGGER DEFERRABLE INITIALLY DEFERRED",
  // The workspace's own Slack app is no agent's identity.
  "function agent_identities_refuse_system_app() trigger language plpgsql volatility=v parallel=u body md5 3e76c7b5c2e0737902a4253dbdaabb59",
  // 0137, 0139, 0255: agent versions, releases and their audit rows are
  // insert-only; a release takes its first approval and its first spec.
  "function agent_releases_approve_once() trigger language plpgsql volatility=v parallel=u body md5 db737d5f3eaabc9ffd18e671ab6bd4da",
  // Which team managed an agent when, written as the agent's team changes.
  "function agent_team_periods_follow() trigger language plpgsql volatility=v parallel=u body md5 599bcd7dd1124347f321ee8382f51d4c",
  // 0442: a set_agent_workspace_mcp receipt, whichever release wrote it,
  // carries its word into the off pairs.
  "function agent_workspace_mcp_receipt_word() trigger language plpgsql volatility=v parallel=u body md5 5928f62983394c4dd1c2eab6714ec4fb",
  // An agent never becomes the assistant, nor the assistant an agent, and the
  // assistant's row keeps the archived team it is given.
  "function agents_keep_kind() trigger language plpgsql volatility=v parallel=u body md5 39f98e6d9fa94db8624fe41e6bebde92",
  "function assistant_names_archived_team() trigger language plpgsql volatility=v parallel=u body md5 ef4440e4608f66331b3bea8b14e07ab1",
  "trigger CREATE TRIGGER assistant_names_archived_team BEFORE INSERT ON public.agents FOR EACH ROW WHEN ((new.kind = 'assistant'::text)) EXECUTE FUNCTION assistant_names_archived_team() enabled=O",
  "function agents_reject_mutation() trigger language plpgsql volatility=v parallel=u body md5 f434237a3126c21bab918af2558fbc88",
  // An agent is made with a manager row; checked at commit. The assistant has none.
  "function agents_start_with_admin() trigger language plpgsql volatility=v parallel=u body md5 4ff5dacf72d9e356ab8161b0873c5729",
  // The rows the assistant never has, and its sessions, which stay private.
  "function assistant_refuses_row() trigger language plpgsql volatility=v parallel=u body md5 f1648c80dde2a1b31b2a6120e5e0659d",
  "function session_shares_keep_assistant_private() trigger language plpgsql volatility=v parallel=u body md5 af8e758044b92ead5c14b39241c4edb6",
  "trigger CREATE TRIGGER agent_admin_teams_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON public.agent_admin_teams FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER agent_admins_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON public.agent_admins FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER agent_github_settings_not_of_assistant BEFORE INSERT ON public.agent_github_settings FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER agent_handoffs_not_to_assistant BEFORE INSERT OR UPDATE OF receiver_agent_id ON public.agent_handoffs FOR EACH ROW EXECUTE FUNCTION assistant_refuses_row('receiver_agent_id') enabled=O",
  "trigger CREATE TRIGGER api_connection_keys_not_of_assistant BEFORE INSERT OR UPDATE OF subject ON public.api_connection_keys FOR EACH ROW WHEN ((new.subject ~ '^agent:[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'::text)) EXECUTE FUNCTION assistant_refuses_row('subject') enabled=O",
  "trigger CREATE TRIGGER api_keys_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id ON public.api_keys FOR EACH ROW WHEN ((new.agent_id IS NOT NULL)) EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER conversations_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, kind ON public.conversations FOR EACH ROW WHEN ((new.kind <> 'dm'::text)) EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER memory_folders_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, kind ON public.memory_folders FOR EACH ROW WHEN ((new.kind <> 'person'::text)) EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER session_shares_keep_assistant_private BEFORE INSERT OR UPDATE OF scope ON public.session_shares FOR EACH ROW WHEN ((new.scope <> 'private'::text)) EXECUTE FUNCTION session_shares_keep_assistant_private() enabled=O",
  "trigger CREATE TRIGGER surface_bindings_not_of_assistant BEFORE INSERT OR UPDATE OF agent_id, surface_kind ON public.surface_bindings FOR EACH ROW WHEN (((new.surface = 'slack'::text) AND (new.surface_kind IS DISTINCT FROM 'dm'::text))) EXECUTE FUNCTION assistant_refuses_row('agent_id') enabled=O",
  "trigger CREATE TRIGGER workspace_mcp_connections_not_of_assistant BEFORE INSERT OR UPDATE OF subject ON public.workspace_mcp_connections FOR EACH ROW WHEN ((new.subject ~ '^agent:[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'::text)) EXECUTE FUNCTION assistant_refuses_row('subject') enabled=O",
  // 0255: a restore names only checkpoints it verified.
  "function assert_checkpoint_restore_verified(retained text[]) void language plpgsql volatility=v parallel=u body md5 64da19d35e4bc31cabef612fb0cf91cf",
  // 0572: once the export has started, an audit row is marked for export as
  // it is written, and its mark comes down only with the bundle that holds
  // it; the start waits for a table's writes under way, and only the backlog
  // moves on over the rows from before. All by the owner's right, and PUBLIC
  // may not run them.
  "function audit_export_backlog(p_table_name text, p_max_rows integer) TABLE(marked integer, done boolean) language plpgsql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp body md5 16b72b5931044321d2fee4fa21677a4d",
  // The export's own: a bundle goes in only with a proof made with the export's key.
  "function audit_export_confirm(p_bundle text, p_proof text) integer language plpgsql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp body md5 ea28b55dc2348e2968d886d748d9d880",
  "function audit_export_key_matches(p_text text, p_proof text) boolean language sql volatility=s parallel=u security definer set search_path=pg_catalog, pg_temp body md5 84fb559c2b912eb5b408bc3b08f27982",
  "function audit_export_mark() trigger language plpgsql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp body md5 5f40c8bad3425fdc7bc9a616e24dfb43",
  "function audit_export_start(p_table_name text) void language plpgsql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp,lock_timeout=200ms body md5 7a8d60789859ff2e1611427326253b87",
  // 0602: a count that goes up marks its decision row for the audit export
  // again, by the owner's right; PUBLIC may not run it.
  "function authz_decision_repeats_audit_export_mark() trigger language plpgsql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp body md5 2f7f538cfd43f576a1b28f2c59af0eba",
  // 0602: the count of a read only goes up, and what it counts never changes.
  "function authz_decision_repeats_count_up() trigger language plpgsql volatility=v parallel=u body md5 1a7b8f99d0069cb3aefa2d413d5aee3f",
  // The rows of an audit table past retention, deleted by the owner's right
  // for a caller that may not delete there; PUBLIC may not run it. Its twin
  // for tool_call_audits is below.
  "function authz_decisions_expire(integer) SETOF uuid language sql volatility=v parallel=u security definer strict set search_path=pg_catalog, pg_temp body md5 6c04e7ee59d15356e86f7a66ee35aa99",
  "function authz_decisions_refuse_update() trigger language plpgsql volatility=v parallel=u body md5 f3f5febb7e684f1ec6da6675a5dc196c",
  // 0225: every installation settings write raises the one generation.
  "function bump_settings_generation() trigger language plpgsql volatility=v parallel=u body md5 ac57fd6125a65fb817be211cdd37b454",
  // 0304: the installation catalog MCP is retired; its rows, selections and
  // the cards naming it are refused.
  "function card_names_catalog_mcp(card jsonb) boolean language sql volatility=i parallel=u body md5 9295a5cc33c6e789f4e9a3fbec017c13",
  // 0201: counters kept by statement triggers, so /metrics and the usage
  // panel read a few rows instead of aggregating their source tables.
  "function checkpoint_output_objects_add() trigger language plpgsql volatility=v parallel=u set enable_seqscan=off body md5 12b46065dfe5eb5ef1ee314816133e71",
  "function checkpoint_output_objects_clear() trigger language plpgsql volatility=v parallel=u body md5 dbef021522410ff4a0caef67dd9503f0",
  "function checkpoint_output_objects_forget() trigger language plpgsql volatility=v parallel=u body md5 1475242b94f49467838a4e0dcd12700e",
  "function checkpoint_output_objects_recount(affected uuid[]) void language plpgsql volatility=v parallel=u set enable_seqscan=off body md5 7feb5d0e1390b9bd183063c453496e88",
  "function checkpoint_output_objects_release() trigger language plpgsql volatility=v parallel=u set enable_seqscan=off body md5 f9c1384d33099e58aafbf4c3e1895063",
  // 0375: a remembered bundle verdict goes with its checkpoint and with the
  // checkpoints it builds on, whichever write removes them.
  "function checkpoints_forget_bundle_verdicts() trigger language plpgsql volatility=v parallel=u body md5 51ee9d3f7a50cb11454d910627e52424",
  // A talk is in a channel and in no thread, whatever an older image sets.
  "function conversation_topics_keep_floor() trigger language plpgsql volatility=v parallel=u body md5 3959754aaedc754ed50d05e65f9f6c51",
  // 0143: an agent identity's credential name is never an agent's.
  "function credential_bindings_exclusive_target() trigger language plpgsql volatility=v parallel=u body md5 55270e3870adbfee5a5edd2ab0daf6a8",
  // A booked deletion called off leaves nothing for the next one.
  "function hidden_conversations_end_booking() trigger language plpgsql volatility=v parallel=u body md5 c965a57144854b3d5b9330d45dd719de",
  // 0634: an inbound event row changes once, to how it ended.
  "function inbound_events_settle_once() trigger language plpgsql volatility=v parallel=u body md5 b8119fa46401f7e43eced61a86712379",
  // 0410: the two procfs files that list the database server's addresses,
  // read by the owner's right for a caller that has none; PUBLIC may not run it.
  "function installation_database_network_files() TABLE(fib_trie text, if_inet6 text) language sql volatility=v parallel=u security definer set search_path=pg_catalog, pg_temp body md5 6d8068ac8b3e6260a227f164172d6ca0",
  // 0624, 0670: a launch plan changes only its fill-once columns, each once.
  "function launch_plans_fill_once() trigger language plpgsql volatility=v parallel=u body md5 12100168869ab4876730696c2bd82732",
  // An agent's managing team keeps an active member; checked at commit.
  "function managing_team_keep_one() trigger language plpgsql volatility=v parallel=u body md5 1f20e834b074f4d1522608d2b27c06c9",
  // An account just made an owner is held until that commits.
  "function memberships_hold_new_admin() trigger language plpgsql volatility=v parallel=u body md5 783b0760f3dae5024868ab54cc1461fc",
  // Every workspace keeps a live owner; checked at commit.
  "function memberships_keep_admin() trigger language plpgsql volatility=v parallel=u body md5 67bb4547dbd3459602904f768671ea66",
  // 0299, 0433, 0455: a memory revision's content never changes, but once erased.
  "function memory_revisions_immutable() trigger language plpgsql volatility=v parallel=u body md5 0921fa2c9f677df04e178f83c138d771",
  // 0291: a decision model turned on with none other on starts the judging window.
  "function primary_owner_stays_admin() trigger language plpgsql volatility=v parallel=u body md5 efb37f941b5fd3e93ea31edc9a7123f0",
  "function provider_connections_judging_since() trigger language plpgsql volatility=v parallel=u body md5 7e25c026fad58f740bc09a4cd195d22c",
  "function provider_usage_totals_add() trigger language plpgsql volatility=v parallel=u body md5 f7d73d0c7ca4ac0eace2bf8d0132093f",
  "function provider_usage_totals_clear() trigger language plpgsql volatility=v parallel=u body md5 85a0b1f735cb692332ac4baaa297ba69",
  "function provider_usage_totals_recount() trigger language plpgsql volatility=v parallel=u body md5 523bf52f19be1d2a568bafcdd36f2151",
  // 0285: a binding written after a credential carry is stored as the new one.
  "function push_requests_carried_binding() trigger language plpgsql volatility=v parallel=u body md5 1465c4cb3cdcbef3ad8805665fceb678",
  // 0000: the queue's admission count.
  "function queue_unassigned_session_count() double precision language sql volatility=s parallel=u body md5 77ab23e0fa3455549b846ff0e7980c2a",
  "function refuse_catalog_mcp_write() trigger language plpgsql volatility=v parallel=u body md5 e8ec9e5377b643dbb783aed17b4548c5",
  // 0172: a system pause's reason is cleared once the session leaves it.
  "function sessions_clear_pause_reason() trigger language plpgsql volatility=v parallel=u body md5 42f7916898b6ee5d3ea948c318a3d61c",
  // 0127, capped by 0129: a session's provider tokens are counted as usage
  // rows are inserted; usage_breakdown_rollup also keeps session_model_usage.
  "function sessions_count_provider_tokens() trigger language plpgsql volatility=v parallel=u body md5 e8e33b91b9024da0b330422f2e2421a1",
  // 0259, 0270: a live session of a release needs a spec pin on its model.
  "function sessions_pin_required() trigger language plpgsql volatility=v parallel=u body md5 8c7a7d0511d31a3e8cb3167922d9b680",
  // 0273: entering paused stamps the workspace TTL's clock, leaving clears it.
  "function sessions_track_paused_at() trigger language plpgsql volatility=v parallel=u body md5 b076ce49aab13242b12bab969eadca0e",
  // 20270102114153: entering a recovery wait stamps when it began, leaving clears it.
  "function sessions_track_recovery_since() trigger language plpgsql volatility=v parallel=u body md5 f5a144e5fc3c49202c358449b6a3b438",
  // 20270101190504: left with no worker stamps the workspace TTL's clock, having one clears it.
  "function sessions_track_rested_at() trigger language plpgsql volatility=v parallel=u body md5 389e2811a65b7af48f55f2f45c038ae4",
  // 20261226050124: takes the old figures of a corrected usage row back off its session.
  "function sessions_uncount_provider_tokens() trigger language plpgsql volatility=v parallel=u body md5 4b8b873b9efedd07a067ef3ee8908323",
  "function settings_console_value_check() trigger language plpgsql volatility=v parallel=u body md5 e883e3d7e91c7d7d3c2696f163ccb436",
  // 0300: a live owner lost outdates every setup link issued before.
  "function setup_link_epoch_bump() trigger language plpgsql volatility=v parallel=u body md5 386ede13af30baad69f5769e44fcff23",
  "function slack_thread_status_of_row() trigger language plpgsql volatility=v parallel=u body md5 82b785c73c74e41ac9d4ca426506e7d3",
  "function slack_thread_status_of_session() trigger language plpgsql volatility=v parallel=u body md5 2dfe6ae6f5da387e822bf624ebaeb999",
  "function slack_thread_status_touch(session uuid) void language sql volatility=v parallel=u body md5 c4d8bde1fd53798d7cd4a18e5187512f",
  "function slack_uninstall_purges_refuse_delete() trigger language plpgsql volatility=v parallel=u body md5 10f6e9d9e33b3ea9639b08386e5dc478",
  // 0107: retained input is charged to storage_usage; storage_charge_at_commit
  // moved the charge to the commit and holds it to the limit there.
  "function storage_usage_charge_turn() trigger language plpgsql volatility=v parallel=u body md5 6bd3ddd860cb51581176ce4a1d482abd",
  "function team_managers_keep_one() trigger language plpgsql volatility=v parallel=u body md5 098898b7c8b9aacd1eec358e9ce7b73f",
  "function tool_call_audits_expire(integer) SETOF uuid language sql volatility=v parallel=u security definer strict set search_path=pg_catalog, pg_temp body md5 6c04e7ee59d15356e86f7a66ee35aa99",
  "function tool_call_audits_refuse_update() trigger language plpgsql volatility=v parallel=u body md5 7974f1b42d74d104e14687c272e81d7b",
  "function tool_call_outcomes_add() trigger language plpgsql volatility=v parallel=u body md5 658a9e9cf14c49d749ab3d2d896981e9",
  "function tool_call_outcomes_clear() trigger language plpgsql volatility=v parallel=u body md5 4a1a849f5fa78d7ae7af0811e384d367",
  "function tool_call_outcomes_move() trigger language plpgsql volatility=v parallel=u body md5 82bf46a170d219511ff317b80c5fbedc",
  "function tool_call_outcomes_recount() trigger language plpgsql volatility=v parallel=u body md5 6c067f1329647fde76975f2d42ad57b4",
  // 0170: tool_call_days' duration histogram, filled and summed in SQL.
  "function tool_hist(integer, integer) integer[] language internal volatility=i parallel=u body md5 3eb6d2f5e7ee95ed566dd6cdda54dac3",
  "function tool_hist_add(a integer[], b integer[]) integer[] language sql volatility=i parallel=s body md5 06b5f26e393c4c8ceab73150900e0667",
  "function tool_hist_step(state integer[], bucket integer, delta integer) integer[] language sql volatility=i parallel=s body md5 20e7f2741f305c44a7febf7acc1b90ff",
  "function tool_hist_sum(integer[]) integer[] language internal volatility=i parallel=u body md5 3eb6d2f5e7ee95ed566dd6cdda54dac3",
  "function tool_ms_bucket(ms bigint) integer language sql volatility=i parallel=s body md5 6a2f107430551d1a26c5afd7b02f7985",
  "function turn_settled_totals_clear() trigger language plpgsql volatility=v parallel=u body md5 2a1625f52c943de997077f4bcca577d0",
  "function turn_settled_totals_count() trigger language plpgsql volatility=v parallel=u body md5 b63d489c8aa401aa47ea3f71f9152d71",
  "function turn_settled_upto(started_at timestamp with time zone, ended_at timestamp with time zone) integer language sql volatility=i parallel=s body md5 1f9608be8361fdd1c3852969a9b83a07",
  // A person's name keeps no email address.
  "function users_name_without_email() trigger language plpgsql volatility=v parallel=u body md5 1ca65522e94184e308132fdbed1e9870",
  "function version_names_catalog_mcp(version_id uuid) boolean language sql volatility=s parallel=u body md5 dbdc479590ff6c2047bb6f3c08f5298b",
  "function worker_credentials_carried_binding() trigger language plpgsql volatility=v parallel=u body md5 c177fc2107e2ae0bb773a103bc2b5a5f",
  // 0718: an unchecked workspace MCP server takes no connection.
  "function workspace_mcp_connections_checked_server() trigger language plpgsql volatility=v parallel=u body md5 6d2f14f31773dbe86e8bebf60c4bddfe",
  "function workspaces_hold_primary_owner() trigger language plpgsql volatility=v parallel=u body md5 2e2c3f7aa2477136545cb906a7f8209c",
  "function workspaces_put_off_deletions() trigger language plpgsql volatility=v parallel=u body md5 5d5366dc1c5c3cb4e85747ae48e9b5c2",
  // An agent's managing team keeps an active member; checked at commit.
  "trigger CREATE CONSTRAINT TRIGGER agents_managing_team_keep_one AFTER UPDATE OF managing_team_id ON public.agents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION managing_team_keep_one() enabled=O",
  // An agent is made with a manager row; checked at commit.
  "trigger CREATE CONSTRAINT TRIGGER agents_start_with_admin AFTER INSERT ON public.agents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION agents_start_with_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER member_team_members_keep_one AFTER DELETE OR UPDATE OF removed_at, team_id, user_id ON public.member_team_members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION managing_team_keep_one() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER member_teams_keep_one AFTER UPDATE OF archived_at ON public.member_teams DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION managing_team_keep_one() enabled=O",
  // Every workspace keeps a live owner; checked at commit.
  "trigger CREATE CONSTRAINT TRIGGER memberships_keep_admin_delete AFTER DELETE ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION memberships_keep_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER memberships_keep_admin_update AFTER UPDATE OF role, disabled_at, workspace_id, user_id ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL) AND ((new.role IS DISTINCT FROM 'owner'::text) OR (new.disabled_at IS NOT NULL) OR (new.workspace_id IS DISTINCT FROM old.workspace_id) OR (new.user_id IS DISTINCT FROM old.user_id)))) EXECUTE FUNCTION memberships_keep_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER memberships_keep_primary_owner_delete AFTER DELETE ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION primary_owner_stays_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER memberships_keep_primary_owner_update AFTER UPDATE OF role, disabled_at, workspace_id, user_id ON public.memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION primary_owner_stays_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER pending_requests_slack_thread_status_insert AFTER INSERT ON public.pending_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER pending_requests_slack_thread_status_update AFTER UPDATE ON public.pending_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.resolved_at IS DISTINCT FROM new.resolved_at) OR (old.answered_at IS DISTINCT FROM new.answered_at) OR (old.parked_at IS DISTINCT FROM new.parked_at) OR (old.expires_at IS DISTINCT FROM new.expires_at))) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER provider_connections_console_value AFTER INSERT ON public.provider_connections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.origin = 'console'::text)) EXECUTE FUNCTION settings_console_value_check('connection') enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER push_intents_slack_thread_status_insert AFTER INSERT ON public.push_intents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER push_intents_slack_thread_status_update AFTER UPDATE ON public.push_intents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_insert AFTER INSERT ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_pr_state AFTER UPDATE ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.pr_state IS DISTINCT FROM new.pr_state)) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER push_requests_slack_thread_status_update AFTER UPDATE ON public.push_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.state IS DISTINCT FROM new.state)) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER session_links_slack_thread_status_insert AFTER INSERT ON public.session_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.session_id IS NOT NULL)) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER session_links_slack_thread_status_update AFTER UPDATE ON public.session_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.session_id IS NOT NULL) AND ((old.session_id IS DISTINCT FROM new.session_id) OR (old.revoked_at IS DISTINCT FROM new.revoked_at) OR (old.muted IS DISTINCT FROM new.muted)))) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER sessions_slack_thread_status_update AFTER UPDATE ON public.sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.admission_state IS DISTINCT FROM new.admission_state) OR (old.execution_revoked_at IS DISTINCT FROM new.execution_revoked_at) OR (old.checkpoint_revision IS DISTINCT FROM new.checkpoint_revision))) EXECUTE FUNCTION slack_thread_status_of_session() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER team_managers_keep_one AFTER DELETE OR UPDATE OF role, removed_at, team_id, user_id ON public.member_team_members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.role = 'manager'::text) AND (old.removed_at IS NULL))) EXECUTE FUNCTION team_managers_keep_one() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_charge_storage AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION storage_usage_charge_turn() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_settled_count_delete AFTER DELETE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) EXECUTE FUNCTION turn_settled_totals_count() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_settled_count_insert AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) EXECUTE FUNCTION turn_settled_totals_count() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_settled_count_update AFTER UPDATE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text])) OR (new.status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text, 'cancelled'::text]))) AND (((old.status IS DISTINCT FROM new.status) OR (old.started_at IS DISTINCT FROM new.started_at)) OR (old.ended_at IS DISTINCT FROM new.ended_at)))) EXECUTE FUNCTION turn_settled_totals_count() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_slack_thread_status_insert AFTER INSERT ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER turns_slack_thread_status_update AFTER UPDATE ON public.turns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION slack_thread_status_of_row() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER users_keep_admin AFTER UPDATE OF disabled_at ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION memberships_keep_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER users_keep_admin_insert AFTER INSERT ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.disabled_at IS NOT NULL)) EXECUTE FUNCTION memberships_keep_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER users_keep_primary_owner AFTER UPDATE OF disabled_at ON public.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION primary_owner_stays_admin() enabled=O",
  "trigger CREATE CONSTRAINT TRIGGER workspaces_primary_owner_is_admin AFTER INSERT OR UPDATE OF primary_owner_user_id ON public.workspaces DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.primary_owner_user_id IS NOT NULL)) EXECUTE FUNCTION primary_owner_stays_admin() enabled=O",
  "trigger CREATE TRIGGER agent_activation_events_insert_only BEFORE DELETE OR UPDATE ON public.agent_activation_events FOR EACH ROW EXECUTE FUNCTION agents_reject_mutation() enabled=O",
  "trigger CREATE TRIGGER agent_identities_refuse_system_app BEFORE INSERT OR UPDATE OF installation_id ON public.agent_identities FOR EACH ROW EXECUTE FUNCTION agent_identities_refuse_system_app() enabled=O",
  "trigger CREATE TRIGGER agent_releases_approve_once BEFORE DELETE OR UPDATE ON public.agent_releases FOR EACH ROW EXECUTE FUNCTION agent_releases_approve_once() enabled=O",
  "trigger CREATE TRIGGER agent_releases_catalog_mcp_retired BEFORE INSERT ON public.agent_releases FOR EACH ROW WHEN (version_names_catalog_mcp(new.version_id)) EXECUTE FUNCTION refuse_catalog_mcp_write() enabled=O",
  "trigger CREATE TRIGGER agent_versions_catalog_mcp_retired BEFORE INSERT ON public.agent_versions FOR EACH ROW WHEN (card_names_catalog_mcp(new.card)) EXECUTE FUNCTION refuse_catalog_mcp_write() enabled=O",
  "trigger CREATE TRIGGER agent_versions_insert_only BEFORE DELETE OR UPDATE ON public.agent_versions FOR EACH ROW EXECUTE FUNCTION agents_reject_mutation() enabled=O",
  "trigger CREATE TRIGGER agents_draft_catalog_mcp_retired BEFORE UPDATE OF draft_version_id ON public.agents FOR EACH ROW WHEN (((new.draft_version_id IS DISTINCT FROM old.draft_version_id) AND version_names_catalog_mcp(new.draft_version_id))) EXECUTE FUNCTION refuse_catalog_mcp_write() enabled=O",
  "trigger CREATE TRIGGER agents_keep_kind BEFORE UPDATE OF kind, managing_team_id ON public.agents FOR EACH ROW WHEN (((new.kind IS DISTINCT FROM old.kind) OR ((old.kind = 'assistant'::text) AND (new.managing_team_id IS DISTINCT FROM old.managing_team_id)))) EXECUTE FUNCTION agents_keep_kind() enabled=O",
  "trigger CREATE TRIGGER agents_team_period_insert AFTER INSERT ON public.agents FOR EACH ROW WHEN ((new.kind <> 'assistant'::text)) EXECUTE FUNCTION agent_team_periods_follow() enabled=O",
  "trigger CREATE TRIGGER agents_team_period_update AFTER UPDATE OF managing_team_id ON public.agents FOR EACH ROW WHEN ((old.managing_team_id IS DISTINCT FROM new.managing_team_id)) EXECUTE FUNCTION agent_team_periods_follow() enabled=O",
  "trigger CREATE TRIGGER authz_decision_repeats_audit_export_mark AFTER UPDATE ON public.authz_decision_repeats FOR EACH ROW EXECUTE FUNCTION authz_decision_repeats_audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER authz_decision_repeats_count_up BEFORE UPDATE ON public.authz_decision_repeats FOR EACH ROW EXECUTE FUNCTION authz_decision_repeats_count_up() enabled=O",
  "trigger CREATE TRIGGER authz_decisions_append_only BEFORE UPDATE ON public.authz_decisions FOR EACH ROW EXECUTE FUNCTION authz_decisions_refuse_update() enabled=O",
  "trigger CREATE TRIGGER authz_decisions_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.authz_decisions FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER catalog_repositories_settings_generation AFTER INSERT OR DELETE OR UPDATE ON public.catalog_repositories FOR EACH ROW EXECUTE FUNCTION bump_settings_generation() enabled=O",
  "trigger CREATE TRIGGER checkpoint_outputs_count_delete AFTER DELETE ON public.checkpoint_outputs REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION checkpoint_output_objects_forget() enabled=O",
  "trigger CREATE TRIGGER checkpoint_outputs_count_insert AFTER INSERT ON public.checkpoint_outputs REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION checkpoint_output_objects_add() enabled=O",
  "trigger CREATE TRIGGER checkpoint_outputs_count_truncate AFTER TRUNCATE ON public.checkpoint_outputs FOR EACH STATEMENT EXECUTE FUNCTION checkpoint_output_objects_clear() enabled=O",
  "trigger CREATE TRIGGER checkpoints_count_release AFTER UPDATE ON public.checkpoints REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION checkpoint_output_objects_release() enabled=O",
  "trigger CREATE TRIGGER checkpoints_forget_bundle_verdicts AFTER DELETE OR UPDATE OF manifest_ref, manifest_sha256, manifest_version, collected_at ON public.checkpoints FOR EACH ROW EXECUTE FUNCTION checkpoints_forget_bundle_verdicts() enabled=O",
  "trigger CREATE TRIGGER conversation_topics_keep_floor BEFORE UPDATE OF slack_thread_ts ON public.conversation_topics FOR EACH ROW WHEN ((new.floor AND (new.slack_thread_ts IS NOT NULL))) EXECUTE FUNCTION conversation_topics_keep_floor() enabled=O",
  "trigger CREATE TRIGGER credential_bindings_exclusive_target BEFORE INSERT OR UPDATE ON public.credential_bindings FOR EACH ROW EXECUTE FUNCTION credential_bindings_exclusive_target() enabled=O",
  "trigger CREATE TRIGGER egress_accesses_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.egress_accesses FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER egress_denials_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.egress_denials FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER hidden_conversations_end_booking BEFORE UPDATE OF state ON public.hidden_conversations FOR EACH ROW WHEN (((old.state = 'delete_scheduled'::text) AND (new.state = 'hidden'::text))) EXECUTE FUNCTION hidden_conversations_end_booking() enabled=O",
  "trigger CREATE TRIGGER inbound_events_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.inbound_events FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER inbound_events_settle_once BEFORE UPDATE ON public.inbound_events FOR EACH ROW EXECUTE FUNCTION inbound_events_settle_once() enabled=O",
  "trigger CREATE TRIGGER launch_plans_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.launch_plans FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER launch_plans_fill_once BEFORE UPDATE ON public.launch_plans FOR EACH ROW EXECUTE FUNCTION launch_plans_fill_once() enabled=O",
  "trigger CREATE TRIGGER memberships_hold_new_admin AFTER INSERT OR UPDATE OF role, disabled_at, user_id, workspace_id ON public.memberships FOR EACH ROW WHEN (((new.role = 'owner'::text) AND (new.disabled_at IS NULL))) EXECUTE FUNCTION memberships_hold_new_admin() enabled=O",
  "trigger CREATE TRIGGER memory_revisions_immutable BEFORE DELETE OR UPDATE ON public.memory_revisions FOR EACH ROW EXECUTE FUNCTION memory_revisions_immutable() enabled=O",
  "trigger CREATE TRIGGER provider_connections_judging_since BEFORE INSERT OR UPDATE OF disabled_at ON public.provider_connections FOR EACH ROW WHEN ((((new.definition ->> 'kind'::text) = 'openai_decisions'::text) AND (new.disabled_at IS NULL))) EXECUTE FUNCTION provider_connections_judging_since() enabled=O",
  "trigger CREATE TRIGGER provider_connections_settings_generation AFTER INSERT OR DELETE OR UPDATE ON public.provider_connections FOR EACH ROW EXECUTE FUNCTION bump_settings_generation() enabled=O",
  "trigger CREATE TRIGGER provider_usage_correct_count AFTER UPDATE ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION sessions_count_provider_tokens() enabled=O",
  "trigger CREATE TRIGGER provider_usage_correct_uncount AFTER UPDATE ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION sessions_uncount_provider_tokens() enabled=O",
  "trigger CREATE TRIGGER provider_usage_count_delete AFTER DELETE ON public.provider_usage REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION provider_usage_totals_recount() enabled=O",
  "trigger CREATE TRIGGER provider_usage_count_insert AFTER INSERT ON public.provider_usage REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION provider_usage_totals_add() enabled=O",
  "trigger CREATE TRIGGER provider_usage_count_tokens AFTER INSERT ON public.provider_usage FOR EACH ROW EXECUTE FUNCTION sessions_count_provider_tokens() enabled=O",
  "trigger CREATE TRIGGER provider_usage_count_truncate AFTER TRUNCATE ON public.provider_usage FOR EACH STATEMENT EXECUTE FUNCTION provider_usage_totals_clear() enabled=O",
  "trigger CREATE TRIGGER push_requests_carried_binding BEFORE INSERT ON public.push_requests FOR EACH ROW WHEN ((new.repository_binding IS NOT NULL)) EXECUTE FUNCTION push_requests_carried_binding() enabled=O",
  "trigger CREATE TRIGGER receipts_agent_workspace_mcp_word AFTER INSERT ON public.receipts FOR EACH ROW WHEN (((new.operation = 'set_agent_workspace_mcp'::text) AND (new.status = 'succeeded'::receipt_status))) EXECUTE FUNCTION agent_workspace_mcp_receipt_word() enabled=O",
  "trigger CREATE TRIGGER receipts_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.receipts FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER sessions_clear_pause_reason BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN (((new.pause_reason IS NOT NULL) AND (new.admission_state <> ALL (ARRAY['pausing'::admission_state, 'paused'::admission_state])))) EXECUTE FUNCTION sessions_clear_pause_reason() enabled=O",
  "trigger CREATE TRIGGER sessions_pin_required_insert BEFORE INSERT ON public.sessions FOR EACH ROW WHEN (((new.status <> ALL (ARRAY['failed'::session_status, 'stopped'::session_status])) AND ((new.agent_release_id IS NULL) OR (new.runtime_spec IS NULL) OR ((new.runtime_spec ->> 'model'::text) IS DISTINCT FROM new.model)))) EXECUTE FUNCTION sessions_pin_required() enabled=O",
  "trigger CREATE TRIGGER sessions_pin_required_update BEFORE UPDATE OF status, model, agent_release_id, runtime_spec, spec_source, spec_source_digest, spec_digest ON public.sessions FOR EACH ROW WHEN (((new.status <> ALL (ARRAY['failed'::session_status, 'stopped'::session_status])) AND ((new.agent_release_id IS NULL) OR (new.runtime_spec IS NULL) OR ((new.runtime_spec ->> 'model'::text) IS DISTINCT FROM new.model)))) EXECUTE FUNCTION sessions_pin_required() enabled=O",
  "trigger CREATE TRIGGER sessions_track_paused_at BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN ((old.admission_state IS DISTINCT FROM new.admission_state)) EXECUTE FUNCTION sessions_track_paused_at() enabled=O",
  "trigger CREATE TRIGGER sessions_track_recovery_since BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN ((old.admission_state IS DISTINCT FROM new.admission_state)) EXECUTE FUNCTION sessions_track_recovery_since() enabled=O",
  "trigger CREATE TRIGGER sessions_track_rested_at BEFORE UPDATE ON public.sessions FOR EACH ROW WHEN (((old.admission_state IS DISTINCT FROM new.admission_state) OR (old.execution_id IS DISTINCT FROM new.execution_id) OR (old.pod_id IS DISTINCT FROM new.pod_id))) EXECUTE FUNCTION sessions_track_rested_at() enabled=O",
  "trigger CREATE TRIGGER setup_link_epoch_on_membership_change AFTER UPDATE OF role, disabled_at ON public.memberships FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL) AND ((new.role IS DISTINCT FROM 'owner'::text) OR (new.disabled_at IS NOT NULL)))) EXECUTE FUNCTION setup_link_epoch_bump() enabled=O",
  "trigger CREATE TRIGGER setup_link_epoch_on_membership_delete AFTER DELETE ON public.memberships FOR EACH ROW WHEN (((old.role = 'owner'::text) AND (old.disabled_at IS NULL))) EXECUTE FUNCTION setup_link_epoch_bump() enabled=O",
  "trigger CREATE TRIGGER setup_link_epoch_on_user_disable AFTER UPDATE OF disabled_at ON public.users FOR EACH ROW WHEN (((old.disabled_at IS NULL) AND (new.disabled_at IS NOT NULL))) EXECUTE FUNCTION setup_link_epoch_bump() enabled=O",
  "trigger CREATE TRIGGER slack_uninstall_purges_keep_rows BEFORE DELETE ON public.slack_uninstall_purges FOR EACH ROW EXECUTE FUNCTION slack_uninstall_purges_refuse_delete() enabled=O",
  "trigger CREATE TRIGGER tool_call_audits_append_only BEFORE UPDATE ON public.tool_call_audits FOR EACH ROW EXECUTE FUNCTION tool_call_audits_refuse_update() enabled=O",
  "trigger CREATE TRIGGER tool_call_audits_audit_export_mark AFTER INSERT OR DELETE OR UPDATE ON public.tool_call_audits FOR EACH ROW EXECUTE FUNCTION audit_export_mark() enabled=O",
  "trigger CREATE TRIGGER tool_calls_count_delete AFTER DELETE ON public.tool_calls REFERENCING OLD TABLE AS removed_rows FOR EACH STATEMENT EXECUTE FUNCTION tool_call_outcomes_recount() enabled=O",
  "trigger CREATE TRIGGER tool_calls_count_insert AFTER INSERT ON public.tool_calls REFERENCING NEW TABLE AS added_rows FOR EACH STATEMENT EXECUTE FUNCTION tool_call_outcomes_add() enabled=O",
  "trigger CREATE TRIGGER tool_calls_count_truncate AFTER TRUNCATE ON public.tool_calls FOR EACH STATEMENT EXECUTE FUNCTION tool_call_outcomes_clear() enabled=O",
  "trigger CREATE TRIGGER tool_calls_count_update AFTER UPDATE ON public.tool_calls REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tool_call_outcomes_move() enabled=O",
  "trigger CREATE TRIGGER turns_settled_count_truncate AFTER TRUNCATE ON public.turns FOR EACH STATEMENT EXECUTE FUNCTION turn_settled_totals_clear() enabled=O",
  "trigger CREATE TRIGGER users_name_without_email BEFORE INSERT OR UPDATE OF display_name ON public.users FOR EACH ROW EXECUTE FUNCTION users_name_without_email() enabled=O",
  "trigger CREATE TRIGGER worker_credentials_carried_binding BEFORE INSERT ON public.worker_credentials FOR EACH ROW WHEN ((new.purpose = 'repository'::text)) EXECUTE FUNCTION worker_credentials_carried_binding() enabled=O",
  "trigger CREATE TRIGGER workspace_mcp_connections_checked_server BEFORE INSERT OR UPDATE OF state ON public.workspace_mcp_connections FOR EACH ROW EXECUTE FUNCTION workspace_mcp_connections_checked_server() enabled=O",
  "trigger CREATE TRIGGER workspaces_hold_primary_owner AFTER INSERT OR UPDATE OF primary_owner_user_id ON public.workspaces FOR EACH ROW WHEN ((new.primary_owner_user_id IS NOT NULL)) EXECUTE FUNCTION workspaces_hold_primary_owner() enabled=O",
  "trigger CREATE TRIGGER workspaces_put_off_deletions AFTER UPDATE OF primary_owner_user_id ON public.workspaces FOR EACH ROW WHEN ((old.primary_owner_user_id IS DISTINCT FROM new.primary_owner_user_id)) EXECUTE FUNCTION workspaces_put_off_deletions() enabled=O",
  // One place for each fact: what the release before still reads and writes,
  // kept the same as the place this one uses. They go with those tables and
  // columns.
  "function agent_mcp_asks_follow_blocks() trigger language plpgsql volatility=v parallel=u body md5 e645e146aa12d0cc4d833ea608be43d2",
  "trigger CREATE TRIGGER agent_mcp_asks_follow_blocks BEFORE UPDATE OF blocked_tools ON public.agent_mcp_server_settings FOR EACH ROW WHEN (((old.blocked_tools IS DISTINCT FROM new.blocked_tools) AND (new.ask_tools <> '{}'::text[]))) EXECUTE FUNCTION agent_mcp_asks_follow_blocks() enabled=O",
  "function agent_mcp_blocks_from_list(of_server uuid, listed jsonb) void language plpgsql volatility=v parallel=u body md5 0a158ef8ad84072ebfb9f14416944abe",
  "function agent_mcp_blocks_from_releases(of_workspace uuid, of_agent uuid, of_server uuid) void language plpgsql volatility=v parallel=u body md5 07a68a07adb6db234e6d14f8ae864b74",
  "function agent_mcp_server_settings_from_old() trigger language plpgsql volatility=v parallel=u body md5 c0a04bcbedbbdba520ba339774f6ec71",
  "function agents_keep_mcp_blocks() trigger language plpgsql volatility=v parallel=u body md5 f29a73e24b6f647cdbe6b6204734e5d6",
  "function workspace_mcp_connections_keep_blocks() trigger language plpgsql volatility=v parallel=u body md5 658981eae1d6ae80a32d8135164e3dd7",
  "function workspace_mcp_listed_names(of_server uuid) text[] language sql volatility=s parallel=u body md5 fcf52d291b5a328a251600069acc44a3",
  "function workspace_mcp_servers_keep_blocks() trigger language plpgsql volatility=v parallel=u body md5 9f94be10d7611577e842057536392802",
  "trigger CREATE TRIGGER agents_keep_mcp_blocks AFTER UPDATE OF release_denies_standing ON public.agents FOR EACH ROW WHEN ((old.release_denies_standing IS DISTINCT FROM new.release_denies_standing)) EXECUTE FUNCTION agents_keep_mcp_blocks() enabled=O",
  "trigger CREATE TRIGGER workspace_mcp_connections_keep_blocks AFTER INSERT OR UPDATE OF tool_list ON public.workspace_mcp_connections FOR EACH ROW WHEN ((new.tool_list IS NOT NULL)) EXECUTE FUNCTION workspace_mcp_connections_keep_blocks() enabled=O",
  "trigger CREATE TRIGGER workspace_mcp_servers_keep_blocks_insert AFTER INSERT ON public.workspace_mcp_servers FOR EACH ROW EXECUTE FUNCTION workspace_mcp_servers_keep_blocks() enabled=O",
  "trigger CREATE TRIGGER workspace_mcp_servers_keep_blocks_update AFTER UPDATE OF tools ON public.workspace_mcp_servers FOR EACH ROW WHEN ((old.tools IS DISTINCT FROM new.tools)) EXECUTE FUNCTION workspace_mcp_servers_keep_blocks() enabled=O",
  "function agent_mcp_server_settings_to_old() trigger language plpgsql volatility=v parallel=u body md5 745450cb503562a85b4663e435de8442",
  "function credential_bindings_follow_identity() trigger language plpgsql volatility=v parallel=u body md5 e1dd3ab57608789bb7cec48b416bdb4b",
  "function pull_requests_follow_outcome() trigger language plpgsql volatility=v parallel=u body md5 0b181d93335486d2de97a1adfc32a7b0",
  "function skill_git_sources_follow_repository() trigger language plpgsql volatility=v parallel=u body md5 0dd1980fd0d757d5e59095cd89bacd5c",
  "function skill_repositories_move_sources() trigger language plpgsql volatility=v parallel=u body md5 1e9b34769d2474e1a3766daa0cf28e51",
  "trigger CREATE TRIGGER agent_identities_to_credential_bindings AFTER INSERT OR UPDATE OF status ON public.agent_identities FOR EACH ROW EXECUTE FUNCTION credential_bindings_follow_identity() enabled=O",
  "trigger CREATE TRIGGER agent_mcp_server_settings_to_old AFTER INSERT OR DELETE OR UPDATE ON public.agent_mcp_server_settings FOR EACH ROW WHEN ((pg_trigger_depth() = 0)) EXECUTE FUNCTION agent_mcp_server_settings_to_old() enabled=O",
  "trigger CREATE TRIGGER agent_workspace_mcp_server_tools_to_settings AFTER INSERT OR DELETE OR UPDATE ON public.agent_workspace_mcp_server_tools FOR EACH ROW WHEN ((pg_trigger_depth() = 0)) EXECUTE FUNCTION agent_mcp_server_settings_from_old() enabled=O",
  "trigger CREATE TRIGGER agent_workspace_mcp_servers_off_to_settings AFTER INSERT OR DELETE OR UPDATE ON public.agent_workspace_mcp_servers_off FOR EACH ROW WHEN ((pg_trigger_depth() = 0)) EXECUTE FUNCTION agent_mcp_server_settings_from_old() enabled=O",
  "trigger CREATE TRIGGER agent_workspace_mcp_servers_to_settings AFTER INSERT OR DELETE OR UPDATE ON public.agent_workspace_mcp_servers FOR EACH ROW WHEN ((pg_trigger_depth() = 0)) EXECUTE FUNCTION agent_mcp_server_settings_from_old() enabled=O",
  "trigger CREATE TRIGGER session_outcomes_to_pull_requests AFTER INSERT ON public.session_outcomes FOR EACH ROW WHEN ((new.type = 'github_pull_request'::text)) EXECUTE FUNCTION pull_requests_follow_outcome() enabled=O",
  "trigger CREATE TRIGGER skill_git_sources_from_repository BEFORE INSERT OR UPDATE ON public.skill_git_sources FOR EACH ROW EXECUTE FUNCTION skill_git_sources_follow_repository() enabled=O",
  "trigger CREATE TRIGGER skill_repositories_move_sources AFTER UPDATE OF connection_id, installation_id, access ON public.skill_repositories FOR EACH ROW WHEN (((NOT (new.removed_at IS DISTINCT FROM old.removed_at)) AND (((new.connection_id IS DISTINCT FROM old.connection_id) OR (new.installation_id IS DISTINCT FROM old.installation_id)) OR (new.access IS DISTINCT FROM old.access)))) EXECUTE FUNCTION skill_repositories_move_sources() enabled=O",
  // A purged session's rows of push approval, whose tables no code names. They
  // go with those tables.
  "function session_cleanups_purge_old_pushes() trigger language plpgsql volatility=v parallel=u body md5 98efd81f361a0e65e81f9843359124d8",
  "trigger CREATE TRIGGER session_cleanups_purge_old_pushes AFTER UPDATE OF state ON public.session_cleanups FOR EACH ROW WHEN (((new.state = 'purged'::text) AND (old.state <> 'purged'::text))) EXECUTE FUNCTION session_cleanups_purge_old_pushes() enabled=O",
];

// Sorted as readCatalog returns its lines.
const MIGRATIONS_ONLY = [...HAND_WRITTEN].sort();

// The same 0549 CHECK as schema.ts declares it, without the NOT VALID the
// migration leaves it with.
const SCHEMA_ONLY = [
  "constraint egress_denials.egress_denials_host_check CHECK ((char_length(host) <= 253))",
];

const databases: TempDatabase[] = [];
const pools: Pool[] = [];
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
  await Promise.all(databases.splice(0).map((database) => database.drop()));
  for (const folder of folders.splice(0)) {
    rmSync(folder, { force: true, recursive: true });
  }
});

async function database(options: { migrate: boolean }) {
  const created = await createTempDatabase({
    migrate: options.migrate,
    prefix: "schema_drift",
  });
  databases.push(created);
  const pool = new Pool({ connectionString: created.url, max: 1 });
  pools.push(pool);
  const execute: Execute = async (sql) => (await pool.query(sql)).rows;
  return { execute, pool };
}

async function schemaCatalog(): Promise<string[]> {
  const { execute } = await database({ migrate: false });
  for (const statement of await schemaStatements(schema)) {
    await execute(statement);
  }
  return readCatalog(execute);
}

integrationTest(
  "the migrated schema is the schema schema.ts declares",
  async () => {
    const migrated = await database({ migrate: true });
    expect(
      diffCatalogs(await readCatalog(migrated.execute), await schemaCatalog()),
    ).toEqual({ migrationsOnly: MIGRATIONS_ONLY, schemaOnly: SCHEMA_ONLY });
  },
  60_000,
);

integrationTest(
  "a CHECK missing from a migration's SQL is caught",
  async () => {
    // The folder is sound and every migration applies; only the schema differs.
    const folder = mkdtempSync(join(tmpdir(), "migrations-"));
    folders.push(folder);
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const file = join(folder, `${readBaseline(folder).tag}.sql`);
    const original = readFileSync(file, "utf8");
    const edited = original
      .split("\n")
      .filter((line) => !line.includes("worker_launches_launch_attempts_check"))
      .join("\n");
    expect(edited).not.toBe(original);
    writeFileSync(file, edited);

    const migrated = await database({ migrate: false });
    await migrate(drizzle(migrated.pool), { migrationsFolder: folder });

    expect(
      diffCatalogs(await readCatalog(migrated.execute), await schemaCatalog()),
    ).toEqual({
      migrationsOnly: MIGRATIONS_ONLY,
      schemaOnly: [
        ...SCHEMA_ONLY,
        "constraint worker_launches.worker_launches_launch_attempts_check CHECK ((launch_attempts >= 0))",
      ],
    });
  },
  60_000,
);
