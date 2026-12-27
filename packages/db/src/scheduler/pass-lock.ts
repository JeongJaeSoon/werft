import type { PassLock } from "@werft-ai/platform";

/** A connection the pass lock can live on for as long as the pass runs. */
export type PassLockClient = {
  query(text: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  /** An error hands the client back to be destroyed, not reused. */
  release(error?: Error): void;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
};

const PASS_LOCK_KEY = "scheduler:pass";
const KEY_MOVE_LOCK_KEY = "secrets:key-move";

/** The scheduling pass lock, or null while another holder has it. */
export const acquireSchedulerPassLock = (
  connect: () => Promise<PassLockClient>,
): Promise<PassLock | null> => acquireSessionLock(connect, PASS_LOCK_KEY);

/** The lock of the one move of stored values to another key; null while another runs. */
export const acquireKeyMoveLock = (
  connect: () => Promise<PassLockClient>,
): Promise<PassLock | null> => acquireSessionLock(connect, KEY_MOVE_LOCK_KEY);

/**
 * `connect` hands out a dedicated client for the session-level advisory lock;
 * the pool's regular clients would return the lock to the pool with them.
 */
async function acquireSessionLock(
  connect: () => Promise<PassLockClient>,
  key: string,
): Promise<PassLock | null> {
  const client = await connect();
  // A session-level lock lives exactly as long as its connection: once
  // the socket is gone the server has let go of it, whether or not the
  // server has noticed yet. Watched from before the lock is taken, so a
  // drop right after it is not missed.
  const lost = new AbortController();
  const onError = (error: Error) => {
    lost.abort(
      new Error("Scheduler pass lock connection failed", { cause: error }),
    );
  };
  const onEnd = () => {
    lost.abort(new Error("Scheduler pass lock connection ended"));
  };
  client.on("error", onError);
  client.on("end", onEnd);
  const giveBack = (error?: Error) => {
    client.off("error", onError);
    client.off("end", onEnd);
    client.release(error);
  };
  try {
    const result = await client.query(
      `SELECT pg_try_advisory_lock(hashtext('${key}')) AS locked`,
    );
    if (result.rows[0]?.locked !== true) {
      giveBack();
      return null;
    }
  } catch (error) {
    giveBack(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
  return {
    signal: lost.signal,
    async release() {
      let failure: Error | undefined;
      try {
        if (!lost.signal.aborted) {
          await client.query(`SELECT pg_advisory_unlock(hashtext('${key}'))`);
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
        throw error;
      } finally {
        // Detached only once nothing more is sent: a socket that fails
        // during the unlock still has a listener to land on. A client
        // that lost its connection, or may still hold the lock after a
        // failed unlock, is destroyed rather than handed to the next
        // caller — closing it is what makes the server let go.
        giveBack(
          failure ??
            (lost.signal.aborted
              ? new Error("Scheduler pass lock connection lost")
              : undefined),
        );
      }
    },
  };
}
