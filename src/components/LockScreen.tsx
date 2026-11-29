import React, { useState } from 'react';
import { api, setStoredSession } from '../api';
import { IconLock } from './Icons';

interface LockScreenProps {
  onUnlocked: () => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({ onUnlocked }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submitPin = async (val: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await api.unlock(val);
      if (res.token) setStoredSession(res.token);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PIN salah');
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => {
    if (busy || pin.length >= 6) return;
    const next = pin + digit;
    setPin(next);
    setError('');
  };

  return (
    <div className="lock-screen">
      <div className="brand-icon" style={{ width: 56, height: 56, borderRadius: 16, marginBottom: 14 }}>
        <img src="/icon-192.png" alt="Saku" />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 18 }}>
        <IconLock size={18} /> Saku Terkunci
      </div>
      <div style={{ fontSize: 13, color: 'var(--ink-3)', marginTop: 4 }}>
        Masukkan PIN untuk melihat data pengeluaranmu
      </div>

      <div className="pin-dots">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
        ))}
      </div>

      {error && (
        <div style={{ color: 'var(--over)', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>{error}</div>
      )}

      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="key-btn num" onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button
          type="button"
          className="key-btn"
          style={{ fontSize: 14 }}
          onClick={() => setPin((p) => p.slice(0, -1))}
        >
          Hapus
        </button>
        <button type="button" className="key-btn num" onClick={() => press('0')}>
          0
        </button>
        <button
          type="button"
          className="key-btn"
          style={{ fontSize: 14, background: 'var(--brand)', color: '#fff', borderColor: 'var(--brand)' }}
          disabled={pin.length < 4 || busy}
          onClick={() => submitPin(pin)}
        >
          Buka
        </button>
      </div>
    </div>
  );
};
