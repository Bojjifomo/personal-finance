import React, { useRef, useState } from 'react';
import { statements } from '../api';
import type { BankImport } from '../types';
import { IconLock, IconUpload } from './Icons';

interface UploadProps {
  imports: BankImport[];
  onImported: (message: string) => void;
  onError: (err: unknown) => void;
}

// Only retries need base64, to carry the original bytes and unlock parameters together.
function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Berkas tidak dapat dibaca.'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

function formatImportError(code?: string | null) {
  switch (code) {
    case 'needs_password':
      return 'PDF ini terkunci. Masukkan password-nya di bawah.';
    case 'needs_period':
      return 'Tidak ada tahun yang tertulis di berkas ini. Pilih bulan statement di bawah.';
    case 'unsupported_pdf':
      return 'PDF tidak memiliki teks terbaca (kemungkinan hasil scan gambar). Gunakan PDF e-Statement asli dari myBCA/email BCA, atau fitur Scan Struk (+).';
    case 'file_too_large':
      return 'Ukuran berkas melebihi batas 8 MB.';
    case 'invalid_statement':
      return 'Format baris statement tidak dikenali. Pastikan ini file e-Statement BCA (PDF/CSV asli, bukan screenshot).';
    default:
      return 'Berkas gagal diproses. Periksa riwayat impor.';
  }
}

/** Asks for the one thing a chosen file still needs: its password, or a month when none is printed. */
function RetryCard({ entry, busy, onRetry }: {
  entry: BankImport;
  busy: boolean;
  onRetry: (entry: BankImport, password: string, period: string) => void;
}) {
  const password = useRef<HTMLInputElement>(null);
  const needsPassword = entry.status === 'needs_password';
  const [period, setPeriod] = useState('');
  const [error, setError] = useState('');
  return (
    <form className="dual-split-box" onSubmit={(e) => {
      e.preventDefault();
      const value = password.current?.value ?? '';
      if (needsPassword && (!value.trim() || [...value].length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))) {
        setError('Password harus 1–64 karakter.');
        return;
      }
      if (password.current) password.current.value = '';
      setError('');
      onRetry(entry, value, period);
    }}>
      {needsPassword ? (
        <label className="field"><span className="statement-line"><IconLock size={16} /> Password PDF</span>
          <input ref={password} className="input" type="password" autoComplete="off" autoFocus
            autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder="Kartu kredit BCA: tanggal lahir DDMMYYYY" />
        </label>
      ) : (
        <label className="field">Bulan statement
          <input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
        </label>
      )}
      {error && <span role="alert">{error}</span>}
      <button type="submit" className="btn btn-primary" disabled={busy || (!needsPassword && !period)}>
        {busy ? 'Memproses…' : 'Buka & proses'}
      </button>
    </form>
  );
}

export function StatementUpload({ imports, onImported, onError }: UploadProps) {
  const files = useRef(new Map<number, File>());
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const unfinished = (entry: BankImport) => ['needs_password', 'needs_period'].includes(entry.status);
  // An upload can only continue while its file is still open here. Otherwise it is picked again.
  const canContinue = (entry: BankImport) => entry.origin !== 'upload' || files.current.has(entry.id);
  const pending = imports.filter((entry) => unfinished(entry) && canContinue(entry));

  async function send(file?: File, entry?: BankImport, password?: string, period?: string) {
    if (file && (!file.size || file.size > 8 * 1024 * 1024)) {
      setMessage('Pilih berkas PDF atau CSV hingga 8 MB.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = entry ? await statements.retry(entry.id, entry.status === 'needs_password' ? 'unlock' : 'period', {
        data: file ? await readFile(file) : undefined, period: period || undefined, password: password || undefined,
      }) : await statements.upload(file!, password ? { password } : undefined);
      const bank = result.import;
      if (file && bank.origin === 'upload' && ['needs_password', 'needs_period'].includes(bank.status)) {
        files.current.set(bank.id, file);
      } else files.current.delete(bank.id);
      const notice = bank.status === 'needs_password' && password ? 'Password tidak cocok. Coba lagi.'
        : bank.status !== 'staged' ? formatImportError(bank.error_code ?? bank.status)
        : result.duplicate ? 'Statement ini sudah pernah diimpor.'
        : result.unread ? `Hanya sebagian yang terbaca: ${result.unread} transaksi terlewat. Salin laporan di Backlog hari ini sebelum mencatat.`
        : `Impor selesai.${bank.duplicate_count ? ` ${bank.duplicate_count} transaksi yang sudah ada dilewati.` : ''}`;
      setMessage(notice);
      // A question is already shown next to its field, so it needs no second message.
      onImported(unfinished(bank) ? '' : notice);
    } catch (err) {
      onError(err);
      setMessage('Periksa berkas dan password yang dimasukkan, lalu coba lagi.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack-12">
      <div className="statement-row">
        <div>
          <h2 className="section-title">Impor statement</h2>
          <div className="section-meta">PDF atau CSV dari BCA. Password dan bulan tidak perlu disiapkan; app akan bertanya kalau memang perlu.</div>
        </div>
        <input type="file" accept=".pdf,.csv" hidden ref={input} onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          void send(file);
        }} />
        <button className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}>
          <IconUpload size={17} />{busy ? 'Memproses…' : 'Pilih berkas'}
        </button>
      </div>

      {message && <strong role="status">{message}</strong>}
      {pending.map((entry) => (
        <RetryCard key={entry.id} entry={entry} busy={busy}
          onRetry={(item, pass, date) => void send(files.current.get(item.id), item, pass, date)} />
      ))}
      {imports.length > 0 && (
        <details>
          <summary>Riwayat impor ({imports.length})</summary>
          <p className="section-meta">Semua diproses di Mac mini. Password tidak disimpan.</p>
          {imports.map((i) => (
            <div className="statement-row section-meta" key={i.id}>
              <span>#{i.id} · {i.origin} · {i.source_type === 'bca_cc' ? 'Kartu Kredit' : i.source_type ? 'BCA' : '—'} {i.period_start}</span>
              <span>{i.status === 'staged' ? `Selesai · ${i.duplicate_count} duplikat`
                : unfinished(i) ? 'Belum selesai, pilih lagi berkasnya' : 'Gagal dibaca'}</span>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
