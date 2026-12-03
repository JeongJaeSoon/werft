-- migrate:no-transaction
-- The `inspected` component: the addresses of the containers that report
-- none of their own (maintenance, the conversation runtime, a one-shot, the
-- local object store), as the scheduler read them from the container
-- runtime. The CHECK only widens, so no row a release wrote fails it; it is
-- added NOT VALID and validated in a statement of its own, so no scan holds
-- a write lock. An image from before writes no such row, and an API from
-- before holds a row it reads off private upstreams as it does any other.
-- Every statement may run again.
ALTER TABLE "installation_component_addresses" DROP CONSTRAINT IF EXISTS "installation_component_addresses_component_check";--> statement-breakpoint
ALTER TABLE "installation_component_addresses" ADD CONSTRAINT "installation_component_addresses_component_check" CHECK ("installation_component_addresses"."component" IN ('api', 'egress-proxy', 'scheduler', 'reconciler', 'slack', 'inspected')) NOT VALID;--> statement-breakpoint
ALTER TABLE "installation_component_addresses" VALIDATE CONSTRAINT "installation_component_addresses_component_check";
