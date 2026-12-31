import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// A primeira tela de cada arquivo é compilada na hora. Com a máquina ocupada, passa de 1 s.
configure({ asyncUtilTimeout: 5_000 });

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
