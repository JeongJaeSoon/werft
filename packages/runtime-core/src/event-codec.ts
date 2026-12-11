import type {
  RuntimeKind,
  SessionEventPayload,
  ToolCall,
  ToolCallKind,
} from "@werft-ai/contracts";

/**
 * A tool call told in engine-neutral words. `target` is the one thing the
 * call is about (a file path, a command line, a URL, a search pattern), as
 * the engine's input gave it; null when the input names none. The control
 * plane shortens it and takes out what could be a secret.
 * `targetIsUrl` is set when the input field it came from holds a URL and
 * nothing else (a fetch's `url`, not a search's query).
 */
export interface ToolCallDescription {
  readonly kind: ToolCallKind;
  readonly target: string | null;
  readonly targetIsUrl?: true;
}

/**
 * Reads the public events a runtime's adapter wrote and adds the
 * engine-neutral fields beside their v1 payload. The control plane runs it
 * on every event it stores, so what an older worker sent gets them too.
 */
export interface EventCodec {
  readonly kind: RuntimeKind;
  /**
   * The event with the neutral fields it lacks added; fields already there
   * are kept, and the v1 fields are never changed.
   */
  withNeutralFields(event: SessionEventPayload): SessionEventPayload;
  /**
   * A tool this engine does not know, or an input it cannot read, is
   * `other` with no target: nothing is guessed.
   */
  describeToolCall(call: ToolCall): ToolCallDescription;
}
