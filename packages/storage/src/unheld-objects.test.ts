import { expect, test } from "bun:test";
import type { S3ClientLike } from "./s3.ts";
import { createUnheldObjects } from "./unheld-objects.ts";

/** A bucket that answers a listing a page at a time. */
function bucket(pages: object[], versioned: boolean) {
  const sent: [string, object][] = [];
  const objects = createUnheldObjects({
    bucket: "b",
    prefix: "environments/",
    versioned,
    client: {
      async send(command: { input: object }) {
        sent.push([command.constructor.name, command.input]);
        return pages.shift() ?? {};
      },
    } as unknown as S3ClientLike,
  });
  return { objects, sent };
}
const KEY = "environments/1/files.tar.zst";

test("a bucket that keeps versions loses each version and delete marker by its id", async () => {
  const { objects, sent } = bucket(
    [
      {
        Versions: [{ Key: KEY, VersionId: "v1" }],
        IsTruncated: true,
        NextKeyMarker: KEY,
        NextVersionIdMarker: "v1",
      },
      { DeleteMarkers: [{ Key: KEY, VersionId: "v2" }] },
    ],
    true,
  );
  const listed = await objects.list();
  expect(listed).toEqual([
    { key: KEY, versionId: "v1" },
    { key: KEY, versionId: "v2" },
  ]);
  await objects.remove({ key: KEY, versionId: "v1" });
  expect(sent).toMatchObject([
    ["ListObjectVersionsCommand", { Prefix: "environments/" }],
    ["ListObjectVersionsCommand", { KeyMarker: KEY, VersionIdMarker: "v1" }],
    ["DeleteObjectCommand", { Key: KEY, VersionId: "v1" }],
  ]);
});

test("a plain bucket is read to its last page and loses the object", async () => {
  const { objects, sent } = bucket(
    [
      {
        Contents: [{ Key: KEY }],
        IsTruncated: true,
        NextContinuationToken: "2",
      },
      { Contents: [{ Key: "environments/2/files.tar.zst" }] },
    ],
    false,
  );
  expect(await objects.list()).toHaveLength(2);
  await objects.remove({ key: KEY });
  expect(sent).toMatchObject([
    ["ListObjectsV2Command", { Prefix: "environments/" }],
    ["ListObjectsV2Command", { ContinuationToken: "2" }],
    ["DeleteObjectCommand", { Key: KEY, VersionId: undefined }],
  ]);
});
