import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/latin-400.css';
import './styles.css';
import { toast } from './components/ui.jsx';
import { installTabSlides } from './motion.jsx';

window.addEventListener('unhandledrejection', ({ reason: e }) => { if (e?.request && e.status !== 401) toast(e.message, true); });

// Safari on the iPhone zooms in when a field with small text is tapped, and stays zoomed in. Zooming with two fingers
// keeps working there; other browsers would block it, so this is for iOS alone.
if (window.CSS?.supports('-webkit-touch-callout', 'none')) document.querySelector('meta[name="viewport"]').content += ', maximum-scale=1';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

installTabSlides();
