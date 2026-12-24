import React from 'react';
import { flush, track } from '../activity';

/** Without this, one broken screen leaves the whole app blank. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    track('crash', { message: error.message, stack: error.stack });
    void flush();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="card stack-12" role="alert">
        <h2 className="section-title">Layar ini gagal dibuka</h2>
        <p className="lab-note">Errornya sudah masuk backlog hari ini. Data kamu aman.</p>
        <button className="btn btn-primary" onClick={() => this.setState({ failed: false })}>Coba lagi</button>
        <button className="btn btn-secondary" onClick={() => window.location.reload()}>Muat ulang app</button>
      </div>
    );
  }
}
