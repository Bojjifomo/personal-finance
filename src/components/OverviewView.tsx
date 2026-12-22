import React, { useState } from 'react';
import type { CashflowLabData, CategoryReport, MonthlyReport, StatementCounts, Transaction } from '../types';
import { formatDateHeading, formatRp } from '../utils/format';
import { CategoryIcon, IconFlame, IconPlus, IconSpark, IconStatement, IconChevronRight } from './Icons';

interface OverviewViewProps {
  report: MonthlyReport;
  lab: CashflowLabData | null;
  counts?: StatementCounts;
  onStatements: () => void;
  onQuickAdd: (categoryId?: number) => void;
  onSelectCategory: (categoryId: number) => void;
  onEditTx: (tx: Transaction) => void;
  onGoAnalytics: () => void;
  onGoAiCoach: () => void;
  onSeedDemo: () => Promise<void>;
  seeding: boolean;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  report,
  lab,
  onQuickAdd,
  counts,
  onStatements,
  onSelectCategory,
  onEditTx,
  onGoAnalytics,
  onGoAiCoach,
  onSeedDemo,
  seeding,
}) => {
  const [groupFilter, setGroupFilter] = useState<'ALL' | 'Needs' | 'Wants'>('ALL');
  const { summary, categories, recentTransactions, payday } = report;

  const pacePillClass =
    summary.paceStatus === 'over'
      ? 'pill-over'
      : summary.paceStatus === 'overpace' || summary.paceStatus === 'warning'
      ? 'pill-warn'
      : 'pill-safe';

  const heroFillClass =
    summary.budgetUsedPct >= 100 ? 'over' : summary.budgetUsedPct >= 70 ? 'warning' : 'safe';

  const visibleCategories = categories.filter((c) =>
    groupFilter === 'ALL' ? true : c.group_type === groupFilter
  );

  const needsCats = visibleCategories.filter((c) => c.group_type === 'Needs');
  const wantsCats = visibleCategories.filter((c) => c.group_type === 'Wants');

  const renderPosRow = (cat: CategoryReport) => {
    const pctClamped = Math.min(100, Math.max(0, cat.percentUsed));
    return (
      <button
        key={cat.id}
        type="button"
        className="pos-row"
        onClick={() => onSelectCategory(cat.id)}
      >
        <div className="pos-badge" style={{ background: cat.color }}>
          <CategoryIcon name={cat.icon} size={18} />
        </div>
        <div className="pos-body">
          <div className="pos-top">
            <span className="pos-name">{cat.name}</span>
            <span className="pos-spent num">{formatRp(cat.spent)}</span>
          </div>
          <div className="pos-sub">
            <span className="num">
              {cat.allocated > 0
                ? cat.remaining >= 0
                  ? `Sisa ${formatRp(cat.remaining, true)} dari ${formatRp(cat.allocated, true)}`
                  : `Over ${formatRp(Math.abs(cat.remaining), true)} (batas ${formatRp(cat.allocated, true)})`
                : 'Belum ada alokasi'}
            </span>
            <span className={`pos-pct num ${cat.status}`}>
              {cat.allocated > 0 ? `${cat.percentUsed.toFixed(0)}%` : '—'}
            </span>
          </div>
          <div className="progress-track progress-track-sm">
            <div className={`progress-fill ${cat.status}`} style={{ width: `${pctClamped}%` }} />
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="stack-16">
      {/* Hero Monthly Spending Card */}
      <section className="card hero-card">
        <div className="hero-top">
          <span className="pill pill-neutral">{payday.label}</span>
          <span className={`pill ${pacePillClass}`}>{summary.paceLabel}</span>
        </div>

        <div className="hero-label">Total Spending · {report.monthLabel}</div>
        <div className="hero-amount num">{formatRp(summary.totalSpent)}</div>

        <div className="hero-sub">
          <span className="num">
            dari batas <strong>{formatRp(summary.totalBudget)}</strong> ({summary.budgetUsedPct.toFixed(1)}%)
          </span>
          {summary.momSpentPct !== null && (
            <span className={`pill ${summary.momSpentPct > 10 ? 'pill-warn' : 'pill-neutral'}`}>
              {summary.momSpentPct >= 0 ? '+' : ''}
              {summary.momSpentPct.toFixed(0)}% vs bulan lalu
            </span>
          )}
        </div>

        <div className="progress-track" title={`Progress bulan ${report.monthElapsedPct}%`}>
          <div
            className={`progress-fill ${heroFillClass}`}
            style={{ width: `${Math.min(100, Math.max(0, summary.budgetUsedPct))}%` }}
          />
          {report.isCurrentMonth && (
            <div
              className="pace-marker"
              style={{ left: `${Math.min(99, report.monthElapsedPct)}%` }}
              title={`Hari ke-${report.elapsedDays}/${report.totalDays} (${report.monthElapsedPct}%)`}
            />
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-3)', fontWeight: 600 }}>
          <span className="num">
            {summary.remainingBudget >= 0
              ? `Sisa ruang: ${formatRp(summary.remainingBudget)}`
              : `Over budget: ${formatRp(Math.abs(summary.remainingBudget))}`}
          </span>
          {report.isCurrentMonth && (
            <span className="num">Hari ke-{report.elapsedDays}/{report.totalDays}</span>
          )}
        </div>

        <div className="hero-stats">
          <div>
            <div className="stat-k">Batas Aman / Hari</div>
            <div className="stat-v num" style={{ color: summary.remainingBudget > 0 ? 'var(--brand)' : 'var(--over)' }}>
              {formatRp(lab?.safe?.perDayIdr ?? summary.dailySafeToSpend, true)}
            </div>
          </div>
          <div>
            <div className="stat-k">Wants Share</div>
            <div
              className="stat-v num"
              style={{ color: summary.wantsPct > summary.wantsCapPercent ? 'var(--wants)' : 'var(--ink)' }}
            >
              {summary.wantsPct.toFixed(0)}%
              <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>
                {' '}/ {summary.wantsCapPercent}%
              </span>
            </div>
          </div>
          <div>
            <div className="stat-k">Impulsif</div>
            <div className="stat-v num" style={{ color: summary.impulsiveRatio > 15 ? 'var(--over)' : 'var(--ink)' }}>
              {formatRp(summary.impulsiveTotal, true)}
            </div>
          </div>
        </div>
      </section>

      <button type="button" className="card card-sm statement-pending" onClick={onStatements}>
        <IconStatement size={24} />
        <span>
          <strong>Statement BCA · Revised</strong>
          <span>{counts && counts.needs_review + counts.auto_ready > 0
            ? `${counts.needs_review} perlu diperiksa · ${counts.auto_ready} siap disetujui`
            : 'Impor mutasi debit atau tagihan kartu kredit'}</span>
        </span>
        <IconChevronRight />
      </button>

      {report.isCurrentMonth && lab?.safe && (
        <section className="card stack-12">
          <h2 className="section-title">Laju pengeluaran</h2>
          <div className="grid-2">
            <div>
              <div className="section-meta">Proyeksi akhir bulan</div>
              <strong className="num">{lab.pace.projectedIdr === null ? 'Belum cukup data' : formatRp(lab.pace.projectedIdr)}</strong>
            </div>
            <div>
              <div className="section-meta">
                Aman per hari {lab.safe.horizon === 'payday' ? 'hingga gajian' : 'hingga akhir bulan'}
              </div>
              <strong className="num">{formatRp(lab.safe.perDayIdr)}</strong>
            </div>
          </div>
          {lab.pace.upcomingBillsIdr > 0 && (
            <div className="section-meta">
              Sisihkan {formatRp(lab.pace.upcomingBillsIdr)} untuk tagihan rutin yang belum masuk.
            </div>
          )}
          {lab.pace.remainingIdr !== null && lab.pace.remainingIdr < 0 && (
            <span className="pill pill-warn">Berpotensi melebihi batas {formatRp(-lab.pace.remainingIdr)}</span>
          )}
        </section>
      )}

      {/* Empty State Onboarding Banner (when user has 0 transactions yet) */}
      {summary.txCount === 0 && (
        <section className="card empty-card">
          <h2 style={{ margin: '0 0 6px', fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}>
            Mulai Track Pengeluaran {report.monthLabel}
          </h2>
          <p style={{ margin: '0 auto 16px', maxWidth: 420, color: 'var(--ink-2)', fontSize: 13.5 }}>
            Pos-pos budget dari format spreadsheet sudah siap dipakai. Kamu bisa langsung catat transaksi pertama atau coba isi data contoh 3 bulan untuk lihat grafik & AI Coach.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
            <button type="button" className="btn btn-primary" onClick={() => onQuickAdd()}>
              <IconPlus size={18} />
              Catat Pengeluaran Pertama
            </button>
            <button type="button" className="btn btn-secondary" onClick={onSeedDemo} disabled={seeding}>
              <IconSpark size={17} />
              {seeding ? 'Mengisi Data...' : 'Coba Data Contoh 3 Bulan'}
            </button>
          </div>
        </section>
      )}

      {/* Quick Action Strip to Analytics & AI Coach */}
      {summary.txCount > 0 && (
        <div className="grid-2">
          <button type="button" className="card card-sm" style={{ textAlign: 'left' }} onClick={onGoAnalytics}>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 700 }}>Pengeluaran Berulang</div>
            <div className="num" style={{ fontSize: 17, fontWeight: 800, marginTop: 2 }}>
              {formatRp(report.recurring.reduce((sum, charge) => sum + charge.typicalAmountIdr, 0), true)}
            </div>
            <div style={{ fontSize: 12, color: 'var(--brand)', fontWeight: 700, marginTop: 4 }}>
              Lihat analitik →
            </div>
          </button>

          <button type="button" className="card card-sm" style={{ textAlign: 'left' }} onClick={onGoAiCoach}>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 700 }}>AI Anti-Impulse Coach</div>
            <div className="num" style={{ fontSize: 17, fontWeight: 800, marginTop: 2 }}>
              {summary.impulsiveCount}x impulsif ({summary.impulsiveRatio.toFixed(0)}%)
            </div>
            <div style={{ fontSize: 12, color: 'var(--wants)', fontWeight: 700, marginTop: 4 }}>
              Cek saran & batasan →
            </div>
          </button>
        </div>
      )}

      {/* Pos-Pos Budget Usage Progress (mirrors Report sheet) */}
      <section>
        <div className="section-head" style={{ marginTop: 6 }}>
          <h2 className="section-title">Pos-Pos Pengeluaran</h2>
          <div className="chip-row" style={{ paddingBottom: 0 }}>
            {(['ALL', 'Needs', 'Wants'] as const).map((g) => (
              <button
                key={g}
                type="button"
                className={`chip ${groupFilter === g ? 'active' : ''}`}
                style={{ minHeight: 44, padding: '0 11px', fontSize: 12 }}
                onClick={() => setGroupFilter(g)}
              >
                {g === 'ALL' ? 'Semua' : g}
              </button>
            ))}
          </div>
        </div>

        {needsCats.length > 0 && (
          <div className="stack-12" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, color: 'var(--ink-3)', padding: '0 4px' }}>
              <span>NEEDS ({needsCats.length} pos)</span>
              <span className="num">{formatRp(summary.needsSpent)} / {formatRp(summary.needsAllocated)}</span>
            </div>
            {needsCats.map(renderPosRow)}
          </div>
        )}

        {wantsCats.length > 0 && (
          <div className="stack-12">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, color: 'var(--wants)', padding: '0 4px' }}>
              <span>WANTS ({wantsCats.length} pos)</span>
              <span className="num">{formatRp(summary.wantsSpent)} / {formatRp(summary.wantsAllocated)}</span>
            </div>
            {wantsCats.map(renderPosRow)}
          </div>
        )}
      </section>

      {/* Recent Transactions Preview */}
      {recentTransactions.length > 0 && (
        <section>
          <div className="section-head">
            <h2 className="section-title">Transaksi Terbaru</h2>
            <span className="section-meta">{summary.txCount} transaksi bulan ini</span>
          </div>
          <div className="tx-list-card">
            {recentTransactions.slice(0, 6).map((tx) => (
              <button key={tx.id} type="button" className="tx-row" onClick={() => onEditTx(tx)}>
                <div className="pos-badge" style={{ width: 34, height: 34, borderRadius: 10, background: tx.category_color }}>
                  <CategoryIcon name={tx.category_icon} size={16} />
                </div>
                <div className="tx-main">
                  <div className="tx-desc">{tx.description}</div>
                  <div className="tx-meta">
                    <span>{tx.category_name}</span>
                    {tx.secondary_category_name && (
                      <span className="cat-pill-mini">+ {tx.secondary_category_name}</span>
                    )}
                    <span>·</span>
                    <span>{formatDateHeading(tx.date)}</span>
                    <span>·</span>
                    <span>{tx.account}</span>
                    {tx.is_impulsive === 1 && (
                      <span className="pill pill-wants" style={{ padding: '1px 7px', fontSize: 11 }}>
                        <IconFlame size={11} /> Impulsif
                      </span>
                    )}
                  </div>
                </div>
                <div className="tx-amount num">-{formatRp(tx.amount)}</div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
