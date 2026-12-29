-- migrate:no-transaction
-- The index over the receipts a person is told of takes in the recovery of an
-- owner, by the name it is written under from here on. It is built
-- concurrently, so receipts are written meanwhile. Every statement may run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "receipts_member_notice_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "receipts_member_notice_idx" ON "receipts" USING btree ("owner_id","created_at") WHERE "receipts"."operation" IN ('revoke_api_key', 'transfer_primary_owner', 'set_primary_owner', 'disconnect_slack_system_app', 'delete_slack_app', 'link_login_method', 'unlink_login_method', 'change_member_role', 'accept_invite', 'recover_admin', 'recover_owner');--> statement-breakpoint
RESET lock_timeout;
