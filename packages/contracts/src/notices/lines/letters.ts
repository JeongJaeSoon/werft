import { letter } from "../line.ts";

/**
 * The direct messages about one agent's work, whose words are in `NOTICES`:
 * what their posts are stored under, and what becomes of them.
 */
export const LETTER_LINES = {
  approval_waiting: letter({
    on: "request.parked",
    to: "dm",
    notice: "approval_waiting",
    says: {
      approvalCallDm: {
        form: "ask",
        sign: "your_turn",
        until: "request_settled",
        emptied: "gone",
      },
      approvalCallOver: { form: "result", sign: "note", emptied: "over" },
    },
  }),
  session_ended: letter({
    on: "session.ended",
    to: "dm",
    notice: "session_ended",
    says: {
      "ending.failing": {
        form: "ask",
        sign: "your_turn",
        until: "saved",
        emptied: "gone",
      },
      "ending.closed": { form: "result", sign: "note", emptied: "ended" },
      "ending.expired": { form: "result", sign: "stopped", emptied: "expired" },
      "ending.cut_off": { form: "result", sign: "stopped", emptied: "stopped" },
      "ending.unconfirmed": {
        form: "result",
        sign: "waiting",
        emptied: "gone",
      },
    },
  }),
  work_finished: letter({
    on: "turn.answered",
    to: "dm",
    notice: "work_finished",
    says: {
      "emoji.finished": { form: "result", sign: "done", emptied: "done" },
    },
  }),
  agent_published: letter({
    on: "agent.published",
    to: "dm",
    notice: "agent_published",
    says: {
      "published.person": {
        form: "result",
        sign: "done",
        emptied: "published",
      },
    },
  }),
  channel_outsiders: letter({
    on: "channel.outsiders",
    to: "dm",
    notice: "channel_outsiders",
    says: {
      agentAccountGuestPausedAdmin: {
        form: "result",
        sign: "stopped",
        emptied: "gone",
      },
      agentAccountGuestsLeftAdmin: {
        form: "ask",
        sign: "your_turn",
        until: "guest_pause_over",
        emptied: "gone",
      },
      channelSharedAdmin: {
        form: "ask",
        sign: "stopped",
        until: "channel_unshared",
        emptied: "gone",
      },
    },
  }),
  docker_requested: letter({
    on: "agent.docker",
    to: "dm",
    notice: "docker_requested",
    says: {
      "repository.docker_on": {
        form: "ask",
        sign: "note",
        until: "docker_settled",
        emptied: "gone",
      },
    },
  }),
  // Each of these has its manager look into something, so none outlives it.
  isolation_lowered: letter({
    on: "session.isolation_lowered",
    to: "dm",
    notice: "isolation_lowered",
    says: {
      "isolation.lowered": { form: "result", sign: "note", emptied: "gone" },
    },
  }),
  session_signals: letter({
    on: "session.signals",
    to: "dm",
    notice: "session_signals",
    says: {
      "session.signals": { form: "result", sign: "note", emptied: "gone" },
    },
  }),
  address_requests_settled: letter({
    on: "address.asked",
    to: "dm",
    notice: "address_requests_settled",
    says: {
      "addresses.cancelled": {
        form: "result",
        sign: "note",
        emptied: "requestCancelled",
      },
      "addresses.decided": { form: "result", sign: "note", emptied: "gone" },
    },
  }),
} as const;
