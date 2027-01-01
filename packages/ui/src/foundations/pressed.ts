/**
 * Which control was pressed, so what its press came to can be said beside it.
 * The control first, then what stays when that is gone: the "…" button of the
 * menu the pressed item was in, or the row whose window it was in.
 */
export type Press = readonly HTMLElement[];

const CONTROL =
  'button, a[href], summary, input, select, textarea, [role="switch"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';
const OPENED = '[role="menu"], [role="listbox"], [data-slot="popover-content"]';

let last: Press | null = null;
let refused: Press | null = null;
let refusals = 0;
let presses = 0;
let typed = false;
const openers = new WeakMap<Element, HTMLElement>();
/** Says what opened a window that leaves as a button in it is pressed. */
export function openedBy(dialog: Element, opener: HTMLElement): void {
  openers.set(dialog, opener);
}
/** What opened the window this was in, where that window leaves with it. */
export function openerOf(element: Element): HTMLElement | undefined {
  const dialog = element.closest("[role=dialog]");
  return dialog ? openers.get(dialog) : undefined;
}

/** Controls the person took the keyboard away from. */
const left = new WeakSet<EventTarget>();
const followers = new Set<() => void>();

function pressOf(target: EventTarget | null): Press | null {
  if (!(target instanceof Element)) return null;
  let at = target.closest<HTMLElement>(CONTROL);
  if (!at) return null;
  const press = [at];
  for (;;) {
    const id: string | undefined = at.closest(OPENED)?.id;
    const opener: HTMLElement | null | undefined = id
      ? document.querySelector<HTMLElement>(
          `[aria-controls="${CSS.escape(id)}"]`,
        )
      : openerOf(at);
    if (!opener || press.includes(opener)) return press;
    press.push(opener);
    at = opener;
  }
}

/** What sent a form: Enter in a field may name no button. */
const submitterOf = (event: Event): EventTarget | null =>
  !(event.target instanceof HTMLFormElement)
    ? event.target
    : ((event as SubmitEvent).submitter ??
      event.target.querySelector(
        'button[type="submit"], button:not([type]), input[type="submit"]',
      ));

function remember(event: Event): void {
  // What the note itself holds answers nothing.
  if (
    event.target instanceof Element &&
    event.target.closest("[data-refusal-note]")
  )
    return;
  if (
    event instanceof KeyboardEvent &&
    (event.key !== "Enter" || event.isComposing)
  )
    return;
  const press = pressOf(submitterOf(event));
  if (!press) return;
  last = press;
  typed = false;
  refused = null;
  presses += 1;
}

let heard: Document | null = null;

/**
 * Called by whatever can be pressed. Once for a page: tests give one process
 * a page after another.
 */
export function hearPresses(): void {
  if (typeof document === "undefined" || heard === document) return;
  heard = document;
  forgetPresses();
  // Before anyone can stop it. A select's item goes on pointerup, before any
  // click, and Enter in a field without a form is never one; nor is a file
  // dropped or pasted.
  for (const type of [
    "pointerup",
    "click",
    "keydown",
    "change",
    "submit",
    "drop",
    "paste",
  ])
    document.addEventListener(type, remember, true);
  document.addEventListener(
    "input",
    () => {
      typed = true;
    },
    true,
  );
  document.addEventListener("focusin", ({ target }) => {
    if (target) left.delete(target);
  });
  document.addEventListener("focusout", ({ target }) => {
    if (target instanceof Element && !target.matches(":disabled"))
      left.add(target);
  });
}
hearPresses();

/**
 * Whether the keyboard was taken from this control, disabled while it had it,
 * rather than moved away by the person.
 */
export function lostKeyboard(control: HTMLElement): boolean {
  const now = document.activeElement;
  return (!now || now === document.body) && !left.has(control);
}

/** As on a page just opened; tests open one after another in one document. */
export function forgetPresses(): void {
  last = null;
  refused = null;
  typed = false;
}

/** Whether a press of this form's button is the last thing the person did. */
export function justSent(form: HTMLFormElement): boolean {
  const button = refusedPress()?.[0];
  return (
    !typed &&
    button instanceof HTMLButtonElement &&
    // A switch, a select or one of several choices is itself a field.
    !button.hasAttribute("role") &&
    button.form === form
  );
}

/** The press a write starts from; kept by whoever sends the write. */
export function lastPress(): Press | null {
  return last;
}

/** Goes up with each press. */
export function pressCount(): number {
  return presses;
}

/**
 * Says whose write was refused, before the screen draws it: by then the
 * person may have pressed something else.
 */
export function markRefused(press: Press | null): void {
  refused = press;
  refusals += 1;
  for (const follow of followers) follow();
}

/** Goes up with each `markRefused`. */
export function refusalCount(): number {
  return refusals;
}

export function followRefusals(follow: () => void): () => void {
  followers.add(follow);
  return () => void followers.delete(follow);
}

/** What a refusal being drawn now answers. */
export function refusedPress(): Press | null {
  return refused ?? last;
}

/** The part of a press still on the page, not in a window on its way out. */
export function standing(press: Press): HTMLElement | null {
  return (
    press.find(
      (element) =>
        element.isConnected &&
        !element.closest(
          '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"], [role="menu"][data-state="closed"], [role="listbox"][data-state="closed"], [data-slot="popover-content"][data-state="closed"]',
        ),
    ) ?? null
  );
}
