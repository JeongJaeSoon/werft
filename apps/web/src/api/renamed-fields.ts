import type { ApiClient, OperationKey } from "@werft-ai/client";

/**
 * Fields the API renamed in this release, by their present name. The API of
 * the release before answers with the former name alone, to a console kept
 * open over a rollback or served beside it during a rollout. Goes with the
 * former names, in the next release; the test holds both lists to the
 * published document.
 */
export const RENAMED_FIELDS: Readonly<Record<string, string>> = {
  active_settings: "active_release",
  active_settings_id: "active_release_id",
  agent_settings_id: "agent_release_id",
  previous_settings_id: "previous_release_id",
  settings_history: "releases",
  settings_id: "release_id",
  settings_is_active: "release_is_active",
  settings_label: "release_label",
  settings_model: "release_model",
  settings_save: "release",
  settings_unapplied_reason: "release_unapplied_reason",
  settings_version_no: "release_version_no",
  unreadable_settings: "unreadable_releases",
};

/** The operations that answer with one: no other body is looked into. */
export const RENAMED_IN: ReadonlySet<string> = new Set<OperationKey>([
  "GET /v1/admin/sessions",
  "GET /v1/administered-agents",
  "GET /v1/agents",
  "GET /v1/agents/{id}",
  "GET /v1/agents/{id}/github",
  "GET /v1/agents/{id}/slack/app",
  "GET /v1/ownerless-agents",
  "GET /v1/sessions",
  "GET /v1/sessions/{id}",
  "GET /v1/sessions/{id}/achievements",
  "GET /v1/sessions/{id}/push-requests",
  "GET /v1/sessions/{id}/push-requests/{push_request_id}",
  "GET /v1/usable-agents",
  "PATCH /v1/agents/{id}",
  "PATCH /v1/sessions/{id}",
  "POST /v1/achievements/{id}/review",
  "POST /v1/agents",
  "POST /v1/agents/{id}/activate",
  "POST /v1/agents/{id}/slack/app",
  "POST /v1/agents/{id}/slack/app/events/recheck",
  "POST /v1/ownerless-agents/{id}/admins",
  "POST /v1/sessions/{id}/audit-read",
  "POST /v1/sessions/{id}/push-requests",
  "PUT /v1/agents/{id}/managing-team",
]);

/** Fields whose keys a person may name, a tool's say: never looked into. */
export const FREE_KEYED: ReadonlySet<string> = new Set([
  "card",
  "policy_pins",
  "runtime_config_snapshot",
]);

/** Gives each former name's value under its present name where that is absent. */
function fill(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  let filled = false;
  for (const [key, child] of Object.entries(value))
    if (!FREE_KEYED.has(key)) filled = fill(child) || filled;
  if (Array.isArray(value)) return filled;
  const fields = value as Record<string, unknown>;
  for (const [now, former] of Object.entries(RENAMED_FIELDS)) {
    if (former in fields && !(now in fields)) {
      fields[now] = fields[former];
      filled = true;
    }
  }
  return filled;
}

/** The one place an answer of the release before is read as this one's. */
export const readsFormerNames: Parameters<ApiClient["use"]>[0] = {
  async onResponse({ request, response, schemaPath }) {
    if (!response.ok || !RENAMED_IN.has(`${request.method} ${schemaPath}`))
      return;
    let body: unknown;
    try {
      body = JSON.parse(await response.clone().text());
    } catch {
      return;
    }
    if (!fill(body)) return;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(JSON.stringify(body), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
