import React, { useEffect, useState } from 'react';
import { statements } from '../api';
import type { CategoryReport, Decision, StatementDetail, StatementItem } from '../types';
import { formatInputDots, formatRp, parseDigits } from '../utils/format';

export const reasonLabels: Record<string, string> = {
  low_confidence: 'Kategori belum yakin', unknown_merchant: 'Merchant belum dikenal',
  person_transfer: 'Transfer perorangan', possible_duplicate: 'Kemungkinan sudah dicatat',
  large_anomaly: 'Nominal tidak biasa', ambiguous_amount: 'Periksa nominal',
  ambiguous_occurrence: 'Transaksi serupa', installment_review: 'Periksa cicilan',
  installment: 'Cicilan', inactive_category: 'Pos diarsipkan', credit: 'Dana masuk',
  reversal: 'Pembatalan', refund: 'Pengembalian', cc_settlement: 'Pembayaran kartu kredit',
  self_transfer: 'Transfer sendiri', investment: 'Investasi', merchant_rule: 'Diabaikan oleh aturan',
  bank_interest: 'Bunga atau pajak bank', user_ignored: 'Diabaikan sendiri',
  totals_mismatch: 'Total mutasi berbeda dari laporan bank',
  ewallet_topup: 'Isi saldo: bisa tercatat dua kali',
  period_guessed: 'Tahun diperkirakan, cek tanggalnya',
  cc_payment: 'Bayar kartu kredit: bisa tercatat dua kali',
};

interface Props {
  item: StatementItem;
  categories: CategoryReport[];
  triggers: string[];
  onUpdate: (message: string) => void;
  onError: (error: unknown) => void;
  onDirty?: (id: number) => void;
  /** In the review queue a choice is kept as a draft, and nothing is sent yet. */
  onDecide?: (decision: Decision) => void;
}

export function StatementReviewItem({ item, categories, triggers, onUpdate, onError, onDirty, onDecide }: Props) {
  const [category, setCategory] = useState(item.category_id);
  const [second, setSecond] = useState(item.secondary_category_id);
  const [amount, setAmount] = useState(item.secondary_amount || 0);
  const [impulsive, setImpulsive] = useState(Boolean(item.is_impulsive));
  const [trigger, setTrigger] = useState(item.impulse_trigger || '');
  const [remember, setRemember] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [raw, setRaw] = useState(false);
  const [detail, setDetail] = useState<StatementDetail>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(item.status === 'needs_review');
  const duplicate = item.reasons.includes('possible_duplicate');
  const pending = item.status === 'auto_ready' || item.status === 'needs_review';
  const valid = !!category && amount < item.amount && (!duplicate || (confirmed && detail));

  useEffect(() => {
    if ((duplicate || raw) && !detail) {
      void statements.detail(item.id).then(setDetail).catch(onError);
    }
  }, [raw, duplicate, item.id, detail, onError]);

  async function restore() {
    setBusy(true);
    try {
      await statements.restore(item.id, item.version);
      onUpdate('Transaksi kembali ke Revised.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  async function act(action: 'ignore' | 'approve' | 'save') {
    const { id, version } = item;
    const decision: Decision = {
      id, version, category_id: category || undefined, secondary_category_id: second,
      secondary_amount: second ? amount : 0, is_impulsive: impulsive,
      impulse_trigger: impulsive && trigger ? trigger : null,
    };
    if (onDecide && action !== 'save') {
      onDecide({ ...decision, action, remember, confirm_duplicate: confirmed });
      return;
    }
    setBusy(true);
    try {
      if (action === 'ignore') {
        await statements.ignore(id, version, remember);
        onUpdate('Transaksi diabaikan.');
      } else if (action === 'save') {
        await statements.save(decision);
        onUpdate('Pilihan tersimpan. Transaksi belum disetujui.');
      } else {
        await statements.commit([{ ...decision, remember, confirm_duplicate: confirmed }]);
        onUpdate('Pengeluaran tercatat.');
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card review-item stack-12">
      <div className="statement-row">
        <div>
          <h3 className="section-title">{item.merchant_key || 'Merchant belum dikenal'}</h3>
          <div className="section-meta">{item.tx_date} · {item.account} · #{item.import_id}</div>
        </div>
        <strong className="num">{formatRp(item.amount)}</strong>
      </div>
      <div className="chip-wrap">
        {item.reasons.map((code) => (
          <span key={code} className="pill pill-warn">{reasonLabels[code] || code.replaceAll('_', ' ')}</span>
        ))}
        {item.status === 'auto_ready' && <span className="pill pill-safe">{Math.round(item.confidence * 100)}% yakin</span>}
        {item.status === 'committed' && item.transaction_id === null && <span className="pill pill-neutral">Catatan dihapus</span>}
      </div>
      <div className="statement-row">
        <button className="btn btn-secondary btn-sm" aria-expanded={raw} onClick={() => setRaw(!raw)}>
          {raw ? 'Tutup keterangan' : 'Keterangan asli'}
        </button>
        {!editing && category && <strong>{categories.find((c) => c.id === category)?.name}</strong>}
        {pending && !editing && <button className="btn btn-soft" onClick={() => {
          setEditing(true);
          onDirty?.(item.id);
        }}>Periksa</button>}
        {item.status === 'ignored' && item.direction === 'DB' && (
          <button className="btn btn-soft" disabled={busy} onClick={restore}>Kembalikan</button>
        )}
      </div>
      {raw && <div className="statement-raw">{detail?.item.raw_desc ?? 'Memuat…'}</div>}
      {pending && editing && (
        <fieldset disabled={busy} className="stack-12">
          {duplicate && (
            <div className="dual-split-box">
              {detail?.candidates.map((c) => (
                <div key={c.id}>{c.description} · {c.account} · {c.date} · {formatRp(c.amount)}</div>
              ))}
              <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />Ini transaksi berbeda</label>
            </div>
          )}
          <strong>Pilih pos</strong>
          <div className="chip-wrap">
            {categories.map((c) => (
              <button key={c.id} className={`chip ${category === c.id ? 'active-brand' : ''}`}
                aria-pressed={category === c.id} onClick={() => {
                  setCategory(c.id);
                  if (second === c.id) { setSecond(null); setAmount(0); }
                }}>{c.name}</button>
            ))}
          </div>
          <select className="select" aria-label="Pos kedua" value={second || ''} onChange={(e) => {
            setSecond(Number(e.target.value) || null);
            setAmount(0);
          }}>
            <option value="">Tanpa pos kedua</option>
            {categories.filter((c) => c.id !== category).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {second && (
            <label className="field">Nominal pos kedua · kosongkan untuk tag
              <input className="input" aria-label="Nominal pos kedua" inputMode="numeric" value={amount ? formatInputDots(String(amount)) : ''}
                onChange={(e) => setAmount(parseDigits(e.target.value))} />
              {amount >= item.amount ? 'Nominal harus kurang dari total.' : `Pos utama · ${formatRp(item.amount - amount)}`}
            </label>
          )}
          <label><input type="checkbox" checked={impulsive} onChange={(e) => setImpulsive(e.target.checked)} />Impulsif</label>
          {impulsive && (
            <select className="select" aria-label="Pemicu impulsif" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
              <option value="">Tanpa pemicu</option>
              {triggers.map((t) => <option key={t}>{t}</option>)}
            </select>
          )}
          {item.merchant_key && (
            <label><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />Ingat merchant ini</label>
          )}
          {remember && <span className="section-meta">Pilihan pos utama atau keputusan mengabaikan akan berlaku pada impor berikutnya.</span>}
          <div className="statement-line">
            <button className="btn btn-secondary" onClick={() => act('ignore')}>Bukan Living Cost</button>
            <button className="btn btn-primary" disabled={!valid} onClick={() => act('approve')}>Setujui</button>
          </div>
          {!onDecide && !remember && <button className="btn btn-soft" disabled={!category || amount >= item.amount} onClick={() => act('save')}>Simpan untuk nanti</button>}
        </fieldset>
      )}
    </article>
  );
}
