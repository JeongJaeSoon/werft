import {
  type McpServerIcon,
  mcpBrandOf,
  PHOTO_CONTENT_TYPE_VALUES,
} from "@werft-ai/contracts";
import type { Photo } from "../../access-control/ports/profile-store.ts";
import {
  OUTSIDE_IMAGE_MAX_BYTES,
  OUTSIDE_IMAGE_TIMEOUT_MS,
  photoContentType,
} from "../../outside-image.ts";
import type { WorkspaceMcpServerRecord } from "../ports/workspace-mcp-store.ts";
import { OutboundRefusedError } from "../ports/workspace-mcp-store.ts";
import type { ServerIcon, WorkspaceMcpRemoteDeps } from "./remote.ts";

const TAKEN_TYPES: readonly string[] = [
  ...PHOTO_CONTENT_TYPE_VALUES,
  "image/jpg",
];

/** What the server is drawn with; left out for its name's letters. */
export function iconView(
  record: Pick<WorkspaceMcpServerRecord, "url" | "iconVersion">,
): { icon?: McpServerIcon } {
  const brand = mcpBrandOf(record.url);
  if (brand !== null) return { icon: { kind: "brand", brand } };
  return record.iconVersion === null
    ? {}
    : { icon: { kind: "own", version: record.iconVersion } };
}

function photoOf(bytes: Uint8Array): Photo | null {
  const contentType =
    bytes.length > OUTSIDE_IMAGE_MAX_BYTES ? null : photoContentType(bytes);
  return contentType === null ? null : { contentType, bytes };
}

/**
 * The icon a server names for itself, from inside its answer or from its own
 * https origin, with no credential and no redirect followed. Null when it
 * names none we show; undefined when it could not be fetched now, which
 * leaves the one stored before.
 */
export async function serverIcon(
  deps: WorkspaceMcpRemoteDeps,
  server: { url: string; icons: readonly ServerIcon[] },
): Promise<Photo | null | undefined> {
  const icon = server.icons.find(
    ({ mimeType }) => mimeType === null || TAKEN_TYPES.includes(mimeType),
  );
  const src = icon === undefined ? null : URL.parse(icon.src);
  if (src === null) return null;
  if (src.protocol === "data:") {
    const [head, body] = src.href.split(",", 2);
    // Longer than its base64 could be: not decoded only to be dropped.
    return head?.endsWith(";base64") !== true ||
      body === undefined ||
      body.length > OUTSIDE_IMAGE_MAX_BYTES * 1.4
      ? null
      : photoOf(Buffer.from(body, "base64"));
  }
  if (
    src.protocol !== "https:" ||
    src.origin !== new URL(server.url).origin ||
    src.username !== "" ||
    src.password !== "" ||
    !deps.allowsUrl(src.href)
  ) {
    return null;
  }
  try {
    const { status, bytes } = await deps.http({
      url: src.href,
      method: "GET",
      timeoutMs: OUTSIDE_IMAGE_TIMEOUT_MS,
      maxBodyBytes: OUTSIDE_IMAGE_MAX_BYTES,
    });
    return status === 200 && bytes !== undefined ? photoOf(bytes) : null;
  } catch (error) {
    if (error instanceof OutboundRefusedError) return undefined;
    throw error;
  }
}
