import React, { useCallback, useEffect, useState } from 'react';
import { StatementsView } from './components/StatementsView';
import { api, statements } from './api';
import type { AppSettings, CashflowLabData, MonthlyReport, StatementCounts, Transaction } from './types';
import { getCurrentMonthKey, shiftMonthKey } from './utils/format';
import { OverviewView } from './components/OverviewView';
import { LedgerView } from './components/LedgerView';
import { trackScreen, watchProblems } from './activity';
import { AnalyticsView } from './components/AnalyticsView';
import { BacklogCard } from './components/BacklogCard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AiCoachView } from './components/AiCoachView';
import { SettingsView } from './components/SettingsView';
import { QuickAddSheet } from './components/QuickAddSheet';
import { LockScreen } from './components/LockScreen';
import {
  IconChart,
  IconChevronLeft,
  IconChevronRight,
  IconStatement,
  IconHome,
  IconList,
  IconPlus,
  IconSliders,
  IconSpark,
} from './components/Icons';

type TabKey = 'statements' | 'overview' | 'ledger' | 'analytics' | 'coach' | 'settings';

export function App() {
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [monthKey, setMonthKey] = useState<string>(getCurrentMonthKey);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [labData, setLabData] = useState<CashflowLabData | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [ledgerCategoryFilter, setLedgerCategoryFilter] = useState<number | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Quick Add / Edit Bottom Sheet
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetCategoryId, setSheetCategoryId] = useState<number | undefined>(undefined);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);

  const [offlineMsg, setOfflineMsg] = useState('');
  const [toast, setToast] = useState('');
  const [seeding, setSeeding] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 3000);
  }, []);

  // Initial auth check
  useEffect(() => {
    api
      .authStatus()
      .then((s) => setUnlocked(!s.pinRequired || s.unlocked))
      .catch(() => {
        setOfflineMsg('Tidak dapat terhubung ke server Mac mini. Cek koneksi Tailscale.');
        setUnlocked(true);
      });
  }, []);

  const loadData = useCallback(async () => {
    if (!unlocked) return;
    try {
      const [rep, cfg] = await Promise.all([api.getReport(monthKey), api.getSettings()]);
      setReport(rep);
      setSettings(cfg);
      setOfflineMsg('');
    } catch (err) {
      const e = err as Error & { status?: number; code?: string };
      if (e.status === 401 || e.code === 'locked') {
        setUnlocked(false);
      } else {
        setOfflineMsg(e.message || 'Gagal memuat data dari Mac mini.');
      }
    }
  }, [monthKey, unlocked]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshSignal]);

  // Loaded separately so a problem here never hides the main report.
  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    api.getCashflowLab(monthKey)
      .then((data) => { if (active) setLabData(data); })
      .catch((err: Error & { status?: number }) => {
        if (!active) return;
        setLabData(null);
        if (err.status === 401) setUnlocked(false);
      });
    return () => { active = false; };
  }, [monthKey, unlocked, refreshSignal]);
  const lab = labData?.monthKey === monthKey ? labData : null;

  const bumpRefresh = useCallback(() => setRefreshSignal((n) => n + 1), []);

  const [counts, setCounts] = useState<StatementCounts>();
  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const result = await statements.list('counts');
        if (active) setCounts(result.counts);
      } catch (err) {
        if (!active) return;
        setCounts(undefined);
        if ((err as { status?: number }).status === 401) setUnlocked(false);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [unlocked, refreshSignal]);

  useEffect(() => { window.scrollTo(0, 0); }, [tab]);

  // Every screen change is logged, so the backlog shows what led to an error.
  const [problem, setProblem] = useState(false);
  const [lastTab, setLastTab] = useState<TabKey>('overview');
  useEffect(() => watchProblems(() => setProblem(true)), []);
  useEffect(() => {
    trackScreen(!unlocked ? 'kunci' : sheetOpen ? `${tab}+catat` : tab);
    if (tab !== 'settings') setLastTab(tab);
  }, [tab, sheetOpen, unlocked]);

  const lock = useCallback(() => setUnlocked(false), []);

  const openQuickAdd = (categoryId?: number) => {
    setEditingTx(null);
    setSheetCategoryId(categoryId);
    setSheetOpen(true);
  };

  const openEditTx = (tx: Transaction) => {
    setEditingTx(tx);
    setSheetCategoryId(tx.category_id);
    setSheetOpen(true);
  };

  const handleSaveTx = async (payload: {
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
  }) => {
    if (payload.id) {
      await api.updateTransaction(payload.id, payload);
      showToast('Pengeluaran diperbarui.');
    } else {
      await api.createTransaction(payload);
      showToast('Pengeluaran tercatat!');
    }
    // Switch to the transaction's month if user logged for another month
    const txMonth = payload.date.slice(0, 7);
    if (txMonth !== monthKey) setMonthKey(txMonth);
    bumpRefresh();
  };

  const handleRecategorize = async (txId: number, targetCategoryId: number, asSecondary = false) => {
    await api.updateTransaction(
      txId,
      asSecondary ? { secondary_category_id: targetCategoryId } : { category_id: targetCategoryId }
    );
    showToast(asSecondary ? 'Pos ke-2 ditambahkan!' : 'Kategori transaksi diperbarui!');
    bumpRefresh();
  };

  const handleDeleteTx = async (id: number) => {
    await api.deleteTransaction(id);
    showToast('Transaksi dihapus.');
    bumpRefresh();
  };

  const handleSelectCategory = (catId: number) => {
    setLedgerCategoryFilter(catId);
    setTab('ledger');
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const res = await api.seedDemo(monthKey);
      showToast(`Berhasil isi ${res.inserted} transaksi contoh!`);
      bumpRefresh();
    } finally {
      setSeeding(false);
    }
  };

  if (unlocked === null) {
    return (
      <div className="lock-screen">
        <div className="brand-icon" style={{ width: 52, height: 52, borderRadius: 15 }}>
          <img src="/icon-192.png" alt="Saku" />
        </div>
      </div>
    );
  }

  if (!unlocked) {
    return <LockScreen onUnlocked={() => setUnlocked(true)} />;
  }

  const navItems: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    { key: 'overview', label: 'Ringkasan', icon: <IconHome size={20} /> },
    { key: 'ledger', label: 'Catat', icon: <IconList size={20} /> },
    { key: 'analytics', label: 'Analitik', icon: <IconChart size={20} /> },
    { key: 'coach', label: 'AI Coach', icon: <IconSpark size={20} /> },
  ];

  return (
    <div className="app-shell">
      {/* Desktop / Mac mini Left Navigation Rail */}
      <aside className="desktop-rail">
        <div className="rail-brand">
          <div className="brand-icon">
            <img src="/icon-192.png" alt="Saku" />
          </div>
          <div>
            <div className="brand-title">Saku</div>
            <div className="brand-sub">Spending & Coach</div>
          </div>
        </div>

        {navItems.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`rail-nav-btn ${tab === item.key ? 'active' : ''}`}
            onClick={() => {
              if (item.key === 'ledger') setLedgerCategoryFilter(null);
              setTab(item.key);
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}

        <button type="button" className={`rail-nav-btn ${tab === 'statements' ? 'active' : ''}`}
          onClick={() => setTab('statements')}>
          <IconStatement /> Statement BCA
          <span className="statement-count">{counts?.needs_review ?? '–'}</span>
        </button>

        <button
          type="button"
          className={`rail-nav-btn ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          <IconSliders size={20} />
          <span>Atur Pos & Setup</span>
        </button>

        <div className="rail-cta">
          <button type="button" className="btn btn-primary btn-full" onClick={() => openQuickAdd()}>
            <IconPlus size={19} />
            Catat Spending
          </button>
        </div>

        <div className="rail-footer">
          Self-hosted di Mac mini · SQLite Lokal
        </div>
      </aside>

      {/* Main Scrollable Column */}
      <main className="main-column">
        <header className="top-header">
          <div className="brand-mark">
            <div className="brand-icon mobile-only-brand">
              <img src="/icon-192.png" alt="Saku" />
            </div>
            <div>
              <h1 className="brand-title" style={{ margin: 0 }}>
                {tab === 'overview' && 'Ringkasan'}
                {tab === 'statements' && 'Statement BCA'}
                {tab === 'ledger' && 'Catatan Spending'}
                {tab === 'analytics' && 'Analitik'}
                {tab === 'coach' && 'AI Coach'}
                {tab === 'settings' && 'Atur Pos & Setup'}
              </h1>
            </div>
          </div>

          <button type="button" className="statement-pill" onClick={() => setTab('statements')}
            aria-label={`Statement BCA, ${counts?.needs_review ?? '–'} perlu diperiksa`}>
            <IconStatement size={18} /> Statement BCA
            <span className="statement-count" aria-live="polite">{counts?.needs_review ?? '–'}</span>
          </button>
          <div className="header-controls">
            <div className="month-switcher" aria-label="Pilih bulan">
              <button
                type="button"
                className="month-btn"
                onClick={() => setMonthKey((mk) => shiftMonthKey(mk, -1))}
                aria-label="Bulan sebelumnya"
              >
                <IconChevronLeft size={17} />
              </button>
              <span className="month-label">{report?.monthLabel || monthKey}</span>
              <button
                type="button"
                className="month-btn"
                onClick={() => setMonthKey((mk) => shiftMonthKey(mk, 1))}
                aria-label="Bulan berikutnya"
              >
                <IconChevronRight size={17} />
              </button>
            </div>

            <button
              type="button"
              className={`icon-btn ${tab === 'settings' ? 'active' : ''}`}
              onClick={() => setTab(tab === 'settings' ? 'overview' : 'settings')}
              aria-label="Atur Pos dan Pengaturan"
              title="Atur Pos & Setup"
            >
              <IconSliders size={19} />
            </button>
          </div>
        </header>

        {offlineMsg && <div className="offline-banner">{offlineMsg}</div>}
        {problem && tab !== 'settings' && (
          <div className="problem-banner" role="alert">
            <span>Ada error. Penyebabnya sudah tercatat.</span>
            <button type="button" className="btn btn-danger" onClick={() => { setProblem(false); setTab('settings'); }}>Lapor</button>
            <button type="button" className="btn btn-soft" onClick={() => setProblem(false)}>Tutup</button>
          </div>
        )}
        {/* Kept outside the data check, so a report can be sent even when loading fails. */}
        {tab === 'settings' && <div className="backlog-slot"><BacklogCard from={lastTab} /></div>}

        {!report || !settings ? (
          <div className="card empty-card" style={{ color: 'var(--ink-3)' }}>
            Menyiapkan data spending...
          </div>
        ) : (
          <ErrorBoundary key={tab}>
            {tab === 'statements' && (
              <StatementsView
                categories={report.categories}
                triggers={settings.impulse_triggers}
                onUpdated={(message) => {
                  showToast(message);
                  bumpRefresh();
                }}
                onLocked={lock}
              />
            )}

            {tab === 'overview' && (
              <OverviewView
                report={report}
                lab={lab}
                onQuickAdd={openQuickAdd}
                counts={counts}
                onStatements={() => setTab('statements')}
                onSelectCategory={handleSelectCategory}
                onEditTx={openEditTx}
                onGoAnalytics={() => setTab('analytics')}
                onGoAiCoach={() => setTab('coach')}
                onSeedDemo={handleSeedDemo}
                seeding={seeding}
              />
            )}

            {tab === 'ledger' && (
              <LedgerView
                monthKey={monthKey}
                monthLabel={report.monthLabel}
                categories={report.categories}
                initialCategoryId={ledgerCategoryFilter}
                refreshSignal={refreshSignal}
                onEditTx={openEditTx}
                onImported={(msg) => {
                  showToast(msg);
                  bumpRefresh();
                }}
              />
            )}

            {tab === 'analytics' && (
              <AnalyticsView
                report={report}
                lab={lab}
                onStatements={() => setTab('statements')}
                onUpdated={(message) => {
                  showToast(message);
                  bumpRefresh();
                }}
                onSelectCategory={handleSelectCategory}
                onRecategorize={handleRecategorize}
              />
            )}

            {tab === 'coach' && (
              <AiCoachView
                report={report}
                settings={settings}
                refreshSignal={refreshSignal}
                onOpenSettings={() => setTab('settings')}
              />
            )}

            {tab === 'settings' && (
              <SettingsView
                report={report}
                settings={settings}
                onUpdated={(msg) => {
                  showToast(msg);
                  bumpRefresh();
                }}
              />
            )}
          </ErrorBoundary>
        )}
      </main>

      {/* Mobile iPhone Native Bottom Tab Bar + Center Floating Quick-Add */}
      <nav className="mobile-tabbar" aria-label="Navigasi utama">
        <button
          type="button"
          className={`tab-item ${tab === 'overview' ? 'active' : ''}`}
          onClick={() => setTab('overview')}
        >
          <IconHome size={21} />
          <span>Ringkasan</span>
        </button>

        <button
          type="button"
          className={`tab-item ${tab === 'ledger' ? 'active' : ''}`}
          onClick={() => {
            setLedgerCategoryFilter(null);
            setTab('ledger');
          }}
        >
          <IconList size={21} />
          <span>Catat</span>
        </button>

        <div className="tab-fab-wrap">
          <button
            type="button"
            className="tab-fab"
            onClick={() => openQuickAdd()}
            aria-label="Catat Pengeluaran Baru"
          >
            <IconPlus size={25} />
          </button>
        </div>

        <button
          type="button"
          className={`tab-item ${tab === 'analytics' ? 'active' : ''}`}
          onClick={() => setTab('analytics')}
        >
          <IconChart size={21} />
          <span>Analitik</span>
        </button>

        <button
          type="button"
          className={`tab-item ${tab === 'coach' ? 'active' : ''}`}
          onClick={() => setTab('coach')}
        >
          <IconSpark size={21} />
          <span>AI Coach</span>
        </button>
      </nav>

      {/* Quick-Add / Edit Bottom Sheet */}
      {report && settings && (
        <QuickAddSheet
          open={sheetOpen}
          categories={report.categories}
          settings={settings}
          defaultCategoryId={sheetCategoryId}
          editingTx={editingTx}
          onClose={() => setSheetOpen(false)}
          onSave={handleSaveTx}
          onDelete={handleDeleteTx}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
