/**
 * Thrown inside a transaction callback to roll it back on purpose; the code
 * that started the transaction catches it and answers with `value`. It is no
 * error, so nothing past that catch should ever see it.
 */
export class TxAbort<T> extends Error {
  constructor(
    readonly signal: TxSignal<T>,
    readonly value: T,
  ) {
    super(`rolled back: ${signal.name}`);
    this.name = "TxAbort";
  }
}

/**
 * One reason to roll back. Its `caught` takes only what its own `abort`
 * threw, so a catch for one reason lets another reason's abort go on up, as a
 * class per reason did.
 */
export class TxSignal<T = void> {
  constructor(readonly name: string) {}

  abort(value: T): TxAbort<T> {
    return new TxAbort(this, value);
  }

  caught(error: unknown): error is TxAbort<T> {
    return error instanceof TxAbort && error.signal === this;
  }
}
