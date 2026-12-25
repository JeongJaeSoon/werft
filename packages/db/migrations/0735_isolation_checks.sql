CREATE TABLE "isolation_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"fingerprint" text NOT NULL,
	"verdict" text NOT NULL,
	"reason_codes" text[] NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"node" text,
	"pod_uid" text,
	CONSTRAINT "isolation_checks_kind_check" CHECK ("isolation_checks"."kind" IN ('worker', 'docker')),
	CONSTRAINT "isolation_checks_verdict_check" CHECK ("isolation_checks"."verdict" IN ('passed', 'failed', 'unproven')),
	CONSTRAINT "isolation_checks_reason_codes_check" CHECK ("isolation_checks"."reason_codes" <@ ARRAY['host_devices_visible', 'no_virtio_devices', 'same_kernel_as_node', 'not_a_vm_runtime', 'network_reached', 'admission_missing', 'source_spoofed', 'peer_impersonated', 'no_kata_node', 'target_unknown', 'probe_unreadable', 'ipv6_unproven', 'settings_changed']::text[]),
	CONSTRAINT "isolation_checks_passed_check" CHECK (("isolation_checks"."verdict" = 'passed') = (cardinality("isolation_checks"."reason_codes") = 0))
);
--> statement-breakpoint
CREATE INDEX "isolation_checks_kind_idx" ON "isolation_checks" USING btree ("kind","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "isolation_checks_pod_idx" ON "isolation_checks" USING btree ("pod_uid") WHERE "isolation_checks"."pod_uid" IS NOT NULL;