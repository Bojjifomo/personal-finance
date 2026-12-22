import React, { useState } from 'react';
import type { CashflowLabData, MonthlyReport } from '../types';
import { formatDateHeading, formatRp } from '../utils/format';
import { CashflowLab } from './CashflowLab';

interface AnalyticsViewProps {
  report: MonthlyReport;
  lab: CashflowLabData | null;
  onStatements: () => void;
  onUpdated: (message: string) => void;
  onSelectCategory: (categoryId: number) => void;
  onRecategorize?: (txId: number, categoryId: number, asSecondary?: boolean) => Promise<void>;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  report, lab, onSelectCategory, onRecategorize, onStatements, onUpdated,
}) => {
  const { summary, categories, dailySeries, trend, behavior, descriptionInsights } = report;
  const mismatches = descriptionInsights?.mismatchSuggestions ?? [];
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [fixingTxId, setFixingTxId] = useState<number | null>(null);

  // 1. Burn-Down / Pace Curve SVG geometry
  // Draw close to the rendered width so axis labels stay readable on iPhone.
  const W = window.innerWidth < 860 ? 340 : 760;
  const H = 200;
  const padL = 12;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxY = Math.max(
    summary.totalBudget || 1,
    summary.totalSpent || 1,
    ...dailySeries.map((d) => d.cumulativeSpent || 0),
    ...dailySeries.map((d) => d.idealCumulative || 0)
  ) * 1.08;

  const xForDay = (day: number) =>
    padL + ((day - 1) / Math.max(1, dailySeries.length - 1)) * plotW;
  const yForVal = (v: number) => padT + plotH - (v / maxY) * plotH;

  const idealPath = dailySeries
    .map((d, i) => `${i === 0 ? 'M' : 'L'} ${xForDay(d.day).toFixed(1)} ${yForVal(d.idealCumulative).toFixed(1)}`)
    .join(' ');

  const actualPoints = dailySeries.filter((d) => d.cumulativeSpent !== null);
  const actualPath = actualPoints
    .map((d, i) => `${i === 0 ? 'M' : 'L'} ${xForDay(d.day).toFixed(1)} ${yForVal(d.cumulativeSpent || 0).toFixed(1)}`)
    .join(' ');
  const actualArea =
    actualPoints.length > 1
      ? `${actualPath} L ${xForDay(actualPoints[actualPoints.length - 1].day).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xForDay(actualPoints[0].day).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const activeDayPoint =
    selectedDay !== null
      ? dailySeries.find((d) => d.day === selectedDay)
      : actualPoints[actualPoints.length - 1] || dailySeries[0];

  // 2. 6-Month Trend geometry
  const maxTrend = Math.max(1, ...trend.map((t) => Math.max(t.budgeted, t.spent))) * 1.12;

  // 3. Day of week max
  const maxDow = Math.max(1, ...behavior.dayOfWeek.map((d) => d.total));
  const maxTime = Math.max(1, ...behavior.timeOfDay.map((t) => t.total));

  return (
    <div className="stack-16">
      {lab ? (
        <>
          <CashflowLab lab={lab} onUpdated={onUpdated} />
          <LeakRadar leaks={lab.leaks} />
          <MonthlyClose lab={lab} onStatements={onStatements} />
        </>
      ) : <div className="card empty-card">Memuat analisis arus kas…</div>}

      {/* Chart 1: Daily Cumulative Burn-Down / Pace Curve */}
      <section className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 12 }}>
          <div>
            <h2 className="section-title">Kurva Kecepatan Spending (Burn-Down)</h2>
            <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>
              Aktual kumulatif vs garis batas ideal harian · Tap titik untuk detail
            </div>
          </div>
          {activeDayPoint && (
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 700 }}>
                Tgl {activeDayPoint.day}
              </div>
              <div className="num" style={{ fontSize: 14, fontWeight: 800 }}>
                {formatRp(activeDayPoint.cumulativeSpent ?? 0, true)}
              </div>
              <div className="num" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                Ideal {formatRp(activeDayPoint.idealCumulative, true)}
              </div>
            </div>
          )}
        </div>

        <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg">
          {/* Grid lines */}
          {[0.25, 0.5, 0.75, 1].map((f) => {
            const y = padT + plotH * (1 - f);
            return (
              <g key={f}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#EAE7DF" strokeDasharray="3 4" />
                <text x={padL + 2} y={y - 4} fontSize="11.5" fill="#5D5D67" fontWeight="600">
                  {formatRp(maxY * f, true)}
                </text>
              </g>
            );
          })}

          {/* Ideal Linear Budget Pace */}
          <path d={idealPath} fill="none" stroke="#9CA3AF" strokeWidth="2" strokeDasharray="6 5" />

          {/* Actual Cumulative Area & Curve */}
          {actualArea && (
            <path
              d={actualArea}
              fill={summary.paceStatus === 'over' || summary.paceStatus === 'overpace' ? 'rgba(225, 29, 72, 0.10)' : 'rgba(15, 92, 77, 0.11)'}
            />
          )}
          {actualPath && (
            <path
              d={actualPath}
              fill="none"
              stroke={summary.paceStatus === 'over' || summary.paceStatus === 'overpace' ? '#BE123C' : '#0F5C4D'}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Interactive Hit Points */}
          {actualPoints.map((d) => {
            const cx = xForDay(d.day);
            const cy = yForVal(d.cumulativeSpent || 0);
            const isActive = activeDayPoint?.day === d.day;
            return (
              <g key={d.day} style={{ cursor: 'pointer' }} onClick={() => setSelectedDay(d.day)}>
                <circle cx={cx} cy={cy} r={11} fill="transparent" />
                {(isActive || d.impulsiveDaily > 0) && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isActive ? 5 : 3.4}
                    fill={d.impulsiveDaily > 0 ? '#C2410C' : '#0F5C4D'}
                    stroke="#FFFFFF"
                    strokeWidth="2"
                  />
                )}
              </g>
            );
          })}

          {/* X-axis labels */}
          {[1, 8, 15, 22, dailySeries.length].map((day) => (
            <text
              key={day}
              x={xForDay(day)}
              y={H - 6}
              textAnchor="middle"
              fontSize="11.5"
              fill="#5D5D67"
              fontWeight="600"
            >
              {day}
            </text>
          ))}
        </svg>

        <div className="chart-legend">
          <span className="legend-item">
            <span className="legend-dot" style={{ background: summary.paceStatus === 'over' || summary.paceStatus === 'overpace' ? '#BE123C' : '#0F5C4D' }} />
            Spending Aktual
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#9CA3AF' }} />
            Batas Ideal Harian
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#C2410C', borderRadius: '50%' }} />
            Ada Transaksi Impulsif
          </span>
        </div>
      </section>

      {/* Chart 2: 6-Month Spending Trend (mirrors Snapshot sheet) */}
      <section className="card">
        <h2 className="section-title">Tren Pengeluaran 6 Bulan</h2>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2, marginBottom: 14 }}>
          Perbandingan total spending vs porsi impulsif per bulan
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${trend.length}, 1fr)`, gap: 8, alignItems: 'end', height: 170, paddingTop: 18 }}>
          {trend.map((t) => {
            const spentH = Math.round((t.spent / maxTrend) * 124);
            const budgetH = Math.round((t.budgeted / maxTrend) * 124);
            const impH = Math.round((t.impulsive / maxTrend) * 124);
            const isSelected = t.monthKey === report.monthKey;

            return (
              <div key={t.monthKey} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                <div className="num" style={{ fontSize: 11.5, fontWeight: 700, color: isSelected ? 'var(--ink)' : 'var(--ink-3)' }}>
                  {t.spent > 0 ? formatRp(t.spent, true).replace('Rp ', '') : '0'}
                </div>
                <div style={{ position: 'relative', width: '100%', maxWidth: 36, height: 124, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                  {/* Budget marker line */}
                  {t.budgeted > 0 && (
                    <div
                      style={{
                        position: 'absolute',
                        bottom: budgetH,
                        left: -2,
                        right: -2,
                        height: 2,
                        background: '#D5D0C3',
                        borderRadius: 2,
                      }}
                      title={`Budget: ${formatRp(t.budgeted)}`}
                    />
                  )}
                  {/* Total bar */}
                  <div
                    style={{
                      width: '100%',
                      height: Math.max(t.spent > 0 ? 6 : 2, spentH),
                      background: isSelected ? '#0F5C4D' : '#CBD5CE',
                      borderRadius: '8px 8px 4px 4px',
                      position: 'relative',
                      overflow: 'hidden',
                      transition: 'height 320ms ease',
                    }}
                  >
                    {/* Impulsive inner stack */}
                    {t.impulsive > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          bottom: 0,
                          left: 0,
                          right: 0,
                          height: Math.min(spentH, Math.max(4, impH)),
                          background: '#C2410C',
                          opacity: isSelected ? 0.92 : 0.65,
                        }}
                      />
                    )}
                  </div>
                </div>
                <div style={{ fontSize: 11.5, fontWeight: isSelected ? 800 : 600, color: isSelected ? 'var(--ink)' : 'var(--ink-3)' }}>
                  {t.label}
                </div>
              </div>
            );
          })}
        </div>

        <div className="chart-legend">
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#0F5C4D' }} /> Total Spending
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#C2410C' }} /> Porsi Impulsif
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#D5D0C3' }} /> Batas Budget
          </span>
        </div>
      </section>

      {/* Chart 3: Allocation vs Realization Comparison by Pos */}
      <section className="card">
        <h2 className="section-title">Alokasi vs Realisasi per Pos</h2>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2, marginBottom: 14 }}>
          Hijau &lt;70% · Kuning 70–99% · Merah ≥100% · Tap pos untuk lihat transaksi
        </div>

        <div className="stack-12">
          {categories
            .filter((c) => c.allocated > 0 || c.spent > 0)
            .sort((a, b) => b.percentUsed - a.percentUsed)
            .map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCategory(c.id)}
                style={{ width: '100%', minHeight: 44, textAlign: 'left' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                  <span style={{ fontWeight: 700 }}>
                    {c.name}{' '}
                    <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>({c.group_type})</span>
                  </span>
                  <span className="num" style={{ fontWeight: 700 }}>
                    {formatRp(c.spent, true)}{' '}
                    <span style={{ color: 'var(--ink-3)', fontWeight: 600 }}>/ {formatRp(c.allocated, true)}</span>
                  </span>
                </div>
                <div className="progress-track" style={{ margin: 0, height: 9 }}>
                  <div className={`progress-fill ${c.status}`} style={{ width: `${Math.min(100, c.percentUsed)}%` }} />
                </div>
              </button>
            ))}
        </div>
      </section>

      {/* Category audit: shown only when there is something to act on */}
      {mismatches.length > 0 && (
      <section className="card">
        <h2 className="section-title">Audit Kesesuaian Kategori</h2>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2, marginBottom: 14 }}>
          Otomatis cek apakah keterangan transaksimu sudah masuk pos yang tepat
        </div>

          <div className="stack-12" style={{ gap: 10 }}>
            {mismatches.map((m) => (
              <div
                key={m.txId}
                style={{
                  padding: '11px 12px',
                  borderRadius: 13,
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 13.5 }}>{m.description}</strong>
                  <span className="num" style={{ fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>
                    {formatRp(m.amount, true)}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-2)', marginTop: 3 }}>
                  Saat ini: <strong>{m.currentCategoryName}</strong> → Saran:{' '}
                  <strong style={{ color: 'var(--brand)' }}>{m.suggestedCategoryName}</strong>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{m.reason}</div>
                {onRecategorize && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ fontSize: 12 }}
                      disabled={fixingTxId === m.txId}
                      onClick={async () => {
                        setFixingTxId(m.txId);
                        try {
                          await onRecategorize(m.txId, m.suggestedCategoryId, false);
                        } finally {
                          setFixingTxId(null);
                        }
                      }}
                    >
                      Pindahkan ke {m.suggestedCategoryName}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: 12 }}
                      disabled={fixingTxId === m.txId}
                      onClick={async () => {
                        setFixingTxId(m.txId);
                        try {
                          await onRecategorize(m.txId, m.suggestedCategoryId, true);
                        } finally {
                          setFixingTxId(null);
                        }
                      }}
                    >
                      + Jadikan Pos ke-2
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
      </section>
      )}

      <details className="card lab-details">
        <summary>Pola hari, pemicu & tagihan berulang</summary>
        <div className="stack-16">
      <section className="card stack-12">
        <h2 className="section-title">Pengeluaran berulang · BCA</h2>
        <div className="section-meta">
          {report.recurring.length
            ? 'Estimasi per bulan dari transaksi yang disetujui. Prediksi tidak menambah total pengeluaran.'
            : 'Belum ada tagihan serupa dari merchant yang sama dalam dua bulan berbeda.'}
        </div>
        {report.recurring.map((charge) => (
          <div key={charge.merchantKey + charge.account} className="statement-row">
            <div>
              <strong>{charge.merchantName}</strong>
              <div className="section-meta">{charge.account} · {charge.monthsObserved} bulan</div>
              <div className="section-meta">Perkiraan berikutnya {charge.expectedNextDate}</div>
            </div>
            <strong className="num">{formatRp(charge.typicalAmountIdr)}</strong>
          </div>
        ))}
      </section>
      <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        <section className="card">
          <h2 className="section-title">Pola Hari & Jam Rawan Belanja</h2>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2, marginBottom: 14 }}>
            Weekend menyumbang <strong className="num">{behavior.weekendShare.toFixed(0)}%</strong> total spending
          </div>

          {/* Day of Week Bars */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6, alignItems: 'end', height: 100, marginBottom: 16 }}>
            {behavior.dayOfWeek.map((d) => {
              const h = Math.round((d.total / maxDow) * 74);
              const ih = Math.round((d.impulsive / maxDow) * 74);
              const isWknd = d.dayIndex === 0 || d.dayIndex === 6;
              return (
                <div key={d.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
                  <div style={{ width: '100%', maxWidth: 26, height: 74, display: 'flex', alignItems: 'flex-end' }}>
                    <div
                      style={{
                        width: '100%',
                        height: Math.max(d.total > 0 ? 6 : 2, h),
                        background: isWknd ? '#0F5C4D' : '#CBD5CE',
                        borderRadius: '6px 6px 3px 3px',
                        position: 'relative',
                        overflow: 'hidden',
                      }}
                      title={`${d.label}: ${formatRp(d.total)}`}
                    >
                      {d.impulsive > 0 && (
                        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: Math.max(4, ih), background: '#C2410C' }} />
                      )}
                    </div>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: isWknd ? 800 : 600, color: isWknd ? 'var(--ink)' : 'var(--ink-3)' }}>
                    {d.label}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Time of day horizontal bars */}
          <div className="stack-12" style={{ gap: 8, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <div className="section-meta">Jam hanya dari catatan manual. Statement bank tidak memuat jam.</div>
            {behavior.timeOfDay.map((t) => (
              <div key={t.bucket} style={{ fontSize: 12.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                  <span style={{ fontWeight: 650 }}>{t.bucket}</span>
                  <span className="num" style={{ color: 'var(--ink-2)' }}>
                    {formatRp(t.total, true)} ({t.count}x)
                  </span>
                </div>
                <div className="progress-track progress-track-sm" style={{ margin: 0 }}>
                  <div
                    className={`progress-fill ${t.bucket.startsWith('Late Night') && t.total > 0 ? 'over' : 'safe'}`}
                    style={{ width: `${Math.round((t.total / maxTime) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <h2 className="section-title">Pemicu Impulsif</h2>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2, marginBottom: 14 }}>
            Dari transaksi yang kamu tandai impulsif
          </div>

          {behavior.triggers.length === 0 ? (
            <div style={{ padding: '12px 0', fontSize: 13, color: 'var(--ink-3)' }}>
              Belum ada transaksi berlabel impulsif bulan ini. Bagus — atau tandai transaksi impulsif saat mencatat agar pola terbaca.
            </div>
          ) : (
            <div className="stack-12" style={{ gap: 9, marginBottom: 16 }}>
              {behavior.triggers.map((tr) => (
                <div key={tr.trigger} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 11px', background: 'var(--wants-soft)', borderRadius: 12 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 750, color: 'var(--wants)' }}>{tr.trigger}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>{tr.count}x transaksi · {tr.share}% impulsif</div>
                  </div>
                  <div className="num" style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--wants)' }}>
                    {formatRp(tr.amount, true)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
        </div>
      </details>
    </div>
  );
};

function LeakRadar({ leaks: { creep, micro } }: { leaks: CashflowLabData['leaks'] }) {
  const busiest = Math.max(1, ...micro.weekdays.map((d) => d.count));
  return (
    <section className="card stack-12 lab-leaks">
      <h2 className="section-title">Radar bocor halus</h2>
      <h3 className="lab-sub">Tiket rata-rata naik</h3>
      {creep.status === 'found' ? creep.items.map((item) => (
        <div className="statement-row" key={item.merchant}>
          <div>
            <strong>{item.merchant}</strong>
            <div className="section-meta">
              {formatRp(item.baselineIdr)} → {formatRp(item.recentIdr)} per kunjungan · {item.recentVisits}x dalam 45 hari
            </div>
          </div>
          <span className="pill pill-warn">+{item.risePct.toFixed(0)}% · ±{formatRp(item.monthlyExtraIdr, true)}/bln</span>
        </div>
      )) : (
        <p className="lab-note">{creep.status === 'clear'
          ? 'Tidak ada merchant langganan yang tiketnya naik berarti.'
          : 'Belum cukup data. Perlu 3 kunjungan dalam 45 hari terakhir, dibanding 3 kunjungan dari 2 bulan sebelumnya.'}</p>
      )}
      <h3 className="lab-sub">Transaksi kecil di bawah {formatRp(micro.thresholdIdr)}</h3>
      <p className="lab-note">
        {micro.count === 0 ? 'Belum ada jajan kecil bulan ini.' : <>
          <strong className="num">{formatRp(micro.totalIdr)}</strong> dari {micro.count} transaksi, {micro.sharePct.toFixed(0)}% pengeluaran bulan ini.
          {micro.status === 'clear' && ' Masih wajar.'}
        </>}
      </p>
      {micro.status === 'found' && <>
        {micro.merchants.map((m) => (
          <div className="statement-row" key={m.merchant}>
            <span><strong>{m.merchant}</strong> · {m.count}x</span>
            <strong className="num">{formatRp(m.amountIdr)}</strong>
          </div>
        ))}
        <div className="lab-week" role="img" aria-label={'Transaksi kecil per hari: ' + micro.weekdays.map((d) => `${d.label} ${d.count}`).join(', ')}>
          {micro.weekdays.map((d) => (
            <div key={d.label} title={`${d.label}: ${d.count}x, ${formatRp(d.amountIdr)}`}>
              <span className="num">{d.count}</span>
              <span className="lab-week-bar" style={{ height: Math.max(2, Math.round((d.count / busiest) * 40)) }} />
              <span>{d.label}</span>
            </div>
          ))}
        </div>
        {micro.eveningPct !== null && <p className="lab-note">{micro.eveningPct.toFixed(0)}% catatan manual terjadi setelah pukul 19.00.</p>}
      </>}
    </section>
  );
}

const closeLabels = {
  open: ['Bulan berjalan', 'pill-neutral'],
  blocked: ['Belum siap ditutup', 'pill-over'],
  check: ['Cek statement', 'pill-warn'],
  ready: ['Siap ditutup', 'pill-safe'],
} as const;

function MonthlyClose({ lab: { close, monthLabel }, onStatements }: { lab: CashflowLabData; onStatements: () => void }) {
  const [copied, setCopied] = useState('');
  const [label, tone] = closeLabels[close.status];
  const json = JSON.stringify(close.fund, null, 2);
  const queue = close.needsReview + close.autoReady;
  const { totals } = close.fund;
  const checks: [boolean | null, string, string][] = [
    [queue === 0, 'Antrean statement', queue ? `${queue} transaksi · ${formatRp(close.pendingIdr)} belum tercatat` : 'Kosong untuk bulan ini'],
    [close.waitingImports === 0, 'Berkas statement', close.waitingImports ? `${close.waitingImports} berkas menunggu password atau periode` : 'Semua sudah dibaca'],
    ...close.coverage.map((c): [boolean | null, string, string] => [
      c.used ? c.complete : null, c.label,
      !c.used ? 'Belum pernah diimpor' : c.complete ? 'Mencakup sebulan penuh'
        : `${c.coveredDays} dari ${c.totalDays} hari. ${c.missingTo === c.missingFrom ? `Belum ada ${formatDateHeading(c.missingFrom!)}` : `Ada yang kosong antara ${formatDateHeading(c.missingFrom!)} dan ${formatDateHeading(c.missingTo!)}`}`,
    ]),
  ];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopied('Ringkasan disalin.');
    } catch {
      setCopied('Tidak dapat menyalin otomatis. Buka pratinjau JSON lalu salin teksnya.');
    }
  };
  return (
    <section className="card stack-12 lab-close">
      <div className="statement-row">
        <h2 className="section-title">Tutup bulan · {monthLabel}</h2>
        <span className={`pill ${tone}`}>{label}</span>
      </div>
      <ul className="lab-checks">
        {checks.map(([ok, name, detail]) => (
          <li key={name}>
            <span className={`lab-check ${ok ? 'ok' : ok === null ? '' : 'todo'}`} aria-hidden="true">{ok ? '✓' : ok === null ? '–' : '!'}</span>
            <span><strong>{name}</strong><span className="section-meta">{detail}</span></span>
          </li>
        ))}
      </ul>
      {queue + close.waitingImports > 0 && <button className="btn btn-primary" onClick={onStatements}>Buka antrean</button>}
      {close.otherMonths > 0 && <p className="lab-note">{close.otherMonths} transaksi dari bulan lain juga menunggu.</p>}
      {close.refunds.count > 0 && (
        <p className="lab-note">{close.refunds.count} pengembalian dana senilai {formatRp(close.refunds.totalIdr)} tidak mengurangi total pengeluaran.</p>
      )}
      <h3 className="lab-sub">Ringkasan untuk Fund</h3>
      <dl className="lab-totals">
        {([['Needs', totals.needs_idr], ['Wants', totals.wants_idr], ['Total', totals.spending_idr], ['Termasuk impulsif', totals.impulsive_idr]] as const)
          .map(([name, value]) => <div key={name}><dt>{name}</dt><dd className="num">{formatRp(value)}</dd></div>)}
      </dl>
      {close.budget.sakuIdr !== close.budget.fundIdr && (
        <p className="lab-note">
          Budget di Fund {formatRp(close.budget.fundIdr)}, di Saku {formatRp(close.budget.sakuIdr)}. Fund ikut menghitung pos arsip dan tidak memakai batas bulanan.
        </p>
      )}
      <button className="btn btn-secondary" onClick={copy}>Salin ringkasan JSON</button>
      {copied && <div role="status">{copied}</div>}
      <details className="lab-details">
        <summary>Pratinjau JSON</summary>
        <pre className="lab-json">{json}</pre>
      </details>
    </section>
  );
}
