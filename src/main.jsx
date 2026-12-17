import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './liquid-glass.css';
import './pwa';
import AuthGate from './AuthGate';
import Dashboard from './Dashboard';
import useRuntimeStatus from './useRuntimeStatus';
import ErrorBoundary from './ErrorBoundary';
import LocaleProvider from './locale-provider.jsx';

function App() {
  const runtime = useRuntimeStatus();
  return <LocaleProvider><AuthGate runtime={runtime}>{account => <Dashboard key={account.user.id} account={account} runtime={runtime}/>}</AuthGate></LocaleProvider>;
}

const root = document.getElementById('root');
try {
  if (!root) throw new Error('React root element tidak ditemukan.');
  createRoot(root).render(<ErrorBoundary><App /></ErrorBoundary>);
  // Signal to the index.html boot watchdog that the module graph loaded and React
  // mounted, so it does not replace the UI with the "Gagal memuat aplikasi" screen.
  root.setAttribute('data-saku-mounted', '1');
} catch (error) {
  console.error('React mount error:', error);
  if (root) root.innerHTML = '<main class="app-shell auth-shell"><section class="auth-card"><h1>Aplikasi gagal dimuat</h1><p>Reload halaman. Buka DevTools Console jika error berulang.</p><button class="full-button" onclick="location.reload()">Muat ulang</button></section></main>';
}
