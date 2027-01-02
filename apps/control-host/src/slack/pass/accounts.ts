import { createPostgresLinkedSlackAccountStore } from "@werft-ai/db";
import { slackDeactivatedAccountStep } from "../deactivated-accounts.ts";
import { slackLinkedKindFill } from "../linked-kinds.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";

export async function checkAccounts(parts: SlackRole & PassCalls) {
  const { db, linkedKinds, logger, reads, slackApi } = parts;
  await slackLinkedKindFill({
    accounts: createPostgresLinkedSlackAccountStore(db),
    kinds: linkedKinds,
    logger,
  });
  await slackDeactivatedAccountStep({ ...reads, slack: slackApi });
}
