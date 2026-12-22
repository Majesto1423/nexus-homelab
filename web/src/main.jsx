import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
// Barlow: DIN-like grotesque (German signage, type plates) for the standard "Typenschild" design; self-hosted for the CSP
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
// B612: Airbus' cockpit-display face, for the "Cockpit" design (only downloaded when that design is active)
import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/latin-400.css';
import './styles.css';
import { toast } from './components/ui.jsx';
import { installTabSlides } from './motion.jsx';

// The last resort: a request failed and no page said so. Better a message than a button that seems to do nothing.
window.addEventListener('unhandledrejection', ({ reason: e }) => { if (e?.request && e.status !== 401) toast(e.message, true); });

// Safari on the iPhone zooms in when a field with small text is tapped, and stays zoomed in. The limit only stops that,
// zooming with two fingers keeps working there. Other browsers would block it too, so it is set for iOS alone.
if (window.CSS?.supports('-webkit-touch-callout', 'none')) document.querySelector('meta[name="viewport"]').content += ', maximum-scale=1';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

installTabSlides();
