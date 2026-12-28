import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fixtureTeamSql } from "./testing/fixture-team.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "./testing/spec-pins.ts";

/**
 * The installation catalog's MCP servers are gone: the triggers refuse every
 * write that would bring an entry back, and what a release from before names
 * stays.
 */
describe("the retired installation catalog MCP", () => {
  let client: PGlite;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const catalogVersionId = randomUUID();
  const plainVersionId = randomUUID();
  const releaseId = `sha256:${"c".repeat(64)}`;
  const CATALOG_CARD = {
    capabilities: { mcp: [{ server: "docs" }], credential_refs: ["docs-ref"] },
  };
  const RETIRED = "installation catalog MCP servers are retired";

  const insertVersion = (id: string, no: number, card: unknown) =>
    client.query(
      `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, agentId, no, JSON.stringify(card), String(no).repeat(64)],
    );
  const insertRelease = (id: string, versionId: string) =>
    client.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}',
         ${releaseSpecSqlValues({
           connection: {
             id: "c",
             kind: "anthropic",
             endpoint: "https://api.anthropic.invalid",
             billing: "per_token",
           },
         })})`,
      [id, agentId, versionId, "a".repeat(64)],
    );
  const draft = (versionId: string) =>
    client.query(
      "UPDATE agents SET draft_version_id = $2, draft_connection_id = 'c' WHERE id = $1",
      [agentId, versionId],
    );
  const agent = async () =>
    (
      await client.query(
        "SELECT draft_version_id AS draft, active_release_id AS active FROM agents WHERE id = $1",
        [agentId],
      )
    ).rows[0];

  beforeAll(async () => {
    client = await migratedPGlite();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    const team = await fixtureTeamSql(client, workspaceId);
    // An agent with a version and a release from before the triggers.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'bot', 'bot', $3)",
      [agentId, workspaceId, team],
    );
    await insertVersion(catalogVersionId, 1, CATALOG_CARD);
    await insertRelease(releaseId, catalogVersionId);
    await client.exec("SET session_replication_role = origin");
  });

  afterAll(() => client.close());

  test("no version, release or draft with a catalog entry is written; one without is", async () => {
    await expect(insertVersion(randomUUID(), 3, CATALOG_CARD)).rejects.toThrow(
      RETIRED,
    );
    await expect(
      insertRelease(`sha256:${"d".repeat(64)}`, catalogVersionId),
    ).rejects.toThrow(RETIRED);
    await expect(draft(catalogVersionId)).rejects.toThrow(RETIRED);

    await insertVersion(plainVersionId, 2, { capabilities: { mcp: null } });
    await insertRelease(`sha256:${"b".repeat(64)}`, plainVersionId);
    await draft(plainVersionId);
    expect(await agent()).toMatchObject({ draft: plainVersionId });
  });

  test("a release made before can be active again", async () => {
    await client.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = activation_revision + 1 WHERE id = $1",
      [agentId, releaseId],
    );
    expect(await agent()).toMatchObject({ active: releaseId });
  });
});
