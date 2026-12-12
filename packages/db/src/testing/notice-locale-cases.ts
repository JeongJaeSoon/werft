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

/** The release `releaseId` of `agentId`, its card fixing `card` or none. */
export async function seedCardRelease(
  client: PGlite,
  input: { releaseId: string; agentId: string; card: UserLocale | null },
): Promise<void> {
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       connection_id, runtime_config_snapshot, effective_tools, runtime_spec,
       spec_source, spec_source_digest, spec_digest)
     VALUES ($1, $2, gen_random_uuid(), 'c1', 'c1', $3::jsonb, '[]'::jsonb,
       '{}'::jsonb, '{}'::jsonb, 'c1', 'c1')
     ON CONFLICT (id) DO UPDATE
       SET runtime_config_snapshot = EXCLUDED.runtime_config_snapshot`,
    [
      input.releaseId,
      input.agentId,
      JSON.stringify(input.card === null ? {} : { language: input.card }),
    ],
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
