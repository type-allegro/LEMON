/**
 * A press on a port that has not moved yet is a click on its card.
 *
 * The hit disc of a port (hits.ts) reaches far past the dot, and at a small zoom it covers most of
 * a card. React Flow starts a connection on the press itself, and every press, even one that ends
 * as a click, makes it update its store, which runs the selector of every port on the page. So a
 * press on the disc outside the dot is held back here, before React Flow sees it. If the pointer
 * moves, the press is handed over at the place where it began, and the connection starts as if
 * the press had just happened (React Flow starts after one pixel of movement anyway). If the button
 * comes up first, nothing is started and the click that follows selects the card.
 */

/** How far the pointer must move before a held press goes on to become a connection. */
const slop = 2;

interface Press {
  target: EventTarget | null;
  button: number;
  clientX: number;
  clientY: number;
  nativeEvent: Event;
  stopPropagation(): void;
}

/** Presses that were handed over: they must not be held back again. */
const handedOver = new WeakSet<Event>();

export function holdPress(event: Press) {
  const target = event.target;
  if (!(target instanceof Element) || event.button !== 0 || handedOver.has(event.nativeEvent))
    return;
  const found = target.closest<HTMLElement>(".react-flow__handle");
  if (!found) return;
  const port: HTMLElement = found;
  const box = port.getBoundingClientRect();
  // On the dot itself the press goes straight through, as it always did.
  const inside =
    event.clientX >= box.left &&
    event.clientX <= box.right &&
    event.clientY >= box.top &&
    event.clientY <= box.bottom;
  if (inside) return;
  event.stopPropagation();
  const { clientX, clientY } = event;
  const doc = port.ownerDocument;
  const finish = () => {
    doc.removeEventListener("mousemove", moved, true);
    doc.removeEventListener("mouseup", finish, true);
    doc.defaultView?.removeEventListener("blur", finish);
  };
  function moved(move: MouseEvent) {
    if (Math.hypot(move.clientX - clientX, move.clientY - clientY) < slop) return;
    finish();
    const again = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      buttons: 1,
      clientX,
      clientY,
      screenX: move.screenX - (move.clientX - clientX),
      screenY: move.screenY - (move.clientY - clientY),
      shiftKey: move.shiftKey,
      altKey: move.altKey,
      ctrlKey: move.ctrlKey,
      metaKey: move.metaKey,
    });
    handedOver.add(again);
    port.dispatchEvent(again);
  }
  doc.addEventListener("mousemove", moved, true);
  doc.addEventListener("mouseup", finish, true);
  doc.defaultView?.addEventListener("blur", finish);
}
