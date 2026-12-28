/**
 * Scrolls `box` sideways until `item` stands in it, `pad` from its edges. Only
 * the box moves: scrollIntoView would also move the page to it.
 */
export function scrollSideways(
  box: HTMLElement,
  item: HTMLElement,
  pad: number,
): void {
  const view = box.getBoundingClientRect();
  const { left, right } = item.getBoundingClientRect();
  if (left < view.left + pad) {
    box.scrollLeft -= view.left + pad - left;
  } else if (right > view.right - pad) {
    box.scrollLeft += right - (view.right - pad);
  }
}
