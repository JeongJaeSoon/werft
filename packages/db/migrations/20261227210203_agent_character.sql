-- The drawing beside an agent's name, a kind and a color. An API before the
-- columns still makes agents without them, so both may be null.
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "character_kind" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "character_color" text;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_character_check" CHECK (("agents"."character_kind" IS NULL) = ("agents"."character_color" IS NULL) AND "agents"."character_kind" IN ('boat', 'whale', 'octopus', 'crab', 'lighthouse', 'submarine', 'gull', 'buoy', 'anchor', 'turtle', 'jellyfish', 'starfish', 'penguin', 'walrus', 'container', 'helmet', 'seahorse', 'seal', 'crane', 'lifebuoy') AND "agents"."character_color" IN ('red', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'orange', 'slate', 'brown', 'mint', 'navy', 'sky', 'coral', 'amber'));--> statement-breakpoint
-- One for every agent there is. Within a workspace the 20 kinds are dealt in
-- turn, each in its own color, to the agents in use first and then the
-- archived ones; every further round takes the next of the colors a kind is
-- given in. The first kind differs by workspace.
WITH "kinds" ("place", "kind", "colors") AS (
  SELECT "place", "kind", ARRAY["own"] || array_remove(ARRAY['red', 'yellow', 'green', 'teal', 'blue', 'purple'], "own")
  FROM (VALUES
    (0, 'boat', 'red'),
    (1, 'whale', 'blue'),
    (2, 'octopus', 'pink'),
    (3, 'crab', 'orange'),
    (4, 'lighthouse', 'slate'),
    (5, 'submarine', 'yellow'),
    (6, 'gull', 'slate'),
    (7, 'buoy', 'red'),
    (8, 'anchor', 'teal'),
    (9, 'turtle', 'green'),
    (10, 'jellyfish', 'purple'),
    (11, 'starfish', 'coral'),
    (12, 'penguin', 'sky'),
    (13, 'walrus', 'brown'),
    (14, 'container', 'green'),
    (15, 'helmet', 'amber'),
    (16, 'seahorse', 'purple'),
    (17, 'seal', 'mint'),
    (18, 'crane', 'navy'),
    (19, 'lifebuoy', 'orange')
  ) AS "own" ("place", "kind", "own")
), "dealt" AS (
  SELECT "id",
    ('x' || left(md5("workspace_id"::text), 7))::bit(28)::int AS "start",
    (row_number() OVER (PARTITION BY "workspace_id" ORDER BY "status" = 'archived', "created_at", "id") - 1)::int AS "turn"
  FROM "agents"
)
UPDATE "agents" SET
  "character_kind" = "kinds"."kind",
  "character_color" = "kinds"."colors"[1 + "dealt"."turn" / 20 % cardinality("kinds"."colors")]
FROM "dealt" JOIN "kinds" ON "kinds"."place" = ("dealt"."start" + "dealt"."turn") % 20
WHERE "agents"."id" = "dealt"."id";
