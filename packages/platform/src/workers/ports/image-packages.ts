import type { ImagePackages, ImagePackagesDigest } from "@werft-ai/contracts";
import type { FenceRejection, WorkerFence } from "./worker-unit-of-work.ts";

/**
 * Why a list handed in was not kept: the attempt's claim announced no digest,
 * or another one than the list's.
 */
export type ImagePackagesRefusal =
  | { outcome: "not_announced" }
  | { outcome: "other_digest" };

/** A kept list, with when it was first kept. */
export type KeptImagePackages = {
  digest: ImagePackagesDigest;
  packages: ImagePackages;
  reportedAt: Date;
};

/**
 * The package lists worker images announced, one per digest. The first list
 * kept under a digest stays: a later one under it changes nothing.
 */
export interface ImagePackagesStore {
  /** Whether a list is kept under the digest. */
  holds(digest: ImagePackagesDigest): Promise<boolean>;
  /** Every kept list, the most recently first kept first. */
  list(): Promise<KeptImagePackages[]>;
  /**
   * Keeps the list when the fenced attempt's claim announced `digest`, in
   * the transaction that holds the fence. `stored` is false when a list was
   * already kept under it.
   */
  keep(
    fence: WorkerFence,
    digest: ImagePackagesDigest,
    packages: ImagePackages,
  ): Promise<
    { outcome: "ok"; stored: boolean } | ImagePackagesRefusal | FenceRejection
  >;
}
