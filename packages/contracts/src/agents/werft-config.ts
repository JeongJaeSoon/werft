// What a repository's `.werft/config.yaml` says about the sessions opened on
// it, once read. Plain types and constants only; reading the file and merging
// several repositories' files live in the platform.

/** When a command line runs. `on_request` is a separate setting, not a moment. */
export const WERFT_CONFIG_MOMENTS = ["session_start", "resume"] as const;
export type WerftConfigMoment = (typeof WERFT_CONFIG_MOMENTS)[number];

export type WerftConfigCommand = {
  readonly run: string;
  /** The moments it runs at, or `on_request`: not by itself, only when asked for or needed. */
  readonly when: readonly WerftConfigMoment[] | "on_request";
};

export type WerftConfig = {
  readonly version: 1;
  /** Tool name to version, such as `node` to `"22"`. */
  readonly tools: Readonly<Record<string, string>>;
  readonly docker: boolean;
  /** Variables that are not secret. */
  readonly env: Readonly<Record<string, string>>;
  /** Commands that end, in order. */
  readonly setup: readonly WerftConfigCommand[];
  /** Commands that keep running, in order. */
  readonly start: readonly WerftConfigCommand[];
};

/**
 * What reading a repository's `.werft/config.yaml` came to. `absent` is a
 * branch whose tree has no file; a repository or branch that cannot be read
 * is `unreachable`.
 */
export const WERFT_CONFIG_READ_OUTCOMES = [
  "ok",
  "absent",
  "unreachable",
  "invalid",
  "unknown_version",
] as const;
export type WerftConfigReadOutcome =
  (typeof WERFT_CONFIG_READ_OUTCOMES)[number];

/** Why a turn's commands were not run. */
export const WERFT_CONFIG_FAILURE_REASONS = [
  // The agent's tool permission or auto mode refused the command.
  "refused",
  "command_failed",
  // The turn ended without saying what happened.
  "no_result",
] as const;
export type WerftConfigFailureReason =
  (typeof WERFT_CONFIG_FAILURE_REASONS)[number];

/** What came of the commands a turn was told to run. */
export type WerftConfigResult =
  | { readonly ran: true }
  | { readonly ran: false; readonly reason: WerftConfigFailureReason };
