import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/preact';

// findBy*/waitFor default to 1 s. Pages that wait on several fake queries can
// take longer than that on a busy machine (or a CI runner): allow 5 s.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

// jsdom lacks the layout and canvas APIs uPlot touches at import and render.
// These stubs let charts mount without drawing anything.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (typeof window.ResizeObserver !== 'function') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const noop = () => {};
const ctx2d = new Proxy(
  { measureText: () => ({ width: 0 }), getLineDash: () => [], createLinearGradient: () => ({ addColorStop: noop }) },
  { get: (target, key) => (key in target ? target[key as keyof typeof target] : noop), set: () => true },
);
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
// uPlot builds series paths once a chart has two points (3 s of throughput
// polling: a slower test gets there, and the draw lands after it ends).
if (typeof globalThis.Path2D !== 'function') {
  globalThis.Path2D = class {
    constructor() {
      return new Proxy(this, { get: (target, key) => (key in target ? target[key as keyof typeof target] : noop) });
    }
  } as unknown as typeof Path2D;
}

// No test reaches the internet: the update check (src/api/update.ts) gets the
// recorded latest release. Tests that need another answer stub fetch themselves.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://api.github.com/')) {
    const release = (await import('./fixtures/github/releases.latest.json')).default;
    return new Response(JSON.stringify(release), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(input, init);
}) as typeof fetch;
// jsdom has no CSS.escape (Topology finds its nodes with it).
if (typeof globalThis.CSS?.escape !== 'function') {
  const escape = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  globalThis.CSS = Object.assign(globalThis.CSS ?? {}, { escape }) as typeof CSS;
}
