import React, { useEffect, useRef, useState } from 'react';
import type { CategoryReport, Decision, ReviewGroup, StatementItem } from '../types';
import { formatRp } from '../utils/format';
import { StatementReviewItem, reasonLabels } from './StatementReviewItem';

const QUICK_CHIPS = 4;
const SPLITS = [0, 25, 50, 75];

/** The second share of one row. Every row keeps at least Rp 1 in each pos. */
const share = (amount: number, percent: number) =>
  percent ? Math.min(amount - 1, Math.max(1, Math.round((amount * percent) / 100))) : 0;

interface Props {
  group: ReviewGroup;
  /** Rows of this group that have no draft yet. */
  open: StatementItem[];
  drafts: Decision[];
  categories: CategoryReport[];
  triggers: string[];
  active: boolean;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  onDecide: (decisions: Decision[]) => void;
  onReopen: (ids: number[]) => void;
  onError: (error: unknown) => void;
}

export function StatementGroupCard({
  group, open, drafts, categories, triggers, active, expanded, onExpand, onDecide, onReopen, onError,
}: Props) {
  const card = useRef<HTMLElement>(null);
  const [category, setCategory] = useState(group.suggested_category_id);
  const [second, setSecond] = useState<number | null>(null);
  const [percent, setPercent] = useState(0);
  const [impulsive, setImpulsive] = useState(false);
  const [trigger, setTrigger] = useState('');
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    if (active) card.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const byId = new Map(categories.map((c) => [c.id, c]));
  const ranked = group.category_ids.flatMap((id) => byId.get(id) ?? []);
  const names = [...new Set(drafts.map((d) => (d.action === 'ignore' ? 'Bukan living cost' : byId.get(d.category_id!)?.name)))].join(', ');
  const title = group.merchant_key || 'Merchant belum dikenal';
  const single = group.items.length === 1;

  if (!open.length) {
    return (
      <article className="card card-sm review-done" ref={card} data-active={active || undefined}>
        <span className="lab-check ok" aria-hidden="true">✓</span>
        <div><strong>{title}{single ? '' : ` ×${group.items.length}`}</strong><div className="section-meta">{names} · {formatRp(group.total)}</div></div>
        <button className="btn btn-soft" onClick={() => onReopen(group.items.map((i) => i.id))}>Ubah</button>
      </article>
    );
  }

  const total = open.reduce((sum, i) => sum + i.amount, 0);
  const duplicate = open.some((i) => i.reasons.includes('possible_duplicate'));
  const reasons = [...new Set(open.flatMap((i) => i.reasons))];

  const decide = (action: 'approve' | 'ignore', categoryId?: number | null) => onDecide(open.map(({ id, version, amount }, index) => ({
    id, version, action,
    ...(action === 'approve' ? {
      category_id: categoryId!, secondary_category_id: second,
      secondary_amount: second ? share(amount, percent) : 0,
      is_impulsive: impulsive, impulse_trigger: impulsive && trigger ? trigger : null,
    } : {}),
    // One row is enough to teach a rule for the whole merchant.
    remember: remember && index === 0,
  })));

  const chips = (list: CategoryReport[], pick: (id: number) => void) => (
    <div className="chip-wrap">
      {list.map((c, index) => (
        <button key={c.id} type="button" className={`chip ${category === c.id ? 'active-brand' : ''}`}
          aria-pressed={expanded ? category === c.id : undefined} onClick={() => pick(c.id)}>
          {!expanded && <kbd aria-hidden="true">{index + 1}</kbd>}{c.name}
        </button>
      ))}
    </div>
  );

  return (
    <article className="card review-group stack-12" ref={card} data-active={active || undefined}>
      <div className="statement-row">
        <div>
          <h3 className="section-title">{title}{open.length > 1 && <span className="pill pill-neutral">×{open.length}</span>}</h3>
          <div className="section-meta">
            {open.length > 1 ? `${open.at(-1)!.tx_date} – ${open[0].tx_date}` : open[0].tx_date} · {group.account}
          </div>
        </div>
        <strong className="num">{formatRp(total)}</strong>
      </div>
      {reasons.length > 0 && !(single && expanded) && (
        <div className="chip-wrap">{reasons.map((r) => <span key={r} className="pill pill-warn">{reasonLabels[r] || r.replaceAll('_', ' ')}</span>)}</div>
      )}

      {!expanded && !duplicate && <>
        <div className="section-meta">Ketuk pos untuk menyetujui{open.length > 1 ? ` ${open.length} transaksi` : ''}</div>
        {chips(ranked.slice(0, QUICK_CHIPS), (id) => decide('approve', id))}
      </>}
      {!expanded && (
        <div className="statement-line">
          {!duplicate && <button className="btn btn-secondary" onClick={() => decide('ignore')}>Bukan Living Cost</button>}
          <button className="btn btn-soft" aria-expanded={false} onClick={() => onExpand(true)}>
            {duplicate ? 'Periksa duplikat' : 'Pos lain & opsi'}
          </button>
        </div>
      )}

      {expanded && single && (
        <StatementReviewItem item={open[0]} categories={ranked} triggers={triggers} onError={onError}
          onUpdate={() => {}} onDecide={(decision) => onDecide([decision])} />
      )}

      {expanded && !single && <>
        <strong>Pilih pos untuk {open.length} transaksi</strong>
        {chips(ranked, (id) => {
          setCategory(id);
          if (second === id) setSecond(null);
        })}
        <select className="select" aria-label="Pos kedua grup" value={second ?? ''} onChange={(e) => setSecond(Number(e.target.value) || null)}>
          <option value="">Tanpa pos kedua</option>
          {ranked.filter((c) => c.id !== category).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {second && (
          <div className="chip-wrap" role="group" aria-label="Bagian pos kedua">
            {SPLITS.map((value) => (
              <button key={value} type="button" className={`chip ${percent === value ? 'active-brand' : ''}`} aria-pressed={percent === value}
                onClick={() => setPercent(value)}>{value ? `${value}%` : 'Tag saja'}</button>
            ))}
          </div>
        )}
        <label><input type="checkbox" checked={impulsive} onChange={(e) => setImpulsive(e.target.checked)} />Semua impulsif</label>
        {impulsive && (
          <select className="select" aria-label="Pemicu impulsif grup" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
            <option value="">Tanpa pemicu</option>
            {triggers.map((t) => <option key={t}>{t}</option>)}
          </select>
        )}
        <label><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />Ingat untuk impor berikutnya</label>
        <div className="statement-line">
          <button className="btn btn-secondary" onClick={() => decide('ignore')}>Bukan Living Cost</button>
          <button className="btn btn-primary" disabled={!category} onClick={() => decide('approve', category)}>Setujui {open.length}</button>
        </div>
        <details>
          <summary>Atur satu per satu</summary>
          <div className="stack-12">
            {open.map((item) => (
              <details key={item.id} className="review-row">
                <summary>{item.tx_date} · {formatRp(item.amount)}</summary>
                <StatementReviewItem item={item} categories={ranked} triggers={triggers} onError={onError}
                  onUpdate={() => {}} onDecide={(decision) => onDecide([decision])} />
              </details>
            ))}
          </div>
        </details>
      </>}
      {expanded && <button className="btn btn-soft" aria-expanded onClick={() => onExpand(false)}>Tutup opsi</button>}
    </article>
  );
}
