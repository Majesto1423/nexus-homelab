import { useState } from 'react';
import { useBrand } from '../brand.js';

export default function NexusLogo({ size = 18, color = 'currentColor' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 18V6l12 12V6" />
      <circle cx="6" cy="18" r="2.4" fill={color} stroke="none" />
      <circle cx="6" cy="6" r="2.4" fill={color} stroke="none" />
      <circle cx="18" cy="18" r="2.4" fill={color} stroke="none" />
      <circle cx="18" cy="6" r="2.4" fill={color} stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill={color} stroke="none" />
    </svg>
  );
}

/** the own logo from the settings, or the one of Nexus in its coloured box */
export function BrandLogo({ size = 30 }) {
  const { logo, name } = useBrand();
  // a wide one usually spells the name itself
  const [wide, setWide] = useState(false);
  if (logo) return <img className={`brand-own ${wide ? 'wide' : ''}`} src={logo} alt={wide ? name || '' : ''} style={{ '--h': `${size}px` }} onLoad={(e) => setWide(e.target.naturalWidth > e.target.naturalHeight * 2)} />;
  return <div className="brand-logo" style={{ width: size, height: size, borderRadius: `calc(${Math.round(size * 0.27)}px * var(--round))` }}><NexusLogo size={Math.round(size * 0.62)} /></div>;
}
