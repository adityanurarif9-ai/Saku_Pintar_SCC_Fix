import React from 'react';

export default class ErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('React startup/runtime error:', error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <main className="app-shell auth-shell" role="alert"><section className="auth-card"><h1>Aplikasi gagal dimuat</h1><p>Terjadi error saat menyiapkan SakuPintar.</p><p className="auth-error">{this.state.error.message || 'Error tidak diketahui.'}</p><button className="full-button" onClick={() => window.location.reload()}>Muat ulang</button><p className="auth-footnote">Jika berulang, buka DevTools Console untuk melihat detail error.</p></section></main>;
  }
}
