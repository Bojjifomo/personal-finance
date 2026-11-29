import React, { useEffect, useMemo, useState } from 'react';
import type { AppSettings, CategoryReport, Transaction } from '../types';
import {
  formatInputDots,
  formatRp,
  getCurrentTimeHHMM,
  getTodayISO,
  parseDigits,
} from '../utils/format';
import { IconClose, IconFlame, IconTrash } from './Icons';

interface QuickAddSheetProps {
  open: boolean;
  categories: CategoryReport[];
  settings: AppSettings;
  defaultCategoryId?: number;
  editingTx: Transaction | null;
  onClose: () => void;
  onSave: (payload: {
    id?: number;
    date: string;
    time: string;
    description: string;
    category_id: number;
    amount: number;
    account: string;
    is_impulsive: boolean;
    impulse_trigger: string | null;
    note: string | null;
  }) => Promise<void>;
  onDelete?: (id: number) => Promise<void>;
}

const PRESET_AMOUNTS = [15000, 25000, 50000, 100000, 250000];

export const QuickAddSheet: React.FC<QuickAddSheetProps> = ({
  open,
  categories,
  settings,
  defaultCategoryId,
  editingTx,
  onClose,
  onSave,
  onDelete,
}) => {
  const [amountStr, setAmountStr] = useState('');
  const [categoryId, setCategoryId] = useState<number>(0);
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(getTodayISO());
  const [time, setTime] = useState(getCurrentTimeHHMM());
  const [account, setAccount] = useState(settings.accounts[0] || 'BCA');
  const [isImpulsive, setIsImpulsive] = useState(false);
  const [trigger, setTrigger] = useState<string>('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (editingTx) {
      setAmountStr(formatInputDots(String(editingTx.amount)));
      setCategoryId(editingTx.category_id);
      setDescription(editingTx.description);
      setDate(editingTx.date);
      setTime(editingTx.time || '12:00');
      setAccount(editingTx.account || settings.accounts[0] || 'BCA');
      setIsImpulsive(editingTx.is_impulsive === 1);
      setTrigger(editingTx.impulse_trigger || '');
      setNote(editingTx.note || '');
    } else {
      setAmountStr('');
      setCategoryId(defaultCategoryId || categories[0]?.id || 0);
      setDescription('');
      setDate(getTodayISO());
      setTime(getCurrentTimeHHMM());
      setAccount(settings.accounts[0] || 'BCA');
      setIsImpulsive(false);
      setTrigger('');
      setNote('');
    }
  }, [open, editingTx, defaultCategoryId, categories, settings.accounts]);

  const numericAmount = parseDigits(amountStr);

  const selectedCat = useMemo(
    () => categories.find((c) => c.id === categoryId) || categories[0],
    [categories, categoryId]
  );

  // Live boundary impact preview BEFORE saving!
  const impact = useMemo(() => {
    if (!selectedCat || numericAmount <= 0) return null;
    const baseSpent = editingTx && editingTx.category_id === selectedCat.id
      ? Math.max(0, selectedCat.spent - editingTx.amount)
      : selectedCat.spent;
    const projectedSpent = baseSpent + numericAmount;
    const projectedRemaining = selectedCat.allocated - projectedSpent;
    const projectedPct = selectedCat.allocated > 0 ? Math.round((projectedSpent / selectedCat.allocated) * 100) : 100;
    const level = projectedPct >= 100 ? 'over' : projectedPct >= 70 ? 'warning' : 'safe';
    return { projectedPct, projectedRemaining, level };
  }, [selectedCat, numericAmount, editingTx]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (numericAmount <= 0) {
      setError('Masukkan nominal pengeluaran dulu.');
      return;
    }
    if (!categoryId) {
      setError('Pilih salah satu pos pengeluaran.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: editingTx?.id,
        date,
        time,
        description: description.trim() || selectedCat?.name || 'Pengeluaran',
        category_id: categoryId,
        amount: numericAmount,
        account,
        is_impulsive: isImpulsive,
        impulse_trigger: isImpulsive ? trigger || null : null,
        note: note.trim() || null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan transaksi.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="sheet-handle" />
        <div className="sheet-header">
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: '-0.02em' }}>
            {editingTx ? 'Edit Pengeluaran' : 'Catat Pengeluaran'}
          </h2>
          <button type="button" className="icon-btn" style={{ width: 34, height: 34 }} onClick={onClose} aria-label="Tutup">
            <IconClose size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="stack-12">
          {/* Amount Input */}
          <div>
            <div className="amount-box">
              <span className="amount-prefix">Rp</span>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9.]*"
                className="amount-input"
                placeholder="0"
                autoFocus={!editingTx}
                value={amountStr}
                onChange={(e) => setAmountStr(formatInputDots(e.target.value))}
              />
            </div>

            {/* Quick preset amount buttons */}
            <div className="chip-row" style={{ marginTop: 8 }}>
              {PRESET_AMOUNTS.map((val) => (
                <button
                  key={val}
                  type="button"
                  className="chip num"
                  style={{ minHeight: 32, fontSize: 12 }}
                  onClick={() => setAmountStr(formatInputDots(String(numericAmount + val)))}
                >
                  +{val / 1000}rb
                </button>
              ))}
              {numericAmount > 0 && (
                <button
                  type="button"
                  className="chip"
                  style={{ minHeight: 32, fontSize: 12 }}
                  onClick={() => setAmountStr('')}
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Live Boundary Impact Banner */}
          {impact && selectedCat && (
            <div className={`impact-banner ${impact.level}`}>
              <span>
                Pos <strong>{selectedCat.name}</strong> jadi{' '}
                <strong className="num">{impact.projectedPct}%</strong>
              </span>
              <span className="num">
                {impact.projectedRemaining >= 0
                  ? `Sisa ${formatRp(impact.projectedRemaining, true)}`
                  : `Over ${formatRp(Math.abs(impact.projectedRemaining), true)}`}
              </span>
            </div>
          )}

          {/* Description */}
          <div className="field">
            <label className="field-label" htmlFor="tx-desc">Keterangan</label>
            <input
              id="tx-desc"
              type="text"
              className="input"
              placeholder="Contoh: Kopi susu, GoFood makan siang, Bensin..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {/* Pos / Category Picker Grid */}
          <div className="field">
            <label className="field-label">Pos Pengeluaran</label>
            <div className="pos-grid">
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`pos-pick ${categoryId === cat.id ? 'selected' : ''}`}
                  onClick={() => setCategoryId(cat.id)}
                >
                  <span className="pos-pick-dot" style={{ background: cat.color }} />
                  <div style={{ minWidth: 0 }}>
                    <div className="pos-pick-name">{cat.name}</div>
                    <div className="pos-pick-rem num">
                      {cat.allocated > 0
                        ? cat.remaining >= 0
                          ? `Sisa ${formatRp(cat.remaining, true)}`
                          : `Over ${formatRp(Math.abs(cat.remaining), true)}`
                        : cat.group_type}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Mindful vs Impulsive Check */}
          <div className="field">
            <label className="field-label">Sifat Pengeluaran (untuk AI Coach)</label>
            <div className="segmented">
              <button
                type="button"
                className={`seg-btn ${!isImpulsive ? 'active' : ''}`}
                onClick={() => setIsImpulsive(false)}
              >
                Terencana
              </button>
              <button
                type="button"
                className={`seg-btn ${isImpulsive ? 'active-impulsive' : ''}`}
                onClick={() => setIsImpulsive(true)}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
              >
                <IconFlame size={15} /> Impulsif
              </button>
            </div>
          </div>

          {isImpulsive && (
            <div className="field">
              <label className="field-label">Pemicu Impulsif (opsional)</label>
              <div className="chip-wrap">
                {settings.impulse_triggers.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`chip ${trigger === t ? 'active-warn' : ''}`}
                    style={{ minHeight: 32, fontSize: 12 }}
                    onClick={() => setTrigger(trigger === t ? '' : t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Date, Time & Account */}
          <div className="grid-2">
            <div className="field">
              <label className="field-label" htmlFor="tx-date">Tanggal</label>
              <input
                id="tx-date"
                type="date"
                className="input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="tx-acc">Akun / Metode</label>
              <select
                id="tx-acc"
                className="select"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              >
                {settings.accounts.map((acc) => (
                  <option key={acc} value={acc}>
                    {acc}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {error && (
            <div style={{ color: 'var(--over)', fontSize: 13, fontWeight: 700 }}>{error}</div>
          )}

          <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
            {editingTx && onDelete && (
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  setSaving(true);
                  try {
                    await onDelete(editingTx.id);
                    onClose();
                  } finally {
                    setSaving(false);
                  }
                }}
                disabled={saving}
                aria-label="Hapus transaksi"
              >
                <IconTrash size={18} />
              </button>
            )}
            <button type="submit" className="btn btn-primary btn-full" disabled={saving}>
              {saving ? 'Menyimpan...' : editingTx ? 'Simpan Perubahan' : 'Simpan Pengeluaran'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
