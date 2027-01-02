import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import type {
  AwsCredentialIdentity,
  AwsCredentialIdentityProvider,
} from "@smithy/types";
import {
  FreshAddressHttpHandler,
  S3_MAX_ATTEMPTS,
  S3_REQUEST_BOUNDS,
  type S3RequestBounds,
  type S3TimeoutWarn,
  warnOnS3Timeouts,
} from "./s3.ts";

export {
  bucketHoldsObjectVersion,
  createCheckpointObjectCollector,
  createCheckpointObjectStore,
  describeBucketEncryption,
  describeBucketProtection,
} from "./checkpoint-objects.ts";
export {
  createGitWorkspaceBundleVerifier,
  DEFAULT_GIT_VERIFY_TIMEOUT_MS,
  DEFAULT_MAX_GIT_MEMORY_BYTES,
  GIT_BUNDLE_VERIFIER_RULES,
  gitRefNameAcceptable,
  gitVerifyTimeoutMs,
  type LinkFile,
} from "./git-workspace-bundle-verifier.ts";
export {
  createObjectRouteClient,
  createObjectRouteSigner,
  type ObjectRouteSigner,
  objectRouteHost,
  UPSTREAM_UNREACHED_HEADER,
} from "./object-route.ts";
export {
  BodyLimitError,
  BodyStallError,
  BodyTruncatedError,
  isObjectStoreRefusal,
  isObjectStoreUnreachable,
  S3_METADATA_REQUEST_TIMEOUT_MS,
  S3_REQUEST_BOUNDS,
  type S3ClientLike,
  type S3RequestBounds,
  type S3TimeoutWarn,
} from "./s3.ts";
export { scopedCheckpointObjectStore } from "./scoped-objects.ts";
export { createUnheldObjects } from "./unheld-objects.ts";

export interface StorageS3Settings {
  readonly credentials?: StorageS3StaticKeys;
  readonly endpoint?: string;
  readonly region: string;
}

export interface StorageS3StaticKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/**
 * The address an environment gives for the object store, and the variable that
 * gave it: `AWS_ENDPOINT_URL`, or `AWS_ENDPOINT_URL_S3` while that is empty.
 * Undefined means AWS S3 itself. Everyone who needs the store's address (its
 * client, the signer of the worker's route, the hosts a private upstream is
 * held off) asks here: the SDK reads the second by itself, and one that did
 * not would name another host than the client reaches.
 */
export function objectStoreEndpoint(
  environment: Readonly<Record<string, string | undefined>>,
):
  | { variable: "AWS_ENDPOINT_URL" | "AWS_ENDPOINT_URL_S3"; url: string }
  | undefined {
  const general = environment.AWS_ENDPOINT_URL?.trim();
  if (general) return { variable: "AWS_ENDPOINT_URL", url: general };
  const forS3 = environment.AWS_ENDPOINT_URL_S3?.trim();
  return forS3 ? { variable: "AWS_ENDPOINT_URL_S3", url: forS3 } : undefined;
}

/**
 * The static keys when given, else the SDK's default credential chain:
 * environment, shared config, web identity (IRSA on EKS), container and
 * instance metadata. Never anonymous: a chain that finds nothing fails the
 * request instead of sending it unsigned. The chain caches what it resolved
 * and fetches again near expiry, so one provider can sign for the life of
 * the process.
 */
export function storageS3Credentials(
  settings: StorageS3Settings,
): AwsCredentialIdentity | AwsCredentialIdentityProvider {
  return settings.credentials ?? defaultProvider();
}

/**
 * The one place this package builds an S3 client, so the bounds it runs under
 * are the ones in {@link S3_REQUEST_BOUNDS}. `bounds` exists for tests that
 * cannot wait out the shipped values. `warn` gets one line for each call
 * that ran out its bound ({@link warnOnS3Timeouts}).
 */
export function createStorageS3Client(
  config: { readonly s3: StorageS3Settings },
  bounds: S3RequestBounds = S3_REQUEST_BOUNDS,
  warn?: S3TimeoutWarn,
): S3Client {
  const s3Config: S3ClientConfig = {
    credentials: storageS3Credentials(config.s3),
    maxAttempts: S3_MAX_ATTEMPTS,
    region: config.s3.region,
    requestHandler: new FreshAddressHttpHandler(bounds),
    ...(config.s3.endpoint === undefined
      ? {}
      : { endpoint: config.s3.endpoint, forcePathStyle: true }),
  };
  const client = new S3Client(s3Config);
  return warn === undefined ? client : warnOnS3Timeouts(client, warn);
}
