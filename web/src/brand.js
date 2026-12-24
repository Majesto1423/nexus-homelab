import { useSyncExternalStore } from 'react';

// Name and logo from Settings → Name & Firma. Kept on the device, so that the usual name doesn't flash up first.
const KEY = 'hl-brand';
const NONE = { name: null, logo: null, company: false, weather: true };
const listeners = new Set();
let brand = NONE;
try { brand = { ...NONE, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch {}

const icon = document.querySelector('link[rel="icon"]');
const usual = icon?.href;
function show() {
  document.title = brand.name || 'Nexus';
  if (icon) icon.href = brand.logo || usual;
}
show();

export function setBrand(next) {
  if (!next || JSON.stringify(next) === JSON.stringify(brand)) return;
  brand = { ...NONE, ...next };
  try { localStorage.setItem(KEY, JSON.stringify(brand)); } catch {}
  show();
  listeners.forEach((fn) => fn());
}
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const useBrand = () => useSyncExternalStore(subscribe, () => brand);
export const brandName = () => brand.name || 'Nexus';
