import { and, isNotNull, not, type SQL } from "drizzle-orm";
import { sessions } from "../schema.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";

/**
 * A session whose requester was disabled and that an admin can still see in
 * the frozen list: one the cleanup hid is left out until it is restored. The
 * list, the policy and the admin's close of pull requests all read this.
 */
export const sessionFrozen = (): SQL =>
  and(
    isNotNull(sessions.takeoverRequiredAt),
    isNotNull(sessions.createdByUserId),
    not(sessionCleanedUp(sessions.id)),
  ) as SQL;
