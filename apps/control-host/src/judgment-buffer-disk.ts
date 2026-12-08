import { JUDGMENT_BUFFER_DISK_BYTES_DEFAULT } from "@werft-ai/platform";

/**
 * The bytes of overheard Slack text the judgment buffer may hold on the
 * database's disk (`JUDGMENT_BUFFER_DISK_MB`, MiB): past half of it every
 * channel is caught up, past all of it the oldest posts are removed unread.
 * Set by the size of the database's disk; unset, 1 GiB.
 */
export function judgmentBufferDiskBytesFromEnv(
  environment: Readonly<Record<string, string | undefined>>,
): number {
  const raw = environment.JUDGMENT_BUFFER_DISK_MB?.trim();
  if (raw === undefined || raw === "") {
    return JUDGMENT_BUFFER_DISK_BYTES_DEFAULT;
  }
  const mb = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  const bytes = mb * 1024 * 1024;
  if (!Number.isSafeInteger(bytes) || mb < 1) {
    throw new Error(
      `JUDGMENT_BUFFER_DISK_MB must be a whole number of MiB, at least 1, not ${raw}`,
    );
  }
  return bytes;
}
