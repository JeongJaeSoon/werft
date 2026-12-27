ALTER TABLE "monitoring_connections" DROP CONSTRAINT "monitoring_connections_source_check";--> statement-breakpoint
ALTER TABLE "monitoring_connections" ADD COLUMN "include_content" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "monitoring_connections" ADD CONSTRAINT "monitoring_connections_content_check" CHECK (NOT ("monitoring_connections"."source" = 'werft' AND "monitoring_connections"."include_content"));
