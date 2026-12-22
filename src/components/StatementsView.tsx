import React, { useCallback, useEffect, useState } from 'react';
import { statements } from '../api';
import type { BankImport, CategoryReport, StatementLane, StatementItem, StatementCounts } from '../types';
import { formatRp } from '../utils/format';
import { StatementReviewItem } from './StatementReviewItem';
import { StatementUpload } from './StatementUpload';

const lanes: Record<StatementLane, string> = {
  needs_review: 'Revised', auto_ready: 'Siap', ignored: 'Diabaikan', committed: 'Tercatat',
};

interface Props {
  categories: CategoryReport[];
  triggers: string[];
  onUpdated: (message: string, month?: string) => void;
  onLocked: () => void;
}

export function StatementsView({ categories, triggers, onUpdated, onLocked }: Props) {
  const [lane, setLane] = useState<StatementLane>('needs_review');
  const [queue, setQueue] = useState<{ lane: StatementLane; items: StatementItem[]; counts: StatementCounts }>();
  const [imports, setImports] = useState<BankImport[]>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Record<number, number>>({});

  const onError = useCallback((err: unknown) => {
    if ((err as { status?: number }).status === 401) return onLocked();
    setError(err instanceof Error ? err.message : 'Gagal memuat data.');
    if ((err as { code?: string }).code === 'possible_duplicate') setLane('needs_review');
    if ((err as { status?: number }).status === 409) setRevision((prev) => prev + 1);
  }, [onLocked]);

  useEffect(() => {
    let active = true;
    let latest = 0;
    const load = async () => {
      const seq = ++latest;
      try {
        const [result, history] = await Promise.all([statements.list(lane), statements.imports()]);
        if (!active || seq !== latest) return;
        setQueue({ ...result, lane });
        setImports(history.imports);
      } catch (err) {
        if (active) onError(err);
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [lane, revision, onError]);

  const refresh = (message: string, month?: string) => {
    setError('');
    setRevision((prev) => prev + 1);
    onUpdated(message, month);
  };
  const items = queue?.lane === lane ? queue.items : [];
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const approve = async () => {
    setBusy(true);
    try {
      const result = await statements.commit(items.map(({ id, version }) => ({ id, version })), true);
      refresh(`${result.committed} transaksi tercatat.`, items[0].tx_date.slice(0, 7));
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="statements stack-16">
      <StatementUpload imports={imports} onError={onError} onImported={(message) => {
        setLane('needs_review');
        setEditing({});
        refresh(message);
      }} />
      <div className="stack-12">
        <h2 className="section-title">Antrean · Semua bulan</h2>
        <div className="statement-lanes">
          {(Object.keys(lanes) as StatementLane[]).map((key) => (
            <button key={key} className="btn" aria-pressed={key === lane} onClick={() => {
              setLane(key);
              setEditing({});
              setError('');
            }}>{lanes[key]} ({queue?.counts[key] ?? 0})</button>
          ))}
        </div>
      </div>
      {error && <div className="offline-banner" role="alert">{error}</div>}
      {items.length > 0 && lane === 'auto_ready' && (
        <div className="card statement-row">
          <div>
            <strong>{items.length} transaksi · {formatRp(total)}</strong>
            <div className="section-meta">Keyakinan minimal 80%</div>
          </div>
          <button className="btn btn-primary" disabled={busy || items.some((i) => editing[i.id] === i.version)}
            onClick={approve}>Setujui semua</button>
        </div>
      )}
      {!items.length && !error && (
        <div className="card empty-card">{queue?.lane === lane ? 'Tidak ada transaksi di bagian ini.' : 'Memuat…'}</div>
      )}
      {items.map((item) => (
        <StatementReviewItem key={item.id + '-' + item.version} item={item} categories={categories}
          triggers={triggers} onError={onError} onUpdate={refresh} onDirty={(id) => setEditing(prev => ({ ...prev, [id]: item.version }))} />
      ))}
    </div>
  );
}
