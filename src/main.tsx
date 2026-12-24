import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { startActivity } from './activity';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/index.css';

// Register Service Worker for iOS Home Screen & offline shell caching
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service Worker requires HTTPS (Tailscale Serve) or localhost
    });
  });
}

startActivity();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
