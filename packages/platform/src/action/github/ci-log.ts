import { LogTail, logLines } from "../../read-lines.ts";
import { maskSecrets } from "../../text-checks.ts";
import type { WorkflowLogReadable } from "../ports/capabilities.ts";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubWorkflowJob,
} from "../ports/github-api.ts";

// A run's jobs and a job's log, as every read tool of an agent shows them.

/** The most jobs of a run a read names. */
const CI_JOBS_SHOWN = 20;
/** The most characters of a job's name a read shows. */
const CI_JOB_NAME_CHARS = 300;

export type CiJob = Pick<
  GitHubWorkflowJob,
  "id" | "name" | "status" | "conclusion"
>;

/** A job as a read names it, its name masked. */
const shownJob = (job: GitHubWorkflowJob): CiJob => ({
  id: job.id,
  name: [...maskSecrets(job.name)].slice(0, CI_JOB_NAME_CHARS).join(""),
  status: job.status,
  conclusion: job.conclusion,
});

/**
 * The job of a run whose log is asked for: the one named, else the first that
 * failed; undefined when there is none. The token reads its one repository, so
 * another's run is not found there; a job of another run is not taken for one
 * of this run, whatever the list holds.
 */
export async function ciJobOf(
  api: Pick<WorkflowLogReadable, "listWorkflowRunJobs">,
  runId: number,
  jobId: number | undefined,
): Promise<{ job: CiJob | undefined; jobs: CiJob[]; failedJobIds: number[] }> {
  const jobs: GitHubWorkflowJob[] = [];
  for (let page = 1; ; page += 1) {
    const listed = await api.listWorkflowRunJobs(runId, page);
    jobs.push(...listed.jobs.filter((job) => job.runId === runId));
    if (
      listed.jobs.length < GITHUB_PAGE_ITEMS ||
      page * GITHUB_PAGE_ITEMS >= listed.total
    ) {
      break;
    }
  }
  const failed = jobs.filter((job) => job.conclusion === "failure");
  const job =
    jobId === undefined ? failed[0] : jobs.find((one) => one.id === jobId);
  return {
    job: job && shownJob(job),
    jobs: jobs.slice(0, CI_JOBS_SHOWN).map(shownJob),
    failedJobIds: failed.slice(0, CI_JOBS_SHOWN).map((one) => one.id),
  };
}

/** The end of a job's log, or what comes before `beforeLine`. */
export async function ciLogTail(
  api: Pick<WorkflowLogReadable, "readJobLog">,
  jobId: number,
  beforeLine: number | undefined,
  signal: AbortSignal,
): Promise<LogTail> {
  const tail = new LogTail(beforeLine);
  for await (const line of logLines(await api.readJobLog(jobId, signal))) {
    tail.push(line);
  }
  return tail;
}
