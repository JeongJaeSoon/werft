import {
  DecryptCommand,
  EncryptCommand,
  KMSClient,
  type KMSClientConfig,
  KMSServiceException,
} from "@aws-sdk/client-kms";
import type { KeyServiceReason } from "@werft-ai/contracts";
import {
  KeyServiceError,
  type KeyWrapper,
  SecretDecryptError,
} from "@werft-ai/platform";

const CONNECT_MS = 2_000;
const ANSWER_MS = 4_000;
const ATTEMPTS = 2;
/** One call with its tries and the server's sign-in, which has no bound of its own. */
const CALL_MS = 10_000;

const REFUSALS: Record<string, KeyServiceReason> = {
  AccessDeniedException: "no_permission",
  UnrecognizedClientException: "no_permission",
  InvalidClientTokenId: "no_permission",
  InvalidSignatureException: "no_permission",
  DisabledException: "key_disabled",
  KMSInvalidStateException: "key_disabled",
  NotFoundException: "key_missing",
};

/** Says nothing of the key or of what this server may do: asked again. */
const NO_ANSWER = new Set([
  "KeyUnavailableException",
  "DependencyTimeoutException",
  "KMSInternalException",
  "LimitExceededException",
  "RequestLimitExceeded",
  "ThrottlingException",
  "Throttling",
  "TooManyRequestsException",
  "ServiceUnavailable",
  "ServiceUnavailableException",
  "ExpiredTokenException",
  "RequestExpired",
]);

function reasonOf(error: unknown): KeyServiceReason {
  if (!(error instanceof KMSServiceException)) {
    // The sign-in's own failures: its role refused, or nothing found.
    const name = error instanceof Error ? error.name : "";
    if (/^AccessDenied(Exception)?$/.test(name)) return "no_permission";
    return /Credentials|Token/.test(name) ? "no_credentials" : "no_answer";
  }
  const named = REFUSALS[error.name];
  if (named !== undefined) return named;
  const status = error.$metadata.httpStatusCode ?? 500;
  return NO_ANSWER.has(error.name) || status >= 500 || status < 400
    ? "no_answer"
    : "refused";
}

/**
 * Data keys wrapped by one AWS KMS key, with `kms:Encrypt` and `kms:Decrypt`
 * on it alone. Signed in as the object store's client is: the SDK's default
 * credential chain.
 */
export function awsKeyWrapper(
  /** The key's ARN, which names its region. */
  ref: string,
  /** For tests: a server of their own, and bounds they can wait out. */
  options: {
    client?: Pick<
      KMSClientConfig,
      "credentials" | "endpoint" | "requestHandler"
    >;
    answerMs?: number;
    callMs?: number;
  } = {},
): KeyWrapper {
  const client = new KMSClient({
    region: ref.split(":")[3] as string,
    maxAttempts: ATTEMPTS,
    // AWS_ENDPOINT_URL is the object store's, which may not be AWS.
    ignoreConfiguredEndpointUrls: true,
    requestHandler: {
      connectionTimeout: CONNECT_MS,
      requestTimeout: options.answerMs ?? ANSWER_MS,
      throwOnRequestTimeout: true,
    },
    ...options.client,
  });
  const callMs = options.callMs ?? CALL_MS;

  async function call<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new KeyServiceError("no_answer"));
        over.abort();
      }, callMs);
    });
    try {
      return await Promise.race([ask(over.signal), late]);
    } catch (error) {
      if (error instanceof KeyServiceError) throw error;
      if (
        error instanceof KMSServiceException &&
        (error.name === "InvalidCiphertextException" ||
          error.name === "IncorrectKeyException")
      ) {
        throw new SecretDecryptError();
      }
      // The service's own text names the key and the server's role: its class
      // is all that is kept.
      throw new KeyServiceError(reasonOf(error));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ref,
    wrap: (dataKey, context) =>
      call(async (abortSignal) => {
        const { CiphertextBlob } = await client.send(
          new EncryptCommand({
            KeyId: ref,
            Plaintext: dataKey,
            EncryptionContext: { ...context },
          }),
          { abortSignal },
        );
        if (CiphertextBlob === undefined) throw new KeyServiceError("refused");
        return Buffer.from(CiphertextBlob).toString("base64");
      }),
    unwrap: (wrapped, context) =>
      call(async (abortSignal) => {
        const { Plaintext } = await client.send(
          new DecryptCommand({
            KeyId: ref,
            CiphertextBlob: Buffer.from(wrapped, "base64"),
            EncryptionContext: { ...context },
          }),
          { abortSignal },
        );
        if (Plaintext === undefined) throw new KeyServiceError("refused");
        return Buffer.from(Plaintext);
      }),
  };
}
