import { useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { PageSkeleton, useLoad } from '../components/ui.jsx';

export default function ServiceView() {
  const { id } = useParams();
  const { data: list, error, reload } = useLoad('services', (signal) => api.get('/api/services', signal));
  const service = list?.find((x) => String(x.id) === id);
  const frame = useRef();

  if (!service) return <PageSkeleton error={list ? { status: 404, message: 'Dienst nicht gefunden' } : error} onRetry={reload}><Link className="btn sm" to="/services">Zurück zu den Diensten</Link></PageSkeleton>;

  // browsers block http pages inside an https page; the Android app allows it
  const mixed = window.location.protocol === 'https:' && service.url?.startsWith('http:') && !window.HomelabApp;

  return (
    <>
      <div className="embed-bar">
        <Link to={`/services/${id}`} className="btn sm icon ghost" title="Zurück zur Übersicht des Dienstes"><ArrowLeft size={16} /></Link>
        <span className={`dot ${service.status}`} />
        <strong>{service.name}</strong>
        <span className="faint mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{service.url}</span>
        <div className="spacer" />
        <button className="btn sm" title="Neu laden" onClick={() => { frame.current.src = service.url; }}><RefreshCw size={14} /></button>
        <a className="btn sm" href={service.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Neuer Tab</a>
      </div>
      {mixed ? (
        <div className="empty">
          Diese Seite läuft über HTTP und kann in einer HTTPS-Seite nicht eingebettet werden.
          <div style={{ marginTop: 10 }}><a className="btn primary" href={service.url} target="_blank" rel="noopener noreferrer">Im neuen Tab öffnen</a></div>
        </div>
      ) : (
        <iframe ref={frame} className="embed-frame" src={service.url} title={service.name}
          allow="fullscreen; clipboard-read; clipboard-write" />
      )}
    </>
  );
}
