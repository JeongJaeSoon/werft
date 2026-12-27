import type { z } from "zod";
import type { LookAroundChannelSkip } from "../api/routines.ts";

// A look-around routine reads the places it watches on each run and proposes
// work it finds there; a person starts each proposal. Types only, like the
// rest of routines.

/**
 * What a watched place is: a repository's code, its issues and pull requests,
 * its CI workflows, the agent's past tasks, a workspace connector, or a public
 * Slack channel the agent is in.
 */
export type LookAroundSourceKind =
  | "code"
  | "issues"
  | "ci"
  | "past_tasks"
  | "connector"
  | "channel";

/**
 * One place a look-around routine watches, under an id the routine gives it:
 * a repository by its catalog id, as the agent's GitHub settings name it; a
 * workspace MCP server by its id; the agent's own past tasks; or a channel of
 * the routine's install by its Slack id.
 */
export type LookAroundSource =
  | {
      id: string;
      kind: Extract<LookAroundSourceKind, "code" | "issues" | "ci">;
      repositoryId: string;
    }
  | { id: string; kind: "connector"; serverId: string }
  | { id: string; kind: "past_tasks" }
  | { id: string; kind: "channel"; channelId: string };

/**
 * The one thing in a place a proposal is about. An issue and a pull request
 * of one repository share their numbers.
 */
export type LookAroundItem =
  | { kind: "issue"; number: number }
  | { kind: "pull_request"; number: number }
  | { kind: "workflow"; name: string }
  | { kind: "task"; taskId: string }
  | { kind: "connector_item"; id: string }
  | { kind: "message"; ts: string };

/** A proposal's target: its place and its item, as one comparable string. */
export type LookAroundTargetKey = string & z.$brand<"LookAroundTargetKey">;

/**
 * Why a run did not read one of its places: GitHub refused the reads, they
 * failed, none was asked for, the agent's settings no longer let it, no run
 * can read such a place yet, or a channel's own reason.
 */
export type LookAroundUnread =
  | "refused"
  | "failed"
  | "not_read"
  | "turned_off"
  | "not_yet"
  | LookAroundChannelSkip;
