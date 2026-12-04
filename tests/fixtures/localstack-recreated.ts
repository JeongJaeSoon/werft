// What recreating a test-ops LocalStack container does to its bucket, for
// tests/test-ops.test.ts: every object version goes, the bucket and its
// settings stay as the container's setup makes them again.
import {
  deleteLocalstackVersions,
  localstackClient,
} from "@werft-ai/testkit/localstack";

const bucket = process.argv[2];
if (!bucket) {
  console.error("usage: localstack-recreated.ts <bucket>");
  process.exit(2);
}
const s3 = localstackClient();
try {
  await deleteLocalstackVersions(s3, bucket, "", true);
} finally {
  s3.destroy();
}
