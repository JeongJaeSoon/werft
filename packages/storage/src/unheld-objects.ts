import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
} from "@aws-sdk/client-s3";
import { S3_METADATA_REQUEST_TIMEOUT_MS, type S3ClientLike } from "./s3.ts";

const METADATA = { requestTimeout: S3_METADATA_REQUEST_TIMEOUT_MS } as const;

/** One version of an object that may be deleted; no id in a plain bucket. */
export type UnheldObject = { key: string; versionId?: string };

type Listed = { Key?: string; VersionId?: string }[];
type Page = {
  Contents?: Listed;
  DeleteMarkers?: Listed;
  IsTruncated?: boolean;
  NextContinuationToken?: string;
  NextKeyMarker?: string;
  NextVersionIdMarker?: string;
  Versions?: Listed;
};

/**
 * The objects under a prefix that no one holds: what can be made again, and
 * is deleted once it has no use. It lifts no hold, so a held version refuses
 * it.
 */
export function createUnheldObjects(options: {
  bucket: string;
  client: S3ClientLike;
  prefix: string;
  /** Whether the bucket keeps versions: a plain delete then frees nothing. */
  versioned: boolean;
}) {
  const { bucket: Bucket, client, prefix: Prefix, versioned } = options;
  return {
    async list(): Promise<UnheldObject[]> {
      const found: UnheldObject[] = [];
      let page: Page = {};
      do {
        page = (await client.send(
          versioned
            ? new ListObjectVersionsCommand({
                Bucket,
                Prefix,
                KeyMarker: page.NextKeyMarker,
                VersionIdMarker: page.NextVersionIdMarker,
              })
            : new ListObjectsV2Command({
                Bucket,
                Prefix,
                ContinuationToken: page.NextContinuationToken,
              }),
          METADATA,
        )) as Page;
        const { Contents = [], Versions = [], DeleteMarkers = [] } = page;
        for (const one of [...Contents, ...Versions, ...DeleteMarkers]) {
          if (one.Key === undefined) continue;
          found.push({
            key: one.Key,
            ...(one.VersionId === undefined
              ? {}
              : { versionId: one.VersionId }),
          });
        }
      } while (page.IsTruncated);
      return found;
    },

    async remove({ key, versionId }: UnheldObject): Promise<void> {
      await client.send(
        new DeleteObjectCommand({ Bucket, Key: key, VersionId: versionId }),
        METADATA,
      );
    },
  };
}
