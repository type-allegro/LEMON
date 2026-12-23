// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdPress } from "./gate";

afterEach(() => {
  document.body.innerHTML = "";
});

function setup() {
  document.body.innerHTML = '<div id="card"><div class="react-flow__handle" id="port"></div></div>';
  const port = document.getElementById("port")!;
  // jsdom has no layout: the dot is the box 100,100 to 108,108.
  port.getBoundingClientRect = () => new DOMRect(100, 100, 8, 8);
  const starts: MouseEvent[] = [];
  port.addEventListener("mousedown", (e) => starts.push(e));
  const stop = vi.fn();
  const press = (x: number, y: number, extra: Partial<Parameters<typeof holdPress>[0]> = {}) => {
    const nativeEvent = new MouseEvent("mousedown", { clientX: x, clientY: y, button: 0 });
    holdPress({
      target: port,
      button: 0,
      clientX: x,
      clientY: y,
      nativeEvent,
      stopPropagation: stop,
      ...extra,
    });
  };
  const move = (x: number, y: number) =>
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
  return { port, starts, stop, press, move };
}

describe("holdPress", () => {
  it("lets a press on the dot itself through", () => {
    const { stop, press, move, starts } = setup();
    press(104, 104);
    move(150, 150);
    expect(stop).not.toHaveBeenCalled();
    expect(starts).toHaveLength(0);
  });

  it("holds a press on the disc outside the dot and hands it over when the pointer moves", () => {
    const { stop, press, move, starts } = setup();
    press(112, 104);
    expect(stop).toHaveBeenCalledTimes(1);
    move(113, 104);
    expect(starts).toHaveLength(0);
    move(130, 120);
    expect(starts).toHaveLength(1);
    // At the place where the press began, not where the pointer is now.
    expect([starts[0]!.clientX, starts[0]!.clientY]).toEqual([112, 104]);
    expect(starts[0]!.button).toBe(0);
    expect(starts[0]!.buttons).toBe(1);
    // Handed over once.
    move(140, 140);
    expect(starts).toHaveLength(1);
  });

  it("starts nothing when the button comes up first", () => {
    const { press, move, starts } = setup();
    press(112, 104);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    move(160, 160);
    expect(starts).toHaveLength(0);
  });

  it("does not hold the press it handed over, nor another button, nor a press off any port", () => {
    const { stop, press, move, starts, port } = setup();
    press(112, 104);
    move(130, 130);
    // The replayed press reaches React Flow's handler: here, the listener on the port.
    expect(starts).toHaveLength(1);
    const again = starts[0]!;
    holdPress({
      target: port,
      button: 0,
      clientX: 112,
      clientY: 104,
      nativeEvent: again,
      stopPropagation: stop,
    });
    expect(stop).toHaveBeenCalledTimes(1);
    press(112, 104, { button: 2 });
    press(5, 5, { target: document.getElementById("card") });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
