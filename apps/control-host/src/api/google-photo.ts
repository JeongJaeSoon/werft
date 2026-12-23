import type { PhotoContentType } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  OutsideError,
  type Photo,
  type ProfileStore,
} from "@werft-ai/platform";
import { WorkGate } from "./auth.ts";
import { OidcUnavailableError } from "./oidc/errors.ts";
import type { OidcIdentity } from "./oidc/flow.ts";
import { GOOGLE_ISSUER } from "./oidc/issuer-rules.ts";
import {
  createProviderRequest,
  type PinnedRequest,
} from "./oidc/provider-http.ts";

// The hosts Google serves account photos from. Not every name under
// googleusercontent.com: Google Cloud gives those to its customers' machines.
const PHOTO_HOST = /^lh[3-6]\.googleusercontent\.com$/;
const PHOTO_MAX_BYTES = 256 * 1024;
const PHOTO_TIMEOUT_MS = 5_000;
const CONCURRENT_FETCHES = 4;
const QUEUED_FETCHES = 32;

/** Why a photo was not taken. Never carries the address, which is personal. */
class PhotoRefusedError extends OutsideError {
  constructor(readonly reason: string) {
    super("http", `Photo not taken: ${reason}`);
  }
}

/** The format the bytes are in; null when it is none a photo may have. */
function photoContentType(bytes: Uint8Array): PhotoContentType | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("RIFF") && head.startsWith("WEBP", 8)) {
    return "image/webp";
  }
  return null;
}

async function fetchPhoto(
  request: PinnedRequest,
  picture: unknown,
): Promise<Photo> {
  const url = typeof picture === "string" ? URL.parse(picture) : null;
  if (
    url === null ||
    url.protocol !== "https:" ||
    url.port !== "" ||
    !PHOTO_HOST.test(url.hostname)
  ) {
    throw new PhotoRefusedError("address_not_allowed");
  }
  // Public addresses only, and a redirect comes back as the answer it is.
  const { status, bytes } = await request(
    url.href,
    { timeoutMs: PHOTO_TIMEOUT_MS, maxBodyBytes: PHOTO_MAX_BYTES },
    { plainHttp: "refuse", privateHosts: [] },
  );
  if (status !== 200) throw new PhotoRefusedError(`status_${status}`);
  const contentType = photoContentType(bytes);
  if (contentType === null) throw new PhotoRefusedError("not_an_image");
  return { contentType, bytes };
}

/**
 * Brings a person's photo up to date after a Google sign-in. The sign-in does
 * not wait for it: the returned promise never rejects, and a photo that could
 * not be fetched leaves the one stored before. Fetched at every sign-in,
 * since Google does not say that a new photo gets a new address.
 */
export function createGooglePhotoSync(deps: {
  profiles: Pick<ProfileStore, "syncPhoto">;
  request?: PinnedRequest;
  logger?: StructuredLogger;
}): (userId: string, identity: OidcIdentity) => Promise<void> {
  const request = deps.request ?? createProviderRequest();
  const gate = new WorkGate(CONCURRENT_FETCHES, QUEUED_FETCHES);
  return async (userId, { issuer, subject, claims }) => {
    if (issuer !== GOOGLE_ISSUER) return;
    const slot = gate.tryAcquire();
    if (!slot) {
      deps.logger?.warn("Google photo skipped", { reason: "busy" });
      return;
    }
    const release = await slot;
    try {
      const { picture } = claims;
      await deps.profiles.syncPhoto(
        { userId, issuer, subject },
        // Google leaves the claim out for an account without a photo.
        picture === undefined ? null : await fetchPhoto(request, picture),
      );
    } catch (error) {
      deps.logger?.warn("Google photo not updated", {
        user_id: userId,
        reason:
          error instanceof PhotoRefusedError
            ? error.reason
            : error instanceof OidcUnavailableError
              ? error.kind
              : "storage",
      });
    } finally {
      release();
    }
  };
}
