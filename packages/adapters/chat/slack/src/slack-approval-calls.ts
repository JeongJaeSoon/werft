import {
  approvalCallAbsentText,
  DEFAULT_USER_LOCALE,
} from "@werft-ai/contracts";
import {
  approvalCallDmKey,
  approvalCallReach,
  type ChannelMembership,
  type DeliveryOutcome,
  type SurfaceApprovalCalls,
  type SurfaceOutboxBody,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { publicChannelsOf } from "./channel-read-audience.ts";
import {
  type RowDeliveryInput,
  SLACK_RETRY_AFTER_MAX_MS,
} from "./outbox-delivery.ts";
import type { SlackChannelMembers } from "./slack-channel-members.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import { slackInboundBackoffMs } from "./slack-inbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";
import { slackNameWithin } from "./slack-sender-name.ts";

const NAME_MAX = 50;

type Called = SurfaceApprovalCalls["people"][number];
type InChannel = { agentId: string; channelId: string; userId: string };

/** How the people a request waits on are called, judged as each row is sent. */
export function createSlackApprovalCalls(deps: {
  members: Pick<SlackChannelMembers, "membership"> | undefined;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  slack: Pick<SlackBotApi, "channelPlace">;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
}) {
  const answersOf = (
    workspaceId: string,
    asked: readonly InChannel[],
    onWait: (seconds: number) => void = () => {},
  ): Promise<ChannelMembership[]> =>
    Promise.all(
      asked.map(
        async (question) =>
          (await deps.members?.membership(
            { workspaceId, ...question },
            onWait,
          )) ?? "unconfirmed",
      ),
    );

  const channelsOf = ({
    channels,
    user_id,
  }: NonNullable<SurfaceOutboxBody["member_of"]>): InChannel[] =>
    channels.map(({ agent_id, channel_id }) => ({
      agentId: agent_id,
      channelId: channel_id,
      userId: user_id,
    }));

  /** As `notMember`, of a message that is up and about to change. */
  const mayRead = async ({
    workspaceId,
    body: { member_of },
  }: {
    workspaceId: string;
    body: SurfaceOutboxBody;
  }): Promise<"yes" | "no" | "unknown"> => {
    if (member_of === undefined) return "yes";
    const answers = await answersOf(workspaceId, channelsOf(member_of));
    if (answers.includes("not_member")) return "no";
    return answers.includes("unconfirmed") ? "unknown" : "yes";
  };

  // Each person's place in a channel as Slack says now, and the try to make
  // later while it does not; null once none is left.
  const membership = async (
    { row, attempts }: RowDeliveryInput,
    asked: readonly InChannel[],
  ): Promise<{
    answers: ChannelMembership[];
    later: DeliveryOutcome | null;
  }> => {
    const waits: number[] = [];
    const answers = await answersOf(row.workspaceId, asked, (seconds) =>
      waits.push(seconds),
    );
    return {
      answers,
      later:
        attempts >= SLACK_SEND_MAX_ATTEMPTS
          ? null
          : {
              kind: "retry",
              code: "member_unconfirmed",
              retryAfterMs:
                waits.length === 0
                  ? slackInboundBackoffMs(attempts)
                  : Math.min(
                      SLACK_RETRY_AFTER_MAX_MS,
                      Math.max(...waits) * 1000,
                    ),
            },
    };
  };

  /**
   * Work of private channels is told in a direct message only to a member of
   * each, as Slack says now; null lets the message go.
   */
  const notMember = async (
    input: RowDeliveryInput,
  ): Promise<DeliveryOutcome | null> => {
    const asked = input.row.body.member_of;
    if (asked === undefined) return null;
    const { answers, later } = await membership(input, channelsOf(asked));
    if (answers.includes("not_member")) {
      return { kind: "failed", code: "not_member" };
    }
    if (!answers.includes("unconfirmed")) return null;
    return later ?? { kind: "failed", code: "member_unconfirmed" };
  };

  /** The message opened with its work's channel, while Slack says it is public. */
  const namingChannel = async (
    input: RowDeliveryInput,
  ): Promise<RowDeliveryInput> => {
    const { called_in, ...body } = input.row.body;
    if (called_in === undefined) return input;
    const { conversationScope: scope, workspaceId, appId } = input.row;
    const token = await deps.botToken(workspaceId, appId).catch(() => null);
    const [named] = await publicChannelsOf(deps.slack, token, [called_in]);
    // The outbox drops a channel other than its session's own.
    const own = scope?.kind === "channel" && scope.channelId === called_in;
    if (!named || !own) return { ...input, row: { ...input.row, body } };
    const { person_notice: notice } = body;
    const said = notice?.said;
    return {
      ...input,
      row: {
        ...input.row,
        body: {
          ...body,
          called_in,
          text: `<#${called_in}> · ${body.text}`,
          ...(notice &&
            said?.kind === "approval_waiting" &&
            said.facts.state === "waiting" && {
              person_notice: {
                ...notice,
                said: {
                  kind: said.kind,
                  facts: { ...said.facts, channel: called_in },
                },
              },
            }),
        },
      },
    };
  };

  const dm = (
    { row }: RowDeliveryInput,
    { kept_to }: SurfaceApprovalCalls,
    person: Called,
  ) =>
    deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.appId,
      installationId: row.installationId,
      kind: "approval_dm",
      channelId: person.slack_user_id,
      threadTs: "",
      surfaceUserId: null,
      sessionId: row.sessionId,
      sessionLinkId: null,
      body: {
        ...person.dm,
        approver_as: person.as,
        ...(row.body.called && { called: true }),
        ...(kept_to.length > 0
          ? { member_of: { user_id: person.user_id, channels: kept_to } }
          : { called_in: row.channelId }),
      },
      dedupeKey: approvalCallDmKey(row.dedupeKey, person.user_id),
    });

  /**
   * Sends a thread's line with the people its channel has mentioned, and the
   * rest reached as `approvalCallReach` says. A thread that will not take the
   * line at all leaves each a direct message.
   */
  const call = async (
    input: RowDeliveryInput,
    calls: SurfaceApprovalCalls,
    send: (input: RowDeliveryInput) => Promise<DeliveryOutcome>,
  ): Promise<DeliveryOutcome> => {
    const { row } = input;
    const { answers, later } = await membership(
      input,
      calls.people.map((person) => ({
        agentId: row.agentId,
        channelId: row.channelId,
        userId: person.user_id,
      })),
    );
    if (later !== null && answers.includes("unconfirmed")) return later;
    const reached = { mention: [], dm: [], invite: [] } as Record<
      ReturnType<typeof approvalCallReach>,
      Called[]
    >;
    calls.people.forEach((person, index) => {
      const answer = answers[index] ?? "unconfirmed";
      reached[approvalCallReach(answer, calls.kept_to.length > 0)].push(person);
    });
    for (const person of reached.dm) await dm(input, calls, person);
    const { calls: _, ...body } = row.body;
    const locale = body.locale ?? DEFAULT_USER_LOCALE;
    const mentioned = reached.mention.map((person) => person.slack_user_id);
    const absent = (["dm", "invite"] as const).flatMap((how) =>
      reached[how].length === 0
        ? []
        : [
            approvalCallAbsentText(
              locale,
              how,
              reached[how].map(({ name }) => slackNameWithin(name, NAME_MAX)),
            ),
          ],
    );
    const outcome = await send({
      ...input,
      row: {
        ...row,
        body: {
          ...body,
          text: [
            [...mentioned.map((id) => `<@${id}>`), body.text].join(" "),
            ...absent,
          ].join("\n"),
          mention_user_ids: mentioned,
        },
      },
    });
    if (outcome.kind === "failed") {
      for (const person of calls.people) await dm(input, calls, person);
    }
    return outcome;
  };

  return { notMember, mayRead, namingChannel, call };
}
