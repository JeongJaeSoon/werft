import type { EngineTelemetry } from "@werft-ai/runtime-core";

/**
 * What the engine writes about itself, as its monitoring guide lists it:
 * every attribute it sends only with one of its OTEL_LOG_* variables on, or
 * writes `<REDACTED>` in without it, and a command's first word, which it
 * always sends. `error` is not here: without the words
 * it is one word, such as `ShellError`.
 */
export const CLAUDE_TELEMETRY: EngineTelemetry = {
  name: "Claude Code",
  serviceName: "claude-code",
  betaSignals: ["traces"],
  contentAttributes: [
    // OTEL_LOG_USER_PROMPTS
    "prompt",
    "prompt_text",
    "user_prompt",
    "new_context",
    "system_reminders",
    "system_prompt",
    "system_prompt_preview",
    "user_system_prompt",
    "response.model_output",
    // OTEL_LOG_ASSISTANT_RESPONSES
    "response",
    // OTEL_LOG_TOOL_DETAILS
    "bash_argv0",
    "bash_command",
    "file_path",
    "full_command",
    "hook_definitions",
    "hook_matcher",
    "tool_input",
    "tool_parameters",
    "vcs.ref.head.name",
    "vcs.ref.head.revision",
    "workspace.host_paths",
    // OTEL_LOG_TOOL_CONTENT
    "content",
    "diff",
    "output",
    // OTEL_LOG_RAW_API_BODIES, which is never on
    "body",
    "body_ref",
  ],
};
