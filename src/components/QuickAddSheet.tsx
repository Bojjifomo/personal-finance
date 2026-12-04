import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type {
  AppSettings,
  CategorizeResult,
  CategoryReport,
  ReceiptScanResult,
  Transaction,
} from '../types';
import {
  formatInputDots,
  formatRp,
  getCurrentTimeHHMM,
  getTodayISO,
  parseDigits,
} from '../utils/format';
import { IconCamera, IconClose, IconFlame, IconTrash, IconWand } from './Icons';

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
    secondary_category_id: number | null;
    secondary_amount: number;
    receipt_meta: Record<string, unknown> | string | null;
    amount: number;
    account: string;
    is_impulsive: boolean;
    impulse_trigger: string | null;
    note: string | null;
  }) => Promise<void>;
  onDelete?: (id: number) => Promise<void>;
}

const PRESET_AMOUNTS = [15000, 25000, 50000, 100000, 250000];

/** Compress iPhone camera/screenshot image client-side so upload over 4G/5G to Mac mini stays ~150KB */
async function compressImageToBase64(file: File): Promise<{ imageBase64: string; mimeType: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Format gambar tidak didukung.'));
    el.src = dataUrl;
  });

  const maxDim = 1280;
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { imageBase64: dataUrl, mimeType: file.type || 'image/jpeg' };
  ctx.drawImage(img, 0, 0, width, height);
  const compressed = canvas.toDataURL('image/jpeg', 0.84);
  return { imageBase64: compressed, mimeType: 'image/jpeg' };
}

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
  const [dualMode, setDualMode] = useState(false);
  const [secondaryCategoryId, setSecondaryCategoryId] = useState<number | null>(null);
  const [splitBudget, setSplitBudget] = useState(false);
  const [secondaryAmountStr, setSecondaryAmountStr] = useState('');

  const [description, setDescription] = useState('');
  const [date, setDate] = useState(getTodayISO());
  const [time, setTime] = useState(getCurrentTimeHHMM());
  const [account, setAccount] = useState(settings.accounts[0] || 'BCA');
  const [isImpulsive, setIsImpulsive] = useState(false);
  const [trigger, setTrigger] = useState<string>('');
  const [note, setNote] = useState('');

  // Receipt scanner & live description analyzer state
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ReceiptScanResult | null>(null);
  const [receiptMeta, setReceiptMeta] = useState<Record<string, unknown> | string | null>(null);
  const [suggestion, setSuggestion] = useState<CategorizeResult | null>(null);
  const [userPickedCategory, setUserPickedCategory] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    setScanResult(null);
    setSuggestion(null);
    if (editingTx) {
      setAmountStr(formatInputDots(String(editingTx.amount)));
      setCategoryId(editingTx.category_id);
      const hasSec = Boolean(editingTx.secondary_category_id);
      setDualMode(hasSec);
      setSecondaryCategoryId(editingTx.secondary_category_id || null);
      const secAmt = Number(editingTx.secondary_amount) || 0;
      setSplitBudget(hasSec && secAmt > 0);
      setSecondaryAmountStr(secAmt > 0 ? formatInputDots(String(secAmt)) : '');
      setDescription(editingTx.description);
      setDate(editingTx.date);
      setTime(editingTx.time || '12:00');
      setAccount(editingTx.account || settings.accounts[0] || 'BCA');
      setIsImpulsive(editingTx.is_impulsive === 1);
      setTrigger(editingTx.impulse_trigger || '');
      setNote(editingTx.note || '');
      setReceiptMeta(editingTx.receipt_meta || null);
      setUserPickedCategory(true);
    } else {
      setAmountStr('');
      setCategoryId(defaultCategoryId || categories[0]?.id || 0);
      setDualMode(false);
      setSecondaryCategoryId(null);
      setSplitBudget(false);
      setSecondaryAmountStr('');
      setDescription('');
      setDate(getTodayISO());
      setTime(getCurrentTimeHHMM());
      setAccount(settings.accounts[0] || 'BCA');
      setIsImpulsive(false);
      setTrigger('');
      setNote('');
      setReceiptMeta(null);
      setUserPickedCategory(false);
    }
  }, [open, editingTx, defaultCategoryId, categories, settings.accounts]);

  const numericAmount = parseDigits(amountStr);
  const numericSecAmount =
    dualMode && secondaryCategoryId && splitBudget
      ? Math.min(parseDigits(secondaryAmountStr), Math.max(0, numericAmount - 1))
      : 0;
  const primaryEffectiveAmount = Math.max(0, numericAmount - numericSecAmount);

  // Real-time debounced description -> category analyzer
  useEffect(() => {
    if (!open) return;
    const trimmed = description.trim();
    if (trimmed.length < 3) {
      setSuggestion(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .categorizeDescription({ description: trimmed, amount: numericAmount, time })
        .then((res) => {
          if (cancelled) return;
          if (res.primary && res.confidence >= 55) {
            setSuggestion(res);
          } else {
            setSuggestion(null);
          }
        })
        .catch(() => {
          if (!cancelled) setSuggestion(null);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, description, numericAmount, time]);

  const selectedCat = useMemo(
    () => categories.find((c) => c.id === categoryId) || categories[0],
    [categories, categoryId]
  );

  const selectedSecCat = useMemo(
    () => (secondaryCategoryId ? categories.find((c) => c.id === secondaryCategoryId) || null : null),
    [categories, secondaryCategoryId]
  );

  // Live boundary impact preview BEFORE saving!
  const impact = useMemo(() => {
    if (!selectedCat || primaryEffectiveAmount <= 0) return null;
    const baseSpent =
      editingTx && editingTx.category_id === selectedCat.id
        ? Math.max(0, selectedCat.spent - (editingTx.amount - (editingTx.secondary_amount || 0)))
        : selectedCat.spent;
    const projectedSpent = baseSpent + primaryEffectiveAmount;
    const projectedRemaining = selectedCat.allocated - projectedSpent;
    const projectedPct = selectedCat.allocated > 0 ? Math.round((projectedSpent / selectedCat.allocated) * 100) : 100;
    const level = projectedPct >= 100 ? 'over' : projectedPct >= 70 ? 'warning' : 'safe';
    return { projectedPct, projectedRemaining, level };
  }, [selectedCat, primaryEffectiveAmount, editingTx]);

  if (!open) return null;

  const handleCategoryClick = (clickedId: number) => {
    setUserPickedCategory(true);
    if (!dualMode) {
      setCategoryId(clickedId);
      setSecondaryCategoryId(null);
      setSplitBudget(false);
      return;
    }
    // Dual mode (max 2 categories)
    if (clickedId === categoryId) {
      // Promote secondary to primary if secondary exists
      if (secondaryCategoryId) {
        setCategoryId(secondaryCategoryId);
        setSecondaryCategoryId(null);
        setSplitBudget(false);
      }
      return;
    }
    if (clickedId === secondaryCategoryId) {
      setSecondaryCategoryId(null);
      setSplitBudget(false);
      return;
    }
    if (!categoryId) {
      setCategoryId(clickedId);
    } else {
      setSecondaryCategoryId(clickedId);
    }
  };

  const applySuggestion = () => {
    if (!suggestion?.primary) return;
    setCategoryId(suggestion.primary.categoryId);
    if (suggestion.secondary) {
      setDualMode(true);
      setSecondaryCategoryId(suggestion.secondary.categoryId);
    } else {
      setSecondaryCategoryId(null);
      setSplitBudget(false);
    }
    if (suggestion.suggestImpulsive) {
      setIsImpulsive(true);
      if (suggestion.suggestedTrigger) setTrigger(suggestion.suggestedTrigger);
    }
    if (suggestion.suggestedAccount && settings.accounts.includes(suggestion.suggestedAccount)) {
      setAccount(suggestion.suggestedAccount);
    }
    setUserPickedCategory(true);
  };

  const handleScanFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanning(true);
    setError('');
    setScanResult(null);
    try {
      const { imageBase64, mimeType } = await compressImageToBase64(file);
      const res = await api.scanReceipt({ imageBase64, mimeType });
      setScanResult(res);
      if (res.amount > 0) setAmountStr(formatInputDots(String(res.amount)));
      if (res.description) setDescription(res.description);
      if (res.date) setDate(res.date);
      if (res.time) setTime(res.time);
      if (res.account && settings.accounts.includes(res.account)) setAccount(res.account);
      if (res.primary_category_id) setCategoryId(res.primary_category_id);
      if (res.secondary_category_id && res.secondary_category_id !== res.primary_category_id) {
        setDualMode(true);
        setSecondaryCategoryId(res.secondary_category_id);
        if (res.secondary_amount > 0 && res.amount > res.secondary_amount) {
          setSplitBudget(true);
          setSecondaryAmountStr(formatInputDots(String(res.secondary_amount)));
        }
      } else {
        setSecondaryCategoryId(null);
        setSplitBudget(false);
      }
      setIsImpulsive(Boolean(res.is_impulsive));
      setTrigger(res.impulse_trigger || '');
      setReceiptMeta({
        engine: res.engine,
        merchant: res.merchant,
        items: res.items,
        scannedAt: new Date().toISOString(),
      });
      setUserPickedCategory(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memindai struk.');
    } finally {
      setScanning(false);
      e.target.value = '';
    }
  };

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
        secondary_category_id: dualMode && secondaryCategoryId && secondaryCategoryId !== categoryId ? secondaryCategoryId : null,
        secondary_amount: numericSecAmount,
        receipt_meta: receiptMeta,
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

  const showSuggestionBar =
    suggestion?.primary &&
    (suggestion.primary.categoryId !== categoryId ||
      (suggestion.secondary && suggestion.secondary.categoryId !== secondaryCategoryId) ||
      !userPickedCategory);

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
          {/* Receipt / QRIS Photo Scanner Strip */}
          {!editingTx && (
            <div>
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={handleScanFile}
              />
              <input
                ref={galleryRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleScanFile}
              />
              <div className="scan-strip">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <IconCamera size={16} /> Scan Struk / Screenshot QRIS
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    Otomatis baca nominal, merchant, dan pos kategori
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    disabled={scanning}
                    onClick={() => cameraRef.current?.click()}
                  >
                    {scanning ? 'Scan...' : 'Foto'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={scanning}
                    onClick={() => galleryRef.current?.click()}
                  >
                    Galeri
                  </button>
                </div>
              </div>

              {scanResult && (
                <div className="scan-result-box" style={{ marginTop: 8 }}>
                  <div style={{ fontWeight: 800 }}>
                    ✓ Terbaca via {scanResult.engine}
                  </div>
                  <div>{scanResult.reasoning}</div>
                  {scanResult.items.length > 0 && (
                    <div style={{ fontSize: 11.5, opacity: 0.85, marginTop: 2 }}>
                      Item: {scanResult.items.join(', ')}
                    </div>
                  )}
                  {scanResult.fallbackNotice && (
                    <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 3 }}>
                      {scanResult.fallbackNotice}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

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
                {selectedSecCat && (
                  <span style={{ fontWeight: 600 }}>
                    {' '}
                    + {selectedSecCat.name}
                    {numericSecAmount > 0 ? ` (${formatRp(numericSecAmount, true)})` : ' (Tag)'}
                  </span>
                )}
              </span>
              <span className="num">
                {impact.projectedRemaining >= 0
                  ? `Sisa ${formatRp(impact.projectedRemaining, true)}`
                  : `Over ${formatRp(Math.abs(impact.projectedRemaining), true)}`}
              </span>
            </div>
          )}

          {/* Description + Real-Time Auto-Category Suggestion */}
          <div className="field">
            <label className="field-label" htmlFor="tx-desc">
              Keterangan (otomatis analisa kategori)
            </label>
            <input
              id="tx-desc"
              type="text"
              className="input"
              placeholder="Contoh: Es kopi kenangan & makan siang, Bensin Pertamax, GoFood..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />

            {showSuggestionBar && suggestion?.primary && (
              <div className="suggest-bar">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 750, color: 'var(--brand-ink)', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <IconWand size={14} />
                    <span>
                      Saran: <strong>{suggestion.primary.categoryName}</strong>
                      {suggestion.secondary ? ` + ${suggestion.secondary.categoryName}` : ''}
                    </span>
                    <span className="num" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                      ({suggestion.confidence}%)
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
                    {suggestion.reasons.join(' · ')}
                    {suggestion.suggestImpulsive ? ` · Hint: Impulsif (${suggestion.suggestedTrigger})` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ minHeight: 32, padding: '0 12px', fontSize: 12, flexShrink: 0 }}
                  onClick={applySuggestion}
                >
                  Terapkan
                </button>
              </div>
            )}
          </div>

          {/* Pos / Category Picker Grid (1 Pos or 2 Pos Dual Selection) */}
          <div className="field">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label className="field-label">
                Pos Pengeluaran {dualMode ? '(Pilih maks 2 pos)' : ''}
              </label>
              <button
                type="button"
                className={`chip ${dualMode ? 'active-brand' : ''}`}
                style={{ minHeight: 28, padding: '0 10px', fontSize: 11.5 }}
                onClick={() => {
                  const next = !dualMode;
                  setDualMode(next);
                  if (!next) {
                    setSecondaryCategoryId(null);
                    setSplitBudget(false);
                  }
                }}
              >
                {dualMode ? '✓ 2 Pilihan Kategori Aktif' : '+ 2 Pilihan Kategori'}
              </button>
            </div>

            <div className="pos-grid">
              {categories.map((cat) => {
                const isPrimary = categoryId === cat.id;
                const isSecondary = dualMode && secondaryCategoryId === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`pos-pick ${isPrimary ? 'selected' : isSecondary ? 'selected-secondary' : ''}`}
                    onClick={() => handleCategoryClick(cat.id)}
                  >
                    {dualMode && isPrimary && <span className="pos-pick-rank">1 Utama</span>}
                    {dualMode && isSecondary && <span className="pos-pick-rank secondary">2 Kedua</span>}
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
                );
              })}
            </div>

            {/* Dual-Category Mode Options: Dual-Tag vs Split Budget */}
            {dualMode && selectedCat && selectedSecCat && (
              <div className="dual-split-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 750 }}>
                    Mode 2 Pos: {selectedCat.name} + {selectedSecCat.name}
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={`seg-btn ${!splitBudget ? 'active' : ''}`}
                    style={{ minHeight: 34, fontSize: 12.5 }}
                    onClick={() => {
                      setSplitBudget(false);
                      setSecondaryAmountStr('');
                    }}
                  >
                    Tag ke-2 (100% di Pos 1)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${splitBudget ? 'active' : ''}`}
                    style={{ minHeight: 34, fontSize: 12.5 }}
                    onClick={() => {
                      setSplitBudget(true);
                      if (!parseDigits(secondaryAmountStr) && numericAmount >= 2000) {
                        setSecondaryAmountStr(formatInputDots(String(Math.round(numericAmount / 2))));
                      }
                    }}
                  >
                    Bagi Nominal (Split)
                  </button>
                </div>

                {splitBudget && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 130, fontSize: 12, color: 'var(--ink-2)' }}>
                      {selectedCat.name}: <strong className="num">{formatRp(primaryEffectiveAmount)}</strong>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 12, color: 'var(--wants)', fontWeight: 700 }}>
                        {selectedSecCat.name} Rp
                      </span>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="input num"
                        style={{ width: 112, minHeight: 34, padding: '5px 8px', textAlign: 'right', fontWeight: 700 }}
                        value={secondaryAmountStr}
                        onChange={(e) => setSecondaryAmountStr(formatInputDots(e.target.value))}
                      />
                    </div>
                    {numericAmount >= 2000 && (
                      <button
                        type="button"
                        className="chip"
                        style={{ minHeight: 30, fontSize: 11.5 }}
                        onClick={() => setSecondaryAmountStr(formatInputDots(String(Math.round(numericAmount / 2))))}
                      >
                        50/50
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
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
            <button type="submit" className="btn btn-primary btn-full" disabled={saving || scanning}>
              {saving ? 'Menyimpan...' : editingTx ? 'Simpan Perubahan' : 'Simpan Pengeluaran'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
