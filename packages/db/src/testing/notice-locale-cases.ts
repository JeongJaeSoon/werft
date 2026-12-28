import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";

/**
 * The language a Slack thread's notice is written in, as `noticeLocale` reads
 * it: the card's fixed language, else the requester's own, else English.
 */
export const NOTICE_LOCALE_CASES: readonly {
  card: UserLocale | null;
  requester: UserLocale | null;
  expected: UserLocale;
}[] = [
  { card: "en", requester: "ko", expected: "en" },
  { card: "ja", requester: "ko", expected: "ja" },
  { card: null, requester: "ko", expected: "ko" },
  { card: null, requester: null, expected: "en" },
];

/**
 * What a notice of the agent itself is written in, by who published its
 * release: no one (`null`), or a person with the Werft language given.
 */
export const PUBLISHED_NOTICE_LOCALE_CASES: readonly {
  card: UserLocale | null;
  publisher: { locale: UserLocale | null } | null;
  expected: UserLocale;
}[] = [
  { card: null, publisher: { locale: "ko" }, expected: "ko" },
  { card: null, publisher: { locale: "ja" }, expected: "ja" },
  { card: null, publisher: { locale: "en" }, expected: "en" },
  { card: "ja", publisher: { locale: "ko" }, expected: "ja" },
  { card: null, publisher: { locale: null }, expected: "en" },
  { card: null, publisher: null, expected: "en" },
];

/**
 * The release `releaseId` of `agentId`, its card fixing `card` or none, and
 * published by `createdBy` or no one.
 */
export async function seedCardRelease(
  client: PGlite,
  input: {
    releaseId: string;
    agentId: string;
    card: UserLocale | null;
    createdBy?: string | null;
    versionId?: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       connection_id, runtime_config_snapshot, effective_tools, runtime_spec,
       spec_source, spec_source_digest, spec_digest, created_by)
     VALUES ($1, $2, coalesce($5::uuid, gen_random_uuid()), 'c1', 'c1',
       $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'c1', 'c1', $4)
     ON CONFLICT (id) DO UPDATE
       SET runtime_config_snapshot = EXCLUDED.runtime_config_snapshot`,
    [
      input.releaseId,
      input.agentId,
      JSON.stringify(input.card === null ? {} : { language: input.card }),
      input.createdBy ?? null,
      input.versionId ?? null,
    ],
  );
}

/** Makes `agentId` run a release published as the case given says. */
export async function publishForNotice(
  client: PGlite,
  agentId: string,
  {
    card,
    publisher,
  }: Omit<(typeof PUBLISHED_NOTICE_LOCALE_CASES)[number], "expected">,
): Promise<void> {
  const userId = publisher === null ? null : randomUUID();
  if (userId !== null && publisher !== null) {
    await seedRequester(client, { userId, locale: publisher.locale });
  }
  const releaseId = `rel-${randomUUID()}`;
  const versionId = randomUUID();
  await client.query(
    "INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256) VALUES ($1, $2, 1, '{}', $3)",
    [versionId, agentId, "a".repeat(64)],
  );
  await seedCardRelease(client, {
    releaseId,
    versionId,
    agentId,
    card,
    createdBy: userId,
  });
  await client.query(
    "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
    [agentId, releaseId],
  );
}

/** The person `userId`, with their Werft language `locale` or none. */
export async function seedRequester(
  client: PGlite,
  input: { userId: string; locale: UserLocale | null },
): Promise<void> {
  await client.query(
    `INSERT INTO users (id, email, display_name, locale)
     VALUES ($1::uuid, $1::text || '@example.invalid', 'requester', $2)
     ON CONFLICT (id) DO UPDATE SET locale = EXCLUDED.locale`,
    [input.userId, input.locale],
  );
}
