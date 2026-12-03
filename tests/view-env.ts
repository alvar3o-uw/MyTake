// Setup for the jsdom view tests: unmount between tests and fill in the browser APIs jsdom lacks.
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Testing Library only advances fake timers it recognises as Jest's; this lets its async helpers (user-event,
// waitFor) drain under Vitest's fake timers instead of hanging.
Object.assign(globalThis, { jest: { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) } });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/library");
});

if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

Element.prototype.scrollIntoView ??= function scrollIntoView() {};
