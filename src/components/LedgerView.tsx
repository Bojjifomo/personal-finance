import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { CategoryReport, Transaction } from '../types';
import { formatDateHeading, formatRp } from '../utils/format';
import { CategoryIcon, IconDownload, IconFlame, IconSearch, IconUpload } from './Icons';

interface LedgerViewProps {
  monthKey: string;
  monthLabel: string;
  categories: CategoryReport[];
  initialCategoryId?: number | null;
  refreshSignal: number;
  onEditTx: (tx: Transaction) => void;
  onImported: (msg: string) => void;
}

export const LedgerView: React.FC<LedgerViewProps> = ({
  monthKey,
  monthLabel,
  categories,
  initialCategoryId,
  refreshSignal,
  onEditTx,
  onImported,
}) => {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedCat, setSelectedCat] = useState<number | null>(initialCategoryId || null);
  const [impulsiveOnly, setImpulsiveOnly] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialCategoryId !== undefined) {
      setSelectedCat(initialCategoryId);
    }
  }, [initialCategoryId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getTransactions({
        month: monthKey,
        categoryId: selectedCat || undefined,
        impulsive: impulsiveOnly || undefined,
        search: search.trim() || undefined,
      })
      .then((res) => {
        if (active) setTransactions(res.transactions);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [monthKey, selectedCat, impulsiveOnly, search, refreshSignal]);

  const grouped = useMemo(() => {
    const map = new Map<string, { date: string; total: number; items: Transaction[] }>();
    for (const tx of transactions) {
      const entry = map.get(tx.date) || { date: tx.date, total: 0, items: [] };
      entry.total += tx.amount;
      entry.items.push(tx);
      map.set(tx.date, entry);
    }
    return Array.from(map.values());
  }, [transactions]);

  const filteredSum = useMemo(
    () => transactions.reduce((acc, t) => acc + t.amount, 0),
    [transactions]
  );

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      const res = await api.importCsv(text);
      onImported(`Berhasil impor ${res.imported} transaksi dari CSV (${res.skipped} dilewati).`);
    } catch (err) {
      onImported(err instanceof Error ? err.message : 'Gagal impor CSV.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="stack-16">
      {/* Search + CSV Tools */}
      <section className="card card-sm stack-12">
        <div style={{ position: 'relative' }}>
          <span style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-3)', display: 'grid' }}>
            <IconSearch size={17} />
          </span>
          <input
            type="search"
            className="input"
            style={{ paddingLeft: 38 }}
            placeholder={`Cari pengeluaran di ${monthLabel}...`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Filter Chips */}
        <div className="chip-row">
          <button
            type="button"
            className={`chip ${selectedCat === null && !impulsiveOnly ? 'active' : ''}`}
            onClick={() => {
              setSelectedCat(null);
              setImpulsiveOnly(false);
            }}
          >
            Semua
          </button>
          <button
            type="button"
            className={`chip ${impulsiveOnly ? 'active-warn' : ''}`}
            onClick={() => setImpulsiveOnly(!impulsiveOnly)}
          >
            <IconFlame size={14} /> Impulsif
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`chip ${selectedCat === c.id ? 'active-brand' : ''}`}
              onClick={() => setSelectedCat(selectedCat === c.id ? null : c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 4, borderTop: '1px solid var(--border)' }}>
          <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
            <strong>{transactions.length}</strong> transaksi · Total{' '}
            <strong className="num">{formatRp(filteredSum)}</strong>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: 'none' }}
              onChange={handleImportFile}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => fileRef.current?.click()}
            >
              <IconUpload size={15} /> Impor CSV
            </button>
            <a
              href={`/api/export/csv?month=${encodeURIComponent(monthKey)}`}
              className="btn btn-secondary btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <IconDownload size={15} /> Ekspor
            </a>
          </div>
        </div>
      </section>

      {/* Grouped Transaction List */}
      {loading ? (
        <div className="card empty-card" style={{ color: 'var(--ink-3)' }}>
          Memuat transaksi...
        </div>
      ) : grouped.length === 0 ? (
        <div className="card empty-card">
          <div style={{ fontWeight: 750, marginBottom: 4 }}>Tidak ada transaksi ditemukan</div>
          <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
            Tekan tombol + di bawah untuk mencatat pengeluaran baru atau ubah filter pencarian.
          </div>
        </div>
      ) : (
        <div className="stack-16">
          {grouped.map((g) => (
            <div key={g.date}>
              <div className="tx-group-head">
                <span>{formatDateHeading(g.date)}</span>
                <span className="num">-{formatRp(g.total)}</span>
              </div>
              <div className="tx-list-card">
                {g.items.map((tx) => (
                  <button key={tx.id} type="button" className="tx-row" onClick={() => onEditTx(tx)}>
                    <div className="pos-badge" style={{ width: 36, height: 36, borderRadius: 11, background: tx.category_color }}>
                      <CategoryIcon name={tx.category_icon} size={16} />
                    </div>
                    <div className="tx-main">
                      <div className="tx-desc">{tx.description}</div>
                      <div className="tx-meta">
                        <span>{tx.category_name}</span>
                        {tx.secondary_category_name && (
                          <span className="cat-pill-mini">
                            + {tx.secondary_category_name}
                            {(tx.secondary_amount || 0) > 0 ? ` (${formatRp(tx.secondary_amount || 0, true)})` : ''}
                          </span>
                        )}
                        <span>·</span>
                        <span>{tx.account}</span>
                        {tx.time && (
                          <>
                            <span>·</span>
                            <span className="num">{tx.time}</span>
                          </>
                        )}
                        {tx.receipt_meta && (
                          <span className="cat-pill-mini" style={{ background: 'var(--brand-soft)', color: 'var(--brand-ink)' }}>
                            Struk
                          </span>
                        )}
                        {tx.is_impulsive === 1 && (
                          <span className="pill pill-wants" style={{ padding: '1px 7px', fontSize: 11 }}>
                            <IconFlame size={11} /> {tx.impulse_trigger || 'Impulsif'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="tx-amount num">-{formatRp(tx.amount)}</div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
