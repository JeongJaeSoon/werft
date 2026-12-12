import { describe, expect, test } from "bun:test";
import { TxAbort, TxSignal } from "./tx-abort.ts";

const thrown = (run: () => void): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
};

describe("TxSignal", () => {
  test("caught takes its own abort and reads the value it carries", () => {
    const notDue = new TxSignal<"waiting" | null>("not_due");
    const error = thrown(() => {
      throw notDue.abort("waiting");
    });
    expect(notDue.caught(error)).toBe(true);
    if (!notDue.caught(error)) throw error;
    expect(error.value).toBe("waiting");
    expect(error).toBeInstanceOf(TxAbort);
    expect(error.message).toBe("rolled back: not_due");
  });

  test("caught lets another signal's abort go on up, even one of the same name", () => {
    const stillOwnerless = new TxSignal("still_ownerless");
    const sampleGone = new TxSignal("sample_gone");
    const twin = new TxSignal("sample_gone");
    const gone = thrown(() => {
      throw sampleGone.abort();
    });
    expect(stillOwnerless.caught(gone)).toBe(false);
    expect(twin.caught(gone)).toBe(false);
    expect(sampleGone.caught(gone)).toBe(true);
  });

  test("caught leaves a plain error alone", () => {
    const signal = new TxSignal("records_moved");
    expect(signal.caught(new Error("rolled back: records_moved"))).toBe(false);
    expect(signal.caught(undefined)).toBe(false);
  });
});
