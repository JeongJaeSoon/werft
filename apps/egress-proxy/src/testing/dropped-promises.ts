// Read by unawaited.test.ts and never run: each line marked "dropped" starts a
// promise whose failure nothing takes, and no other line does.
declare function work(): Promise<void>;
declare const emitter: { on(name: string, heard: () => void): void };
let kept: Promise<void> | null = null;

export async function ways(): Promise<void> {
  work(); // dropped
  void work(); // dropped
  work().then(() => {}); // dropped
  work().finally(() => {}); // dropped
  setTimeout(async () => work(), 1); // dropped
  setInterval(() => work(), 1); // dropped
  emitter.on("x", work); // dropped

  await work();
  kept ??= work();
  work().catch(() => {});
  work()
    .catch(() => {})
    .finally(() => {});
  work().then(
    () => {},
    () => {},
  );
  setTimeout(() => {
    work().catch(() => {});
  }, 1);
  await kept;
}
