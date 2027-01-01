import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  installationConfigSchema,
  updateInstallationConfigRequestSchema,
  updateInstallationConfigResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, SETTINGS_MANAGERS } from "../shared.ts";

/** Every key at its default, nothing saved, on an installation that archives. */
const INSTALLATION_CONFIG_EXAMPLE = {
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => [
      key,
      {
        value: INSTALLATION_CONFIG[key].default,
        default: INSTALLATION_CONFIG[key].default,
        saved: false,
        blocked: false,
      },
    ]),
  ),
  session_archive: { available: true, reason: null },
  audit_export: {
    state: "off",
    reason: null,
    stopped_since: null,
    checked_at: null,
    waiting_rows: null,
    oldest_waiting_at: null,
    reading_earlier_rows: false,
    last_uploaded_at: null,
    object_lock: null,
  },
  budget_time_zone_change: null,
};

export const installationConfigApi = defineApi({
  getInstallationConfig: {
    method: "get",
    path: "/v1/installation-config",
    tag: "Installation settings",
    summary: "Execution settings for the whole installation",
    description: `${SETTINGS_MANAGERS} Each key gives \`value\`, what applies now; \`default\`, what applies while nothing is saved; \`saved\`, false until an owner saves the key or an upgrade carries its old environment variable in; and \`blocked\`, true while that variable held a value the key does not accept and nothing is saved: only what the key sets is refused (503, retryable) until a value is saved, and no default stands in. \`pending_request_ttl_sec\` is how long a permission or question a session raised takes answers once registered (1 to 604800 seconds); while blocked, a permission or question is not registered. A session queues every input it is given; no key limits how many. \`storage_limit_bytes\` is the input bytes the installation retains before the next input answers 413; while it is blocked, a new session or input is refused. \`session_cost_limit_usd\` (above 0, up to 1000000) and \`session_token_limit\` (0 sets none) stop a session that reached either: it is launched, claimed and given nothing more, and a new provider call is refused. A raised limit reaches a running worker at its next claim; a lowered one stops the next provider call. While either is blocked, no session is launched and no provider call is opened. \`workspace_enforce\` (\`warn\`, \`fail\`, \`off\`) is what a worker does once its workspace outgrows its quota, read at each claim. \`session_archiving\` is read at each run by the job that moves the events of sessions idle for \`after_days\` (30 to 3650), and the model calls of days as old, to the object store: with \`mode\` \`off\`, which takes no \`after_days\`, it does nothing, with \`count\` it only counts what it would move, and with \`move\` it moves them and deletes them from the database; while it is blocked, the job moves nothing and exits 1. \`session_archive\` is not a setting: whether this API's object store settings could hold archived events (\`reason\`: \`object_store_disabled\` or \`unversioned\` when not); it does not know whether the job itself is turned off. \`audit_export_enabled\` (default false) copies the installation's audit rows to the object store under \`audit-log/\`, those from before it was turned on too; saving true answers 400 (\`details.reason_code: object_store_disabled\`) where this API has no object store. \`audit_export\` is not a setting: how that copy stands. Its \`state\` is \`off\`, \`unavailable\` (no object store), \`waiting\` (on, and the reconciler has said nothing for 10 minutes), \`running\` or \`stopped\` (on, and nothing goes out since \`stopped_since\`), and \`reason\` says why it is unavailable or stopped: \`object_store_disabled\`, \`key_missing\` or \`key_differs\` (the reconciler has no export key, or not the one the database holds: run the migrate step again), \`object_store_failed\`, or \`rows_failed\` (the rows of some table could not be read or confirmed; the others go out). \`waiting_rows\` are the rows not copied yet (null while it is off), without those from before the start still to be counted while \`reading_earlier_rows\`. Absent from an API older than it. \`workspace_stopped_ttl_sec\`, \`workspace_paused_ttl_sec\` and \`workspace_detached_ttl_sec\` (0 to 315360000 seconds) are how long a stopped session, a paused one with a checkpoint to resume from, and an open one whose worker left (counted from then, and only if its checkpoint covers its last turn) keep their workspace before a scheduler pass reclaims it; 0 reclaims it at the next pass, and a later resume or input restores from the checkpoint. While any of the three is blocked, none of these sessions' workspaces is reclaimed. \`workspace_detached_ttl_sec\` is absent from an API older than it. A permission or question with an approval-wait checkpoint that nobody answers for \`pending_request_park_after_sec\` (1 to 604800, default 300; at once for a turn no person asked, and when every execution slot is taken while a session waits for one) parks its turn and frees the worker, and then takes answers until \`parked_request_ttl_sec\` (1 to 604800, default 604800) after it was registered. What an agent asks back about work another agent handed it is waited for as long. A session's \`permission_wait\` only shortens the first two. Unless the park wait is below \`pending_request_ttl_sec\` and that is not above the parked lifetime, requests wait on their worker and expire at \`pending_request_ttl_sec\`. No setting turns parks off. The values apply to every workspace of the installation. \`packages_redirect_overlaps\` is not a setting: the saved \`packages_redirect_hosts\` entries some workspace also allows its agents to reach directly, kept from before saving them was refused; a save may drop them one by one or leave them and change the others. Absent from an API older than it. \`allowed_address_refusals\` is not a setting either: the saved allowed addresses of any workspace, public or private, that adding there now is refused as \`packages_redirect_host\` or \`resolves_to_private\`, each \`host:port\` once with its \`reason\`; kept from a carry of an old list, which carries a name on a private address all the same, or an add before the address became one, they stay until an owner removes them. Absent from an API older than it. \`budget_time_zone\` (an IANA time zone name, default \`UTC\`) is where team and person budget accounts, and the month an unknown price is held to, start each month: at 00:00 on the 1st there. A saved change starts from the 1st of the next month as the zone in force counts it; the month under way keeps its boundary and its account row. \`budget_time_zone_change\` is not a setting: \`{previous, applies_from}\` while a saved zone waits for that 1st, \`previous\` cutting months until \`applies_from\`, and null once the saved zone cuts them. A second change in the same month keeps \`previous\` and \`applies_from\`. Absent from an API older than it. \`slack_channel_kind_check_interval_hours\` (1 to 168, default 1) says how often the Slack role asks Slack again whether each channel with sessions is public or private, and moves the sessions of one that changed. The checks fall every interval from 04:00 UTC on 1970-01-01. A change applies from the next check due.`,
    auth: "session",
    success: {
      status: 200,
      schema: installationConfigSchema,
      description: "Every key, as it applies now.",
      example: INSTALLATION_CONFIG_EXAMPLE,
    },
    errors: [401, 403, 503],
  },
  updateInstallationConfig: {
    method: "patch",
    path: "/v1/installation-config",
    tag: "Installation settings",
    summary: "Save execution settings",
    description: `${SETTINGS_MANAGERS} Only the keys sent change. \`packages_redirect_hosts\` is a whole list, and \`session_archiving\` a mode with its days: send the one you last read as \`expected_packages_redirect_hosts\` or \`expected_session_archiving\`. When that is not what applies now, or a request without it would change the value, the answer is 409 \`settings_changed\` and nothing is saved. Saving a key's default keeps it saved, so an old environment variable is never carried in again. Only the primary owner saves \`session_cleanup_after_days\` (\`session_cleanup.manage\`). All keys are one transaction and one receipt (\`update_installation_config\`, each changed key's value and the one before); values already saved answer 200 without \`receipt_id\` and leave no receipt. This API applies a change at once; another replica within 10 seconds. A permission or question already registered keeps the wait it was given. A raised cost limit reaches a running worker at its next claim; a lowered one stops its next provider call.`,
    auth: "session",
    body: updateInstallationConfigRequestSchema,
    requestExample: {
      pending_request_ttl_sec: 3600,
      session_cost_limit_usd: 10,
    },
    success: {
      status: 200,
      schema: updateInstallationConfigResponseSchema,
      description: "Every key after the change.",
      example: {
        ...INSTALLATION_CONFIG_EXAMPLE,
        pending_request_ttl_sec: {
          value: 3600,
          default: 1800,
          saved: true,
          blocked: false,
        },
        session_cost_limit_usd: {
          value: 10,
          default: 25,
          saved: true,
          blocked: false,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST:
        "Also when a value is outside its key's range or of another type; `details.issues[].path` names that key. An unknown key is reported on the body itself, with an empty `path`. `packages_redirect_hosts` adding an entry some workspace also allows its agents to reach directly (the same host at the same port, case, a trailing dot and IPv6 brackets aside) is `details.reason_code: allowed_address_overlap`, those entries as sent in `details.hosts`; nothing is saved. Entries the saved list already shared with an allowed address are not counted: a list that drops one of them, or adds or drops one that overlaps nothing, is saved. An allowed address added at the same time is judged after the save or before it, never beside it. A `budget_time_zone` this API's runtime lists but the database does not know is `details.reason_code: unknown_time_zone`; nothing is saved.",
    },
    idempotent: false,
  },
});
