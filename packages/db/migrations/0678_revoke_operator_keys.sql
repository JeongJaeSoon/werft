-- Operator keys are gone: none is issued any more and no route takes one.
-- The rows stay for the receipts and audit rows that name them.
UPDATE "api_keys" SET "revoked_at" = now() WHERE "kind" = 'operator' AND "revoked_at" IS NULL;
