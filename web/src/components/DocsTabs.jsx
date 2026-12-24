import { NavLink } from 'react-router-dom';
import { BookOpen, Mail } from 'lucide-react';
import { useModulesOff } from '../modules.js';

export default function DocsTabs() {
  const off = useModulesOff();
  if (off.has('docs') || off.has('letters')) return null;
  return (
    <nav className="seg docs-tabs" aria-label="Bereich">
      <NavLink to="/docs" end className={({ isActive }) => (isActive || /^\/docs\/(?!briefe)/.test(window.location.pathname) ? 'on' : '')}><BookOpen size={15} /> Dokumentation</NavLink>
      <NavLink to="/docs/briefe" className={({ isActive }) => (isActive ? 'on' : '')}><Mail size={15} /> Briefe</NavLink>
    </nav>
  );
}
