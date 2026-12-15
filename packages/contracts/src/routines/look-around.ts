import type { z } from "zod";

// A look-around routine reads the places it watches on each run and proposes
// work it finds there; a person starts each proposal. Types only, like the
// rest of routines.

/**
 * What a watched place is: a repository's code, its issues and pull requests,
 * its CI workflows, the agent's past tasks, or a workspace connector.
 */
export type LookAroundSourceKind =
  | "code"
  | "issues"
  | "ci"
  | "past_tasks"
  | "connector";

/** One place a look-around routine watches, under an id the routine gives it. */
export type LookAroundSource = { id: string; kind: LookAroundSourceKind };

/**
 * The one thing in a place a proposal is about. An issue and a pull request
 * of one repository share their numbers.
 */
export type LookAroundItem =
  | { kind: "issue"; number: number }
  | { kind: "pull_request"; number: number }
  | { kind: "workflow"; name: string }
  | { kind: "task"; taskId: string }
  | { kind: "connector_item"; id: string };

/** A proposal's target: its place and its item, as one comparable string. */
export type LookAroundTargetKey = string & z.$brand<"LookAroundTargetKey">;
