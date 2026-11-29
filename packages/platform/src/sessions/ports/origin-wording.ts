/**
 * A refusal the surface of an input or of its session made, by its code:
 * `source_deleted` a source of the input or session was deleted;
 * `session_source_deleted` the session stopped for it; `emergency_stopped`
 * an admin stopped the agent where the session works.
 */
export type OriginRefusal =
  | "source_deleted"
  | "session_source_deleted"
  | "emergency_stopped";

/** The words the API answers such a refusal with: the surface's own. */
export type OriginWording = (refusal: OriginRefusal) => string;
