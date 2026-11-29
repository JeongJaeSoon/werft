import { SURFACE_KIND_VALUES, type SurfaceKind } from "../agents/surfaces.ts";

declare const originRef: unique symbol;

/**
 * A surface's reference to the place an input came from (a Slack message,
 * say). Opaque to all but that surface: the platform keeps it as the surface
 * gave it and reads none of its fields. It names the place only, never who
 * posted there, through which connection, at which level or with what
 * credential.
 */
export type OriginRef = { readonly [originRef]: true };

/** Where an input came from: its surface, and that surface's reference. */
export type InputOrigin = { surface: string; ref: OriginRef };

/**
 * `value` as a surface this build knows, or null. The session acceptance
 * refuses an input's origin of an unknown surface by it, and the session and
 * turn reads show a stored unknown one as none.
 */
export function knownSurface(value: unknown): SurfaceKind | null {
  return SURFACE_KIND_VALUES.find((surface) => surface === value) ?? null;
}
