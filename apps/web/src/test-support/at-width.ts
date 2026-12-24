/**
 * happy-dom lays nothing out, so a detail layout has no width until a test
 * says one: under 1120px the panel is a sheet, from there a column.
 */
export async function atWidth(width: number, run: () => Promise<void>) {
  const real = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(private readonly tell: ResizeObserverCallback) {}
    observe() {
      queueMicrotask(() =>
        this.tell(
          [{ contentRect: { width } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    await run();
  } finally {
    globalThis.ResizeObserver = real;
  }
}
