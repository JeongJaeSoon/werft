import { sql } from "drizzle-orm";
import { namedLoginMethod, newAdminTold } from "../access-control/index.ts";
import { MEMBER_NOTICE_RECEIPT_OPERATIONS } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

/** Receipt `r` may be one a person is told of; each arm has its own index. */
export const toldReceipts = sql`(
  r.operation IN (${sqlLiterals(MEMBER_NOTICE_RECEIPT_OPERATIONS)})
  OR r.operation = 'reset_password')`;

const byOperator = sql`(r.operation = 'set_primary_owner' AND r.result ->> 'via' = 'operator_cli')`;

/**
 * Of receipt `r`, who is told of it and what. An upgrade that named the primary
 * owner moved nothing, a key its owner revoked is no news, and a password set
 * by an owner's link is the person's own doing.
 */
const OWED = sql`
  SELECT 'api_key_revoked' AS kind,
         r.result ->> 'owner_user_id' AS user_id,
         jsonb_build_object('key_name', r.result ->> 'name') AS facts
  WHERE r.operation = 'revoke_api_key' AND r.result ->> 'by_admin' = 'true'
    AND r.actor ->> 'actor_user_id' IS DISTINCT FROM r.result ->> 'owner_user_id'
  UNION ALL
  SELECT 'primary_owner_received', r.result ->> 'user_id',
         jsonb_build_object('from_name', CASE
           WHEN r.operation = 'transfer_primary_owner' THEN (
             SELECT p.display_name FROM users p
             WHERE p.id::text = r.result ->> 'previous_user_id') END,
           'from_id', r.result ->> 'previous_user_id')
  WHERE r.operation = 'transfer_primary_owner' OR ${byOperator}
  UNION ALL
  SELECT 'primary_owner_given', r.result ->> 'previous_user_id',
         jsonb_build_object(
           'to_name', (SELECT p.display_name FROM users p
                       WHERE p.id::text = r.result ->> 'user_id'),
           'to_id', r.result ->> 'user_id',
           'by', CASE WHEN r.operation = 'transfer_primary_owner'
                      THEN 'self' ELSE 'operator' END)
  WHERE r.operation = 'transfer_primary_owner' OR ${byOperator}
  UNION ALL
  SELECT CASE r.operation WHEN 'link_login_method' THEN 'login_method_linked'
                          ELSE 'login_method_unlinked' END,
         r.actor ->> 'actor_user_id',
         jsonb_build_object('method', ${namedLoginMethod(sql`r.result`)})
  WHERE r.operation IN ('link_login_method', 'unlink_login_method')
  UNION ALL
  SELECT 'password_by_operator', r.target_ref ->> 'user_id',
         jsonb_build_object('changed', r.result -> 'had_password')
  WHERE r.operation = 'reset_password'
    AND r.result ->> 'issued_by' = 'operator_cli'
    AND r.result ? 'had_password'
  UNION ALL
  SELECT 'admin_added', told.user_id::text, told.facts
  FROM (${newAdminTold()}) told`;

/** To the primary owner: who took the workspace's own app out, if not them. */
const ENDED = sql`
  SELECT 'app_disconnected', w.primary_owner_user_id::text,
         jsonb_build_object('by_id', r.actor ->> 'actor_user_id',
           'by_name', (SELECT p.display_name FROM users p
                       WHERE p.id::text = r.actor ->> 'actor_user_id'))
  FROM workspaces w
  WHERE w.id::text = r.owner_id
    AND (r.operation = 'disconnect_slack_system_app'
      OR (r.operation = 'delete_slack_app'
        AND r.result ->> 'notices_ended' = 'true'))
    AND r.actor ->> 'actor_user_id'
      IS DISTINCT FROM w.primary_owner_user_id::text`;

/** What the workspace's own Slack app tells of receipt `r`. */
export const owedInSlack = sql`CROSS JOIN LATERAL (${OWED}) owed`;

/** What the console lists of it: the end of that app too, which it cannot tell. */
export const owedOnWeb = sql`
  CROSS JOIN LATERAL (${OWED} UNION ALL ${ENDED}) owed`;
