/** What a window keeps between itself and the screen's edges. */
const EDGE_PX = 16;

/**
 * A window in the middle of the screen grows both ways, so a line that says
 * why a press was refused would move the button pressed. From a press on, the
 * edge it was nearer to stands still: the bottom for a button at the window's
 * foot, the top for anything above.
 */
export function holdWindow(node: HTMLElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let held: { readonly edge: "top" | "bottom"; readonly at: number } | null =
    null;
  let shift = 0;
  const release = () => {
    held = null;
    shift = 0;
    node.style.marginTop = "";
  };
  const hold = (event: Event) => {
    const foot =
      event.target instanceof Element &&
      event.target.closest('[data-slot="dialog-footer"]') !== null;
    const edge = foot ? "bottom" : "top";
    held = { edge, at: node.getBoundingClientRect()[edge] };
  };
  const keep = () => {
    if (!held) return;
    const box = node.getBoundingClientRect();
    let by = held.at - box[held.edge];
    by = Math.min(by, window.innerHeight - EDGE_PX - box.bottom);
    by = Math.max(by, EDGE_PX - box.top);
    if (Math.abs(by) < 0.5) return;
    shift += by;
    node.style.marginTop = `${shift}px`;
  };
  const watch = new ResizeObserver(keep);
  watch.observe(node);
  node.addEventListener("click", hold, true);
  window.addEventListener("resize", release);
  return () => {
    watch.disconnect();
    node.removeEventListener("click", hold, true);
    window.removeEventListener("resize", release);
    release();
  };
}
