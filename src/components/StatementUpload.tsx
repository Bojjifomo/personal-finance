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
      return 'PDF terkunci — masukkan password (format DDMMYYYY untuk e-Statement CC BCA).';
    case 'needs_period':
      return 'Periode bulan belum terbaca — pilih bulan statement di bawah.';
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

function RetryCard({ entry, file, busy, onRetry }: {
  entry: BankImport;
  file?: File;
  busy: boolean;
  onRetry: (entry: BankImport, password: string, period: string, file?: File) => void;
}) {
  const password = useRef<HTMLInputElement>(null);
  const needsPassword = entry.status === 'needs_password';
  const [period, setPeriod] = useState('');
  const [start, setStart] = useState('');
  const [selected, setSelected] = useState<File>();
  const [error, setError] = useState('');
  return (
    <div className="dual-split-box">
      <strong className="statement-line"><IconLock /> Impor #{entry.id} · {needsPassword ? 'PDF terkunci' : 'Periode belum jelas'}</strong>
      {entry.origin === 'upload' && !file && (
        <label className="field">Pilih ulang berkas yang sama
          <input type="file" className="input" accept=".pdf,.csv" onChange={(e) => setSelected(e.target.files?.[0])} />
        </label>
      )}
      <label className="field">Bulan akhir statement {needsPassword && '(opsional)'}
        <input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
      </label>
      {!needsPassword && period && (
        <label className="field">Bulan awal jika periode lintas bulan
          <input className="input" type="month" max={period} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
      )}
      <label className="field">Password PDF {!needsPassword && '(jika terkunci)'}
        <input ref={password} className="input" type="password" autoComplete="off"
          autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder="Format DDMMYYYY (mis. tgl lahir CC BCA)" />
      </label>
      {error && <span role="alert">{error}</span>}
      <button className="btn btn-primary" disabled={busy || (!needsPassword && !period) ||
        (entry.origin === 'upload' && !file && !selected)} onClick={() => {
          const value = password.current!.value;
          password.current!.value = '';
          if ((needsPassword || value) && (!value.trim() || [...value].length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))) {
            setError('Gunakan 1–64 karakter yang dapat dicetak.');
            return;
          }
          setError('');
          let range = period;
          if (!needsPassword && start && period) {
            if (start > period) {
              setError('Bulan awal harus sebelum bulan akhir.');
              return;
            }
            const [year, month] = period.split('-').map(Number);
            range = start + '-01/' + period + '-' + new Date(year, month, 0).getDate();
          }
          onRetry(entry, value, range, file || selected);
        }}>Buka & proses</button>
    </div>
  );
}

export function StatementUpload({ imports, onImported, onError }: UploadProps) {
  const files = useRef(new Map<number, File>());
  const input = useRef<HTMLInputElement>(null);
  const upfrontPassword = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = imports.filter((entry) => ['needs_password', 'needs_period'].includes(entry.status));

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
      const notice = bank.status === 'needs_password'
        ? (password ? 'Password PDF tidak cocok. Coba cek format DDMMYYYY.' : formatImportError('needs_password'))
        : bank.status === 'needs_period' ? formatImportError('needs_period')
        : bank.status === 'failed' ? formatImportError(bank.error_code)
        : result.duplicate ? 'Statement ini sudah diimpor sebelumnya.'
        : `Impor #${bank.id} selesai. Duplikat dilewati: ${bank.duplicate_count}.`;
      setMessage(notice);
      onImported(notice);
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
          <div className="section-meta">Debit CSV / PDF · Kartu kredit PDF (berpassword) · Maks. 8 MB</div>
        </div>
        <input type="file" accept=".pdf,.csv" hidden ref={input} onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          const pw = upfrontPassword.current?.value || '';
          if (upfrontPassword.current) upfrontPassword.current.value = '';
          if (pw && (!pw.trim() || [...pw].length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(pw))) {
            setMessage('Password PDF harus 1–64 karakter yang dapat dicetak.');
            return;
          }
          void send(file, undefined, pw || undefined);
        }} />
        <button className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}>
          <IconUpload size={17} />{busy ? 'Memproses…' : 'Pilih berkas'}
        </button>
      </div>

      {/* Optional upfront password for BCA Credit Card e-Statements (cleared right after upload, never saved to DB) */}
      <label className="field">
        <span className="field-label">Password PDF e-Statement (opsional — isi dulu jika upload CC BCA)</span>
        <input
          ref={upfrontPassword}
          type="password"
          className="input"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Contoh format tanggal lahir DDMMYYYY"
        />
      </label>

      <div className="statement-line section-meta">
        <IconLock size={16} />Diproses lokal di Mac mini (password tidak disimpan di database). Untuk 1 transaksi dari screenshot QRIS/struk, pakai tombol <strong>+</strong>.
      </div>
      {message && <strong role="status">{message}</strong>}
      {pending.map((entry) => (
        <RetryCard key={entry.id} entry={entry} busy={busy} file={files.current.get(entry.id)}
          onRetry={(item, pass, date, file) => void send(file, item, pass, date)} />
      ))}
      {imports.length > 0 && (
        <details>
          <summary>Riwayat impor ({imports.length})</summary>
          {imports.map((i) => (
            <div className="statement-row section-meta" key={i.id}>
              <span>#{i.id} · {i.origin} · {i.source_type === 'bca_cc' ? 'Kartu Kredit' : i.source_type ? 'BCA' : '—'} {i.period_start}</span>
              <span>{i.status === 'staged' ? `Diproses · ${i.duplicate_count} duplikat` : i.error_code || i.status}</span>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
