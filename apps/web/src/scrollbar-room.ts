/**
 * Keeps how wide the room styles.css holds for the page's scrollbar is, for
 * the page to keep under a window. Radix keeps only the room of a scrollbar
 * that shows, so a page too short for one moved over by the held room.
 */
export function keepScrollbarRoom(): void {
  const root = document.documentElement;
  const look = () => {
    // Under a window the room is not held.
    if (document.body.hasAttribute("data-scroll-locked")) return;
    const room = window.innerWidth - root.getBoundingClientRect().width;
    root.style.setProperty("--scrollbar-room", `${Math.max(0, room)}px`);
  };
  look();
  window.addEventListener("resize", look);
}
