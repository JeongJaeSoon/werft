import {
  createPostgresChannelMemberStore,
  createPostgresMemberCheckStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
} from "@werft-ai/db";
import { consoleOriginFrom } from "../../api/slack-config.ts";
import { wireLinkedSlackKinds } from "../../wiring/authorization.ts";
import { wireSlackChannelMembers } from "../../wiring/slack-api.ts";
import { wireSlackOutbound } from "../../wiring/slack-worker.ts";
import type { SlackRole } from "../role.ts";
import { slackOutboundDeps } from "../traced-calls.ts";
import type { PassStart } from "./start.ts";

export type PassCalls = ReturnType<typeof wireCalls>;

/** How the steps reach Slack and read its channels and people. */
export function wireCalls(parts: SlackRole & PassStart) {
  const { db, secretKey, environment, otel, outbox, calling, logger, send } =
    parts;
  const secrets = createPostgresSecretStore(db, secretKey);
  const consoleOrigin = consoleOriginFrom(environment);
  const {
    api: slackApi,
    botToken,
    delivery,
    foot,
  } = wireSlackOutbound({
    ...slackOutboundDeps(otel, {
      posts: outbox,
      apiUrl: calling.apiUrl,
      secrets,
      consoleOrigin,
      logger,
    }),
    ...send,
  });
  // Here Slack may be asked: for an approval wait's direct message the
  // reconciler could not place in a private channel, and a follow-up there.
  const reads = {
    db,
    ...calling,
    appStore: createPostgresSlackAppStore(db, secretKey),
    secrets: () => createPostgresSecretStore(db, secretKey),
    logger,
  };
  const members = wireSlackChannelMembers({
    ...reads,
    store: createPostgresChannelMemberStore(db),
    checks: createPostgresMemberCheckStore(db),
  });
  const linkedKinds = wireLinkedSlackKinds(reads);
  return {
    secrets,
    consoleOrigin,
    slackApi,
    botToken,
    delivery,
    foot,
    reads,
    members,
    linkedKinds,
  };
}
