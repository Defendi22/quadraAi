import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// O jsdom não tem layout. Os componentes só precisam que estas APIs existam.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
document.elementFromPoint ??= () => null;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
