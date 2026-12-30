CREATE TABLE "egress_allow_request_co_askers" (
	"request_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egress_allow_request_co_askers_request_id_agent_id_user_id_pk" PRIMARY KEY("request_id","agent_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "egress_allow_request_co_askers" ADD CONSTRAINT "egress_allow_request_co_askers_ask_fk" FOREIGN KEY ("request_id","agent_id") REFERENCES "public"."egress_allow_request_agents"("request_id","agent_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "egress_allow_request_co_askers_user_idx" ON "egress_allow_request_co_askers" USING btree ("workspace_id","user_id");