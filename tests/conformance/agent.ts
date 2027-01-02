import {
  Api,
  deleteAtEnd,
  E2E_BUDGET_USD,
  type E2eUrls,
  e2eOwnerCookie,
} from "../e2e/client.ts";
import type { EngineFixture } from "./engine.ts";

/**
 * An agent whose GitHub settings let its sessions push, and two people to run
 * it: whoever starts a session cannot answer its permission prompts, so the
 * owner answers them signed in, since no key answers one.
 */
export type PushAgent = { approver: Api; agentId: string; starter: Api };

type Reply<T> = { body: T; status: number };

export async function pushAgent(
  engine: EngineFixture,
  env: E2eUrls,
  name: string,
): Promise<PushAgent> {
  // A stack kept between runs still holds the earlier team and agent.
  const unique = `${name}-${crypto.randomUUID().slice(0, 6)}`;
  const cookie = await e2eOwnerCookie(env.apiUrl);
  const web = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Reply<T>> => {
    const headers: Record<string, string> = {
      "x-requested-with": "werft-web",
      cookie,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method === "POST") headers["idempotency-key"] = crypto.randomUUID();
    const response = await fetch(`${env.apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await response.text();
    const parsed = text === "" ? null : JSON.parse(text);
    if (response.status >= 400) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    }
    return { status: response.status, body: parsed as T };
  };

  const team = await web<{ team: { id: string } }>("POST", "/v1/teams", {
    name: unique,
  });
  // An agent's managing team needs an active member.
  const me = await web<{ user: { id: string } }>("GET", "/v1/auth/me");
  await web("POST", `/v1/teams/${team.body.team.id}/members`, {
    user_id: me.body.user.id,
  });
  const agent = await web<{
    agent: { id: string };
    versions: { id: string }[];
  }>("POST", "/v1/agents", {
    slug: unique,
    name: unique,
    managing_team_id: team.body.team.id,
    card: {
      role: "conformance push agent",
      instructions: "Answer as scripted.",
      language: "en",
      model: engine.cardModel,
      capabilities: { tools: ["Read", "Bash"], mcp: null },
      rules: [],
    },
    monthly_budget_usd: E2E_BUDGET_USD,
  });
  deleteAtEnd(env.apiUrl, cookie, agent.body.agent.id);
  const saved = await web<{ settings: { id: string } }>(
    "POST",
    `/v1/agents/${agent.body.agent.id}/settings`,
    {
      version_id: agent.body.versions[0]?.id,
      connection_id: engine.connectionId,
    },
  );
  await web("PUT", `/v1/agents/${agent.body.agent.id}/github/settings`, {
    expected_revision: null,
    settings: {
      repositories: [engine.repositoryId],
      actions_allow: [],
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
    },
  });
  await web("POST", `/v1/agents/${agent.body.agent.id}/activate`, {
    settings_id: saved.body.settings.id,
    expected_revision: -1,
  });

  const person = async (scopes: string[]) => {
    const key = await web<{ secret: string }>("POST", "/v1/api-keys", {
      kind: "personal",
      scopes,
    });
    return new Api({ ...env, apiKey: key.body.secret, approveCookie: cookie });
  };
  return {
    agentId: agent.body.agent.id,
    starter: await person([
      "sessions:read",
      "sessions:write",
      "sessions:control",
    ]),
    approver: await person(["sessions:read", "sessions:approve"]),
  };
}
