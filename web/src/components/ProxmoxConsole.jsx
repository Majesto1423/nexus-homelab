import { useEffect, useRef, useState } from 'react';
// since noVNC 1.7 the package is an ES module and only exports its entry point (core/rfb.js)
import RFB from '@novnc/novnc';
import { Expand, Keyboard, Plug, PlugZap, Power } from 'lucide-react';
import { api } from '../api.js';

// noVNC console for a VM or container, tunnelled through the portal (see server/src/console.js)
export default function ProxmoxConsole({ guest }) {
  const screen = useRef();
  const rfb = useRef(null);
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');

  const disconnect = () => {
    try { rfb.current?.disconnect(); } catch {}
    rfb.current = null;
  };

  const connect = async () => {
    disconnect();
    setError('');
    setState('connecting');
    try {
      const { id, password } = await api.post(`/api/proxmox/console/${guest.type}/${guest.vmid}`);
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const r = new RFB(screen.current, `${proto}://${window.location.host}/api/proxmox/console/ws/${id}`, {
        credentials: { password },
        wsProtocols: ['binary'],
      });
      r.scaleViewport = true;
      r.background = 'transparent';
      r.addEventListener('connect', () => { setState('connected'); r.focus(); });
      r.addEventListener('disconnect', (e) => {
        setState('idle');
        if (!e.detail.clean) setError('Die Verbindung zur Konsole wurde unterbrochen.');
      });
      r.addEventListener('securityfailure', (e) => setError(`Anmeldung an der Konsole fehlgeschlagen: ${e.detail.reason || e.detail.status}`));
      rfb.current = r;
    } catch (e) {
      setState('idle');
      setError(e.message);
    }
  };

  useEffect(() => () => disconnect(), []);

  const fullscreen = () => screen.current?.parentElement?.requestFullscreen().catch(() => {});

  return (
    <div className="card console-card">
      <div className="card-head">
        <h2>Konsole</h2>
        <span className={`badge ${state === 'connected' ? 'ok' : ''}`}>
          {state === 'connected' ? 'verbunden' : state === 'connecting' ? 'verbinde…' : 'getrennt'}
        </span>
        <div className="spacer" />
        {state === 'connected' ? (
          <>
            <button className="btn sm" onClick={() => rfb.current?.sendCtrlAltDel()} title="Strg+Alt+Entf senden"><Keyboard size={14} /> Strg+Alt+Entf</button>
            {/* the iPhone has no full screen for pages */}
            {document.fullscreenEnabled && <button className="btn sm icon" onClick={fullscreen} title="Vollbild" aria-label="Vollbild"><Expand size={14} /></button>}
            <button className="btn sm" onClick={() => { disconnect(); setState('idle'); }}><Plug size={14} /> Trennen</button>
          </>
        ) : (
          <button className="btn sm primary" onClick={connect} disabled={state === 'connecting' || guest.status !== 'running'}>
            <PlugZap size={14} /> Verbinden
          </button>
        )}
      </div>
      <div className="console-wrap">
        <div ref={screen} className="console-screen" />
        {state !== 'connected' && (
          <div className="console-overlay">
            {guest.status !== 'running' ? (
              <><Power size={28} /><span>{guest.type === 'qemu' ? 'Die VM' : 'Der Container'} läuft nicht.</span></>
            ) : error ? (
              <div className="error-box" style={{ maxWidth: 520 }}>{error}</div>
            ) : state === 'connecting' ? (
              <div className="spinner" />
            ) : (
              <button className="btn primary" onClick={connect}><PlugZap size={15} /> Konsole verbinden</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
