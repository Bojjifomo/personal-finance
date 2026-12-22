import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { BudgetChange, CashflowLabData, FlowKey } from '../types';
import { formatRp } from '../utils/format';

const flowLabels: Record<FlowKey, [string, string]> = {
  impulsive: ['Impulsif', '#C2410C'],
  fixed: ['Tagihan tetap', '#3B6FB5'],
  needs: ['Kebutuhan', '#0F8A6E'],
  wants: ['Keinginan', '#D99A06'],
};
const STEP = 10_000;

interface Props {
  lab: CashflowLabData;
  onUpdated: (message: string) => void;
}

export function CashflowLab({ lab, onUpdated }: Props) {
  return <>
    <Waterfall lab={lab} />
    <Rebalancer key={lab.rebalancer.targetMonth} lab={lab} onUpdated={onUpdated} />
  </>;
}

/** One rupiah scale for every row. Bars use percentages, so labels never shrink with the chart. */
function Bar({ from, to, scale, color, limit }: { from: number; to: number; scale: number; color: string; limit: number }) {
  const x = (value: number) => `${Math.max(0, Math.min(100, (value / scale) * 100))}%`;
  const width = to > from ? `${Math.max(0.6, ((to - from) / scale) * 100)}%` : '0';
  return (
    <svg className="flow-bar" width="100%" height="18" aria-hidden="true">
      <rect x="0" y="8" width="100%" height="2" fill="#EFECE4" />
      <rect x={x(from)} y="2" width={width} height="14" rx="3" fill={color} />
      <line x1={x(limit)} x2={x(limit)} y1="0" y2="18" stroke="#18181B" strokeWidth="1.5" strokeDasharray="3 2" />
    </svg>
  );
}

function Waterfall({ lab: { waterfall: flow, pace, isCurrentMonth, monthLabel } }: { lab: CashflowLabData }) {
  const scale = Math.max(1, flow.budgetIdr, flow.spentIdr);
  const over = flow.remainingIdr < 0;
  let running = 0;
  const steps = flow.steps.map((step) => {
    const from = running;
    running += step.amountIdr;
    return { ...step, from, to: running };
  });
  const row = (label: string, amount: number, from: number, to: number, color: string, detail?: string) => (
    <li key={label} title={`${label}: ${formatRp(amount)}`}>
      <div className="flow-label"><span><i style={{ background: color }} />{label}{detail && <small>{detail}</small>}</span><strong className="num">{formatRp(amount)}</strong></div>
      <Bar from={from} to={to} scale={scale} color={color} limit={flow.budgetIdr} />
    </li>
  );
  return (
    <section className="card stack-12 lab-flow">
      <div>
        <h2 className="section-title">Arus kas {monthLabel}</h2>
        <div className="section-meta">Setiap rupiah masuk satu kelompok saja. Garis putus-putus adalah budget.</div>
      </div>
      {flow.txCount === 0 ? <p className="lab-note">Belum ada pengeluaran di bulan ini.</p> : <>
        <ul className="flow-list">
          {row('Budget', flow.budgetIdr, 0, flow.budgetIdr, '#A8A29A')}
          {steps.map((s) => row(flowLabels[s.key][0], s.amountIdr, s.from, s.to, flowLabels[s.key][1],
            flow.spentIdr ? `${Math.round((s.amountIdr / flow.spentIdr) * 100)}%` : undefined))}
          {over ? row('Lewat budget', -flow.remainingIdr, flow.budgetIdr, flow.spentIdr, '#BE123C')
            : row('Sisa budget', flow.remainingIdr, flow.spentIdr, flow.budgetIdr, '#0F5C4D')}
        </ul>
        <details className="lab-details">
          <summary>Rincian Needs dan Wants</summary>
          <table className="lab-table">
            <thead><tr><th>Kelompok</th><th>Needs</th><th>Wants</th></tr></thead>
            <tbody>
              {flow.steps.map((s) => (
                <tr key={s.key}><th>{flowLabels[s.key][0]}</th><td className="num">{formatRp(s.needsIdr)}</td><td className="num">{formatRp(s.wantsIdr)}</td></tr>
              ))}
              <tr><th>Total</th><td className="num">{formatRp(flow.needsIdr)}</td><td className="num">{formatRp(flow.wantsIdr)}</td></tr>
            </tbody>
          </table>
        </details>
      </>}
      {isCurrentMonth && (
        <p className="lab-note">
          {pace.projectedIdr === null
            ? `Belum cukup data untuk proyeksi. Mulai tersedia tanggal ${pace.startDay}, setelah ada pengeluaran.`
            : <>Proyeksi akhir bulan <strong className="num">{formatRp(pace.projectedIdr)}</strong>, {pace.remainingIdr! < 0
              ? <>lewat budget <strong className="num">{formatRp(-pace.remainingIdr!)}</strong>.</>
              : <>sisa budget <strong className="num">{formatRp(pace.remainingIdr!)}</strong>.</>}
              {pace.historyMonths > 0 ? ` Memakai pola ${pace.historyMonths} bulan terakhir.` : ' Hanya dari laju bulan ini.'}</>}
        </p>
      )}
    </section>
  );
}

function Rebalancer({ lab, onUpdated }: Props) {
  const { rebalancer: plan, safe } = lab;
  const [targets, setTargets] = useState<Record<number, number>>({});
  const [confirming, setConfirming] = useState(false);
  const [undo, setUndo] = useState<BudgetChange[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const changes = plan.categories.flatMap((c) => {
    const target = targets[c.categoryId];
    return target === undefined || target >= c.baselineIdr ? [] : [{ ...c, target }];
  });
  const monthly = changes.reduce((sum, c) => sum + c.baselineIdr - c.target, 0);
  // Keeping the savings means spending less each day, so the allowance goes down.
  const daily = safe && Math.max(0, Math.floor(safe.perDayIdr - monthly / plan.daysInMonth));

  const send = async (allocations: BudgetChange[], message: string) => {
    setBusy(true);
    setError('');
    try {
      const { previous } = await api.applyNextBudgets(plan.targetMonth, allocations);
      onUpdated(message);
      setTargets({});
      return previous;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Budget gagal disimpan.');
      onUpdated('Budget tidak berubah.');
      return null;
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const apply = async () => {
    const previous = await send(changes.map((c) => ({ categoryId: c.categoryId, allocated: c.target, expected: c.nextBudgetIdr })),
      `Budget ${plan.targetLabel} diperbarui.`);
    if (previous) setUndo(previous.map((p) => ({ ...p, expected: changes.find((c) => c.categoryId === p.categoryId)!.target })));
  };
  const revert = async () => {
    if (await send(undo, `Budget ${plan.targetLabel} dikembalikan.`)) setUndo([]);
  };

  return (
    <section className="card stack-12 lab-plan">
      <div>
        <h2 className="section-title">Simulasi hemat</h2>
        <div className="section-meta">
          {plan.source === 'history' ? `Dibanding pengeluaran nyata, median ${plan.months} bulan terakhir.`
            : plan.source === 'pace' ? 'Dibanding laju bulan ini. Perkiraan masih kasar.'
              : 'Belum cukup data. Perlu satu bulan penuh atau 7 hari di bulan ini.'}
        </div>
      </div>
      {plan.source !== 'insufficient' && !plan.categories.length && <p className="lab-note">Belum ada pengeluaran keinginan untuk disimulasikan.</p>}
      {plan.categories.map((c) => {
        const target = targets[c.categoryId] ?? c.baselineIdr;
        const max = Math.ceil(c.baselineIdr / STEP) * STEP;
        return (
          <label key={c.categoryId} className="plan-row">
            <span className="flow-label">
              <span><i style={{ background: c.color }} />{c.name}</span>
              <strong className="num">{formatRp(target)}{target < c.baselineIdr && <small>dari {formatRp(c.baselineIdr, true)}</small>}</strong>
            </span>
            <input type="range" min={0} max={max} step={STEP} value={target >= c.baselineIdr ? max : target}
              aria-label={`Target ${c.name}`} aria-valuetext={formatRp(target)}
              onChange={(e) => {
                const value = Number(e.target.value);
                setTargets((prev) => ({ ...prev, [c.categoryId]: Math.min(value, c.baselineIdr) }));
              }} />
          </label>
        );
      })}
      {plan.categories.length > 0 && <>
        <dl className="lab-totals" aria-live="polite">
          <div><dt>Hemat per bulan</dt><dd className="num plan-monthly">{formatRp(monthly)}</dd></div>
          <div><dt>Hemat per tahun</dt><dd className="num">{formatRp(monthly * 12)}</dd></div>
          {safe && <div><dt>Batas aman per hari bila mulai sekarang</dt>
            <dd className="num plan-daily">{formatRp(daily!)}{monthly > 0 && <small>dari {formatRp(safe.perDayIdr, true)}</small>}</dd></div>}
        </dl>
        <button className="btn btn-primary" disabled={!changes.length || busy} onClick={() => setConfirming(true)}>Terapkan ke Budget Bulan Depan</button>
      </>}
      {undo.length > 0 && (
        <div className="statement-row lab-note">
          <span>Budget {plan.targetLabel} sudah diperbarui.</span>
          <button className="btn btn-soft" disabled={busy} onClick={revert}>Urungkan</button>
        </div>
      )}
      {error && <div className="offline-banner" role="alert">{error}</div>}
      {confirming && (
        <Confirm title={`Ubah budget ${plan.targetLabel}?`} busy={busy} onCancel={() => setConfirming(false)} onConfirm={apply}>
          <ul className="lab-checks">
            {changes.map((c) => (
              <li key={c.categoryId}><span><strong>{c.name}</strong>
                <span className="section-meta num">{formatRp(c.nextBudgetIdr)} → {formatRp(c.target)}</span></span></li>
            ))}
          </ul>
          <p className="lab-note">Budget bulan ini dan pos lain tidak berubah. Potensi hemat {formatRp(monthly)} per bulan.</p>
        </Confirm>
      )}
    </section>
  );
}

function Confirm({ title, busy, children, onCancel, onConfirm }: {
  title: string; busy: boolean; children: React.ReactNode; onCancel: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // A native modal traps focus, closes on Escape and returns focus afterwards.
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="lab-dialog" aria-label={title} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <div className="stack-12">
        <h2 className="section-title">{title}</h2>
        {children}
        <div className="statement-line">
          <button className="btn btn-secondary" disabled={busy} onClick={onCancel}>Batal</button>
          <button className="btn btn-primary" disabled={busy} onClick={onConfirm}>Terapkan</button>
        </div>
      </div>
    </dialog>
  );
}
