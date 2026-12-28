// React's lazy() and Suspense without its brake: it keeps a placeholder on screen for at least 300 ms, even when the page
// is there after 20. Only its own retries wait like that, so whatever shows a placeholder is drawn again after a load.
import { Suspense as ReactSuspense, lazy as reactLazy, useLayoutEffect, useReducer } from 'react';

const waiting = new Set();
const redrawWaiting = () => setTimeout(() => waiting.forEach((redraw) => redraw()));

export const lazy = (load) => reactLazy(() => {
  const loaded = load();
  loaded.then(redrawWaiting, redrawWaiting);
  return loaded;
});

function Placeholder({ redraw, children }) {
  useLayoutEffect(() => {
    waiting.add(redraw);
    return () => waiting.delete(redraw);
  }, [redraw]);
  return children;
}

export function Suspense({ fallback, children }) {
  const [, redraw] = useReducer((n) => n + 1, 0);
  return <ReactSuspense fallback={<Placeholder redraw={redraw}>{fallback}</Placeholder>}>{children}</ReactSuspense>;
}
