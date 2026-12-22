import React, { useCallback, useEffect, useRef, useState } from 'react';
import { statements } from '../api';
import type {
  BankImport, CategoryReport, Decision, ReviewGroup, StatementLane, StatementItem, StatementCounts,
} from '../types';
import { formatRp } from '../utils/format';
import { StatementGroupCard } from './StatementGroupCard';
import { StatementReviewItem } from './StatementReviewItem';
import { StatementUpload } from './StatementUpload';

const lanes: Record<StatementLane, string> = {
  needs_review: 'Revised', auto_ready: 'Siap', ignored: 'Diabaikan', committed: 'Tercatat',
};

type Drafts = Record<number, Decision>;
const DRAFT_KEY = 'saku_review_drafts';

// Drafts hold row ids and choices only, never merchant names or amounts. They
// survive a tab change and are dropped when the app session ends.
function readDrafts(): Drafts {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}');
  } catch {
    return {};
  }
}
function storeDrafts(drafts: Drafts) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  } catch {
    // Drafts still work in memory when storage is unavailable.
  }
}
// Ignore drafts for rows that were changed or settled elsewhere.
const current = (drafts: Drafts, items: StatementItem[]): Drafts =>
  Object.fromEntries(items.flatMap((i) => (drafts[i.id]?.version === i.version ? [[i.id, drafts[i.id]]] : [])));

interface Props {
  categories: CategoryReport[];
  triggers: string[];
  onUpdated: (message: string) => void;
  onLocked: () => void;
}

export function StatementsView({ categories, triggers, onUpdated, onLocked }: Props) {
  const [lane, setLane] = useState<StatementLane>('needs_review');
  const [queue, setQueue] = useState<{ lane: StatementLane; items: StatementItem[]; groups: ReviewGroup[]; counts: StatementCounts }>();
  const [imports, setImports] = useState<BankImport[]>([]);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Record<number, number>>({});
  const [drafts, setDrafts] = useState<Drafts>(readDrafts);
  const [history, setHistory] = useState<Drafts[]>([]);
  const [cursor, setCursor] = useState(-1);
  const [expanded, setExpanded] = useState('');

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
        const [result, past] = await Promise.all([
          lane === 'needs_review' ? statements.groups() : statements.list(lane), statements.imports(),
        ]);
        if (!active || seq !== latest) return;
        const groups = 'groups' in result ? result.groups : [];
        const items = 'groups' in result ? groups.flatMap((g) => g.items) : result.items;
        setQueue({ counts: result.counts, lane, groups, items });
        setImports(past.imports);
      } catch (err) {
        if (active) onError(err);
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [lane, revision, onError]);

  const refresh = (message: string) => {
    setError('');
    setRevision((prev) => prev + 1);
    onUpdated(message);
  };
  const items = queue?.lane === lane ? queue.items : [];
  const groups = queue?.lane === lane ? queue.groups : [];
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const reviewing = lane === 'needs_review' && items.length > 0;

  const live = reviewing ? current(drafts, items) : {};
  const decided = Object.values(live);
  const approvals = decided.filter((d) => d.action !== 'ignore').length;
  const remaining = items.filter((i) => !live[i.id]);
  const change = (next: Drafts) => {
    setDrafts(next);
    storeDrafts(next);
  };
  const decide = (decisions: Decision[]) => {
    setError('');
    setHint('');
    setHistory((prev) => [...prev, live]);
    change({ ...live, ...Object.fromEntries(decisions.map((d) => [d.id, d])) });
  };
  const reopen = (ids: number[]) => {
    setHistory((prev) => [...prev, live]);
    change(Object.fromEntries(Object.entries(live).filter(([id]) => !ids.includes(Number(id)))));
  };
  const undo = () => {
    if (!history.length) return;
    change(history[history.length - 1]);
    setHistory((prev) => prev.slice(0, -1));
  };

  const commit = async () => {
    setBusy(true);
    try {
      const result = await statements.commit(decided);
      change({});
      setHistory([]);
      setCursor(-1);
      setExpanded('');
      refresh([
        result.committed && `${result.committed} transaksi tercatat`, result.ignored && `${result.ignored} diabaikan`,
      ].filter(Boolean).join(', ') + '.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    setBusy(true);
    try {
      const result = await statements.commit(items.map(({ id, version }) => ({ id, version })), true);
      refresh(`${result.committed} transaksi tercatat.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  // Desktop shortcuts act on drafts only. None of them can record a transaction.
  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (!reviewing || busy || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.isComposing ||
        target.closest?.('input, textarea, select, [contenteditable=true], [role=dialog]') ||
        document.querySelector('.sheet-backdrop')) return;
    const key = event.key.toLowerCase();
    const isOpen = (g: ReviewGroup) => g.items.some((i) => !live[i.id]);
    if (key === 'j' || key === 'k') {
      event.preventDefault();
      setHint('');
      setCursor((prev) => Math.min(groups.length - 1, Math.max(0, prev + (key === 'j' ? 1 : -1))));
      return;
    }
    if (key === 'u') return undo();
    const at = cursor >= 0 && cursor < groups.length ? cursor : groups.findIndex(isOpen);
    const group = groups[at];
    if (!group || !isOpen(group)) return;
    const open = group.items.filter((i) => !live[i.id]);
    const settle = (decisions: Decision[]) => {
      decide(decisions);
      const next = groups.findIndex((g, i) => i > at && isOpen(g));
      setCursor(next < 0 ? groups.findIndex((g, i) => i !== at && isOpen(g)) : next);
    };
    const ref = open.map(({ id, version }) => ({ id, version }));
    const pick = /^[1-4]$/.test(key) ? group.category_ids[Number(key) - 1] : key === 'a' ? group.suggested_category_id : undefined;
    if (key === 's') {
      event.preventDefault();
      setCursor(at);
      setExpanded(group.key);
      requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('.review-group[data-active] select')?.focus());
    } else if (key === 'i' || pick !== undefined) {
      setCursor(at);
      if (open.some((i) => i.reasons.includes('possible_duplicate'))) {
        setExpanded(group.key);
        setHint('Periksa kemungkinan duplikat terlebih dahulu.');
      } else if (key === 'i') settle(ref.map((r) => ({ ...r, action: 'ignore' })));
      else if (pick) settle(ref.map((r) => ({ ...r, action: 'approve', category_id: pick })));
      else setHint('Belum ada saran untuk merchant ini. Tekan 1–4 untuk memilih pos.');
    }
  };
  const keyHandler = useRef(onKey);
  keyHandler.current = onKey;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  const upload = (
    <StatementUpload key="upload" imports={imports} onError={onError} onImported={(message) => {
      setLane('needs_review');
      setEditing({});
      refresh(message);
    }} />
  );
  const review = (
    <div key="queue" className="stack-16">
      <div className="stack-12">
        <h2 className="section-title">Antrean · Semua bulan</h2>
        <div className="statement-lanes">
          {(Object.keys(lanes) as StatementLane[]).map((key) => (
            <button key={key} className="btn" aria-pressed={key === lane} onClick={() => {
              setLane(key);
              setEditing({});
              setError('');
              setHint('');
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
      {reviewing ? <>
        <div className="review-keys section-meta">
          <kbd>J</kbd><kbd>K</kbd> pindah <kbd>1</kbd>–<kbd>4</kbd> pilih pos <kbd>A</kbd> pakai saran <kbd>S</kbd> bagi <kbd>I</kbd> abaikan <kbd>U</kbd> urungkan
        </div>
        {groups.map((group, index) => (
          <StatementGroupCard key={group.key} group={group} open={group.items.filter((i) => !live[i.id])}
            drafts={group.items.flatMap((i) => live[i.id] ?? [])} categories={categories} triggers={triggers}
            active={index === cursor} expanded={expanded === group.key}
            onExpand={(open) => { setExpanded(open ? group.key : ''); setCursor(index); }}
            onDecide={decide} onReopen={reopen} onError={onError} />
        ))}
        <div className="card review-bar">
          <div className="statement-row">
            <strong role="status">{decided.length}/{items.length} selesai · sisa {formatRp(remaining.reduce((sum, i) => sum + i.amount, 0), true)}</strong>
            {hint && <span className="section-meta" role="status">{hint}</span>}
          </div>
          <progress max={items.length} value={decided.length} aria-label="Progres pemeriksaan" />
          <div className="statement-line">
            <button className="btn btn-secondary" disabled={busy || !history.length} onClick={undo}>Urungkan</button>
            <button className="btn btn-primary" disabled={busy || !decided.length} onClick={commit}>
              {approvals || !decided.length ? `Catat ${approvals} transaksi` : `Abaikan ${decided.length} transaksi`}
            </button>
          </div>
        </div>
      </> : items.map((item) => (
        <StatementReviewItem key={item.id + '-' + item.version} item={item} categories={categories}
          triggers={triggers} onError={onError} onUpdate={refresh} onDirty={(id) => setEditing(prev => ({ ...prev, [id]: item.version }))} />
      ))}
    </div>
  );
  // Work first: the upload card moves below while rows are waiting. Keys keep its state.
  const uploadFirst = !reviewing || imports.some((i) => i.status === 'needs_password' || i.status === 'needs_period');
  return <div className="statements stack-16">{uploadFirst ? [upload, review] : [review, upload]}</div>;
}
