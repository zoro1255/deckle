import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/anton/400.css';
import '@fontsource/noto-sans-devanagari/400.css';
import '@fontsource/noto-sans-devanagari/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/newsreader/400.css';
import '@fontsource/newsreader/600.css';
import '@fontsource/newsreader/700.css';
import './styles/tokens.css';
import './styles/global.css';
import './styles/library.css';
import './styles/reader.css';
import { App } from './App';
import { registerSW } from 'virtual:pwa-register';

if (!('__TAURI_INTERNALS__' in window)) {
  registerSW({ immediate: true });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
