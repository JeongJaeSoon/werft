-- User variables were retired in v0.6.13, whose notes promised their values
-- would leave the database two releases later. Names go with them: nothing
-- reads either. Receipts keep what they recorded.
DELETE FROM "env_variable_grants";--> statement-breakpoint
DELETE FROM "env_variables";
