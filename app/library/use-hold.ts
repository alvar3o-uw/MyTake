"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

export const HOLD_MS = 1000;
const CLICK_MS = 500; // a pointer's click comes this soon after it's let go
const HOLD_SLOP = 10; // px a finger or pen may drift before it counts as a scroll or a swipe

/** Press and hold: `onHeld` runs once the main button, a finger or a pen has stayed on the control for HOLD_MS.
 *  Letting go, pressing another mouse button, leaving or drifting off it, a lost pointer (a scroll), any key, browser
 *  Back and losing the window all call it off. `holding` is for the fill. The keyboard and a screen
 *  reader, which can't hold, run `onKey`; the click that ends a pointer's press, quick or held, runs nothing. */
export function useHold({ onHeld, onKey }: { onHeld: () => void; onKey: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const pressed = useRef(false); // a pointer, not a screen reader, went down here
  const letGo = useRef(-Infinity); // when it was let go on the control
  const held = useRef(onHeld);
  useEffect(() => { held.current = onHeld; });

  const stop = useCallback(() => {
    clearTimeout(timer.current);
    setHolding(false);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!holding) return;
    // Window blur doesn't capture: a field losing focus to this very press would call the hold off.
    window.addEventListener("blur", stop);
    window.addEventListener("popstate", stop);
    window.addEventListener("keydown", stop, true);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.removeEventListener("blur", stop);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("keydown", stop, true);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [holding, stop]);

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    clearTimeout(timer.current);
    letGo.current = -Infinity;
    pressed.current = !isScreenReader(event);
    if (!pressed.current || !event.isPrimary || event.button !== 0 || event.ctrlKey) return setHolding(false);
    // A finger is captured by what it lands on, which would hide it leaving.
    const target = event.currentTarget;
    if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
    start.current = { x: event.clientX, y: event.clientY };
    setHolding(true);
    timer.current = setTimeout(() => {
      setHolding(false);
      held.current();
    }, HOLD_MS);
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    // With a second mouse button down, letting go of the first is only a move with other buttons, not a pointerup.
    if (event.buttons !== 1) return stop();
    if (event.pointerType !== "mouse" && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > HOLD_SLOP) stop();
  }

  function onPointerUp() {
    stop();
    if (pressed.current) letGo.current = Date.now();
  }

  function onClick(event: MouseEvent) {
    if (event.detail === 0 || Date.now() - letGo.current > CLICK_MS) onKey(); // a key's click counts 0
  }

  return {
    holding,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerLeave: stop,
      onPointerCancel: stop,
      onClick,
    },
  };
}

/** A screen reader's press can arrive as a pointer: with no size (VoiceOver), or as a mouse that presses with no
 *  pressure (TalkBack). The same signs React Aria's `isVirtualPointerEvent` reads. */
function isScreenReader({ width, height, pressure, pointerType }: PointerEvent) {
  return (width === 0 && height === 0) || (width === 1 && height === 1 && pressure === 0 && pointerType === "mouse");
}
