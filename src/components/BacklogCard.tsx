import React, { useCallback, useEffect, useState } from 'react';
import { flush } from '../activity';
import { api } from '../api';
import type { Backlog } from '../types';

/** Safari only allows a copy that starts inside the tap, so it receives a promise. */
async function copyLater(text: Promise<string>) {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
  } else {
    await navigator.clipboard.writeText(await text);
  }
}

export function BacklogCard({ from }: { from: string }) {
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    await flush();
    const next = await api.getBacklog();
    setBacklog(next);
    return next;
  }, []);
  useEffect(() => {
    load().catch(() => setMessage('Backlog tidak dapat dimuat. Cek koneksi ke Mac mini.'));
  }, [load]);

  const save = async () => {
    if (!note.trim()) return;
    await api.addBacklogNote(note, from);
    setNote('');
  };
  const run = async (task: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    setMessage('');
    try {
      await task();
      setMessage(done);
    } catch {
      setMessage(failed);
    } finally {
      setBusy(false);
    }
  };
  const copy = () => {
    let ready = false;
    const report = save().then(load).then((next) => {
      ready = true;
      return next.report;
    });
    return copyLater(report).catch((err) => {
      // The report exists but copying was refused: show it so it can be selected.
      if (ready) setOpen(true);
      throw err;
    });
  };

  return (
    <section className="card stack-12 backlog" id="backlog">
      <div className="statement-row">
        <h2 className="section-title">Backlog hari ini</h2>
        {backlog && (
          <span className={`pill ${backlog.errors ? 'pill-over' : backlog.failed ? 'pill-warn' : 'pill-safe'}`}>
            {backlog.errors ? `${backlog.errors} error` : backlog.failed ? `${backlog.failed} gagal` : 'Tidak ada error'}
          </span>
        )}
      </div>
      <p className="lab-note">
        Ada yang aneh? Tulis singkat, salin laporannya, lalu tempel ke Claude. Kegiatan dan penyebab error sudah ikut di dalamnya.
      </p>
      <textarea className="input" rows={3} maxLength={1000} aria-label="Catatan masalah" value={note}
        placeholder="Contoh: tombol Catat ditekan tapi transaksinya tidak muncul" onChange={(e) => setNote(e.target.value)} />
      <div className="statement-line">
        <button className="btn btn-secondary" disabled={busy || !note.trim()}
          onClick={() => run(() => save().then(load), 'Catatan tersimpan.', 'Catatan belum tersimpan. Coba lagi.')}>Simpan catatan</button>
        <button className="btn btn-primary" disabled={busy}
          onClick={() => run(copy, 'Laporan disalin. Tinggal tempel ke Claude.', 'Laporan belum tersalin. Buka isi laporan, lalu salin teksnya.')}>Salin laporan</button>
      </div>
      {message && <div role="status">{message}</div>}
      <p className="section-meta">
        {backlog ? `${backlog.total} kegiatan, ${backlog.notes} catatan. ` : ''}Terhapus otomatis setiap ganti hari.
        Nama merchant, nominal, rekening, dan PIN tidak dicatat. Isi catatanmu ikut apa adanya.{backlog ? ` Versi ${backlog.version}.` : ''}
      </p>
      {backlog && (
        <details className="lab-details" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>Lihat isi laporan</summary>
          <pre className="lab-json">{backlog.report}</pre>
        </details>
      )}
    </section>
  );
}
