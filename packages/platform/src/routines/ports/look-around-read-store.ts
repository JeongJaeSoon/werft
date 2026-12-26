import type {
  LookAroundSource,
  LookAroundSourceKind,
  LookAroundUnread,
} from "@werft-ai/contracts";
import type { RoutineRecord } from "./routine-store.ts";

/**
 * One place of a look-around run as the server judged it once the run was
 * over, with what its channel has been told so far, so the next run reads
 * the one before it alone.
 */
export type LookAroundPlaceRead = {
  sourceId: string;
  kind: LookAroundSourceKind;
  /** As a post names it; empty for a channel that is not to be named. */
  name: string;
  /** Null when it was read; absent when nothing tells, its counts as before. */
  unread?: LookAroundUnread | null;
  /** The runs in a row that did not read it. */
  unreadRuns: number;
  /** The last of them, in a row, that asked for nothing there. */
  notReadRuns: number;
  /** The reason the channel, or the card it was started from, was last told. */
  told: LookAroundUnread | null;
  /**
   * The run whose post says so, while that post is not known to be up; it may
   * still go up, or be up.
   */
  toldIn?: string;
  /** What this run has to tell the channel of it, `told` its reason. */
  news?: "unread" | "readable";
};

/** What a run's session is on record to have asked for, up to the run's end. */
export type LookAroundReadEvidence = {
  /** The repositories its files were from, by catalog id. */
  repositories: string[];
  /** Its reads of GitHub's API. */
  requests: { path: string; status: number | null; endReason: string | null }[];
  /** Werft let a read of GitHub's API out of it no further; of what is not kept. */
  readRefusedHere: boolean;
  tools: { name: string; outcome: string }[];
  /**
   * Whether `tools` has every call the run made: `coming` while they may still
   * be waited for, `late` once the run is to be judged without them.
   */
  toolRecords: "in" | "coming" | "late";
  /** The channels read for it; `unread` as `LookAroundPlaceRead` has it. */
  channels: {
    sourceId: string;
    /** As this run read it, else as the routine's last run that did. */
    name: string | null;
    unread?: LookAroundUnread | null;
  }[];
};

export type UnjudgedLookAroundRun = {
  runId: string;
  /** It did not open, as a place was no longer the agent's to read. */
  skipped: boolean;
  routine: Pick<RoutineRecord, "id" | "workspaceId" | "agentId"> & {
    sources: LookAroundSource[];
  };
};

export interface LookAroundReadStore {
  /**
   * The latest look-around runs that went through, or did not for a place
   * that could not be read, over long enough for their records to be in and
   * not judged yet, `limit` at most.
   */
  unjudged(limit: number): Promise<UnjudgedLookAroundRun[]>;
  evidence(runId: string): Promise<LookAroundReadEvidence>;
  /**
   * The places as the routine's last judged run before this one left them;
   * what a post that did not go up was to say is not told.
   */
  before(runId: string): Promise<LookAroundPlaceRead[] | null>;
  /** What the card a routine was started from said of its places. */
  toldOnCard(
    routine: UnjudgedLookAroundRun["routine"],
  ): Promise<Map<string, LookAroundUnread>>;
  /** Kept once: a run judged already stays as it is. */
  keep(runId: string, reads: readonly LookAroundPlaceRead[]): Promise<void>;
}
