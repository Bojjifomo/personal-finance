import React, { useEffect, useState } from 'react';
import { api, statements } from '../api';
import type { AppSettings, MonthlyReport, MerchantRule, Exclusions } from '../types';
import { formatInputDots, formatRp, isStandalonePwa, parseDigits } from '../utils/format';
import { IconCheck, IconLock, IconPlus, IconSmartphone, IconSpark, IconTrash } from './Icons';

interface SettingsViewProps {
  report: MonthlyReport;
  settings: AppSettings;
  onUpdated: (msg: string) => void;
}

const COLOR_SWATCHES = ['#0F766E', '#0369A1', '#15803D', '#4D7C0F', '#B45309', '#C2410C', '#BE123C', '#475569'];

export const SettingsView: React.FC<SettingsViewProps> = ({ report, settings, onUpdated }) => {
  // Monthly Budget allocations state
  const [allocMap, setAllocMap] = useState<Record<number, string>>({});
  const [savingBudgets, setSavingBudgets] = useState(false);

  // Add new pos form
  const [newName, setNewName] = useState('');
  const [newGroup, setNewGroup] = useState<'Needs' | 'Wants'>('Wants');
  const [newBudget, setNewBudget] = useState('');
  const [newColor, setNewColor] = useState('#B45309');

  // App & AI Settings state
  const [payday, setPayday] = useState(String(settings.payday_day));
  const [coolingOff, setCoolingOff] = useState(formatInputDots(String(settings.cooling_off_threshold)));
  const [wantsCap, setWantsCap] = useState(String(settings.wants_cap_percent));
  const [accountsText, setAccountsText] = useState(settings.accounts.join(', '));
  const [aiProvider, setAiProvider] = useState(settings.ai_provider);
  const [ollamaUrl, setOllamaUrl] = useState(settings.ollama_url);
  const [ollamaModel, setOllamaModel] = useState(settings.ollama_model);
  const [ollamaVisionModel, setOllamaVisionModel] = useState(settings.ollama_vision_model || 'qwen2.5vl:7b');
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState(settings.gemini_model);
  const [openaiKey, setOpenaiKey] = useState('');
  const [openaiBase, setOpenaiBase] = useState(settings.openai_base_url);
  const [openaiModel, setOpenaiModel] = useState(settings.openai_model);
  const [newPin, setNewPin] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    const next: Record<number, string> = {};
    for (const c of report.categories) {
      next[c.id] = formatInputDots(String(c.allocated));
    }
    setAllocMap(next);
  }, [report.categories, report.monthKey]);

  const totalEditedBudget = report.categories.reduce(
    (sum, c) => sum + parseDigits(allocMap[c.id] || '0'),
    0
  );

  const handleSaveBudgets = async () => {
    setSavingBudgets(true);
    try {
      const allocations = report.categories.map((c) => ({
        categoryId: c.id,
        allocated: parseDigits(allocMap[c.id] || '0'),
        updateDefault: true,
      }));
      await api.bulkUpdateBudgets(report.monthKey, allocations);
      onUpdated(`Alokasi budget ${report.monthLabel} disimpan.`);
    } catch (err) {
      onUpdated(err instanceof Error ? err.message : 'Gagal menyimpan budget.');
    } finally {
      setSavingBudgets(false);
    }
  };

  const handleCopyPrev = async () => {
    try {
      const res = await api.copyPrevBudgets(report.monthKey);
      onUpdated(`Alokasi berhasil disalin dari ${res.copiedFrom}.`);
    } catch (err) {
      onUpdated(err instanceof Error ? err.message : 'Belum ada data bulan lalu.');
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      await api.createCategory({
        name: newName.trim(),
        group_type: newGroup,
        color: newColor,
        default_budget: parseDigits(newBudget),
        monthKey: report.monthKey,
      });
      setNewName('');
      setNewBudget('');
      onUpdated(`Pos "${newName.trim()}" ditambahkan.`);
    } catch (err) {
      onUpdated(err instanceof Error ? err.message : 'Gagal menambahkan pos.');
    }
  };

  const handleArchiveCategory = async (id: number, name: string) => {
    if (!window.confirm(`Arsipkan pos "${name}"? Transaksi lama tetap aman di riwayat.`)) return;
    await api.updateCategory(id, { is_archived: true });
    onUpdated(`Pos "${name}" diarsipkan.`);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const accounts = accountsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateSettings({
        payday_day: Number(payday) || 25,
        cooling_off_threshold: parseDigits(coolingOff) || 150000,
        wants_cap_percent: Number(wantsCap) || 30,
        accounts,
        ai_provider: aiProvider,
        ollama_url: ollamaUrl,
        ollama_model: ollamaModel,
        ollama_vision_model: ollamaVisionModel,
        gemini_model: geminiModel,
        openai_base_url: openaiBase,
        openai_model: openaiModel,
        ...(geminiKey.trim() ? { gemini_api_key: geminiKey.trim() } : {}),
        ...(openaiKey.trim() ? { openai_api_key: openaiKey.trim() } : {}),
        ...(newPin.trim().length >= 4 ? { new_pin: newPin.trim() } : {}),
      });
      setGeminiKey('');
      setOpenaiKey('');
      setNewPin('');
      onUpdated('Pengaturan Saku berhasil disimpan.');
    } catch (err) {
      onUpdated(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSavingSettings(false);
    }
  };

  const quickAddUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/quick-add`
      : 'https://<mac-mini>.ts.net/api/quick-add';

  return (
    <div className="stack-16">
      <StatementSettings report={report} />
      {/* 1. Monthly Budget Allocation per Pos */}
      <section className="card stack-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2 className="section-title">Alokasi Budget Pos · {report.monthLabel}</h2>
            <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>
              Total alokasi: <strong className="num">{formatRp(totalEditedBudget)}</strong>
            </div>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyPrev}>
            Salin Bulan Lalu
          </button>
        </div>

        <div className="stack-12" style={{ gap: 8 }}>
          {report.categories.map((c) => (
            <div
              key={c.id}
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr auto auto',
                alignItems: 'center',
                gap: 8,
                padding: '8px 10px',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                borderRadius: 12,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <span className="pos-pick-dot" style={{ background: c.color }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginLeft: 17 }}>{c.group_type}</div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 700 }}>Rp</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="input num"
                  style={{ width: 126, minHeight: 44, padding: '6px 9px', textAlign: 'right', fontWeight: 700 }}
                  value={allocMap[c.id] ?? ''}
                  onChange={(e) =>
                    setAllocMap((prev) => ({ ...prev, [c.id]: formatInputDots(e.target.value) }))
                  }
                />
              </div>

              <button
                type="button"
                className="icon-btn"
                style={{ boxShadow: 'none' }}
                onClick={() => handleArchiveCategory(c.id, c.name)}
                title={`Arsipkan pos ${c.name}`}
              >
                <IconTrash size={15} />
              </button>
            </div>
          ))}
        </div>

        <button type="button" className="btn btn-primary btn-full" onClick={handleSaveBudgets} disabled={savingBudgets}>
          <IconCheck size={17} /> {savingBudgets ? 'Menyimpan...' : 'Simpan Semua Alokasi Budget'}
        </button>

        {/* Add New Pos */}
        <form onSubmit={handleAddCategory} style={{ paddingTop: 14, borderTop: '1px solid var(--border)' }} className="stack-12">
          <div style={{ fontSize: 13, fontWeight: 750 }}>Tambah Pos Baru</div>
          <div className="grid-2">
            <input
              type="text"
              className="input"
              placeholder="Nama pos (misal: Gym, Skincare)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <select
              className="select"
              value={newGroup}
              onChange={(e) => setNewGroup(e.target.value as 'Needs' | 'Wants')}
            >
              <option value="Needs">Needs (Kebutuhan)</option>
              <option value="Wants">Wants (Keinginan)</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="text"
              inputMode="numeric"
              className="input num"
              style={{ flex: 1, minWidth: 140 }}
              placeholder="Budget / bulan (Rp)"
              value={newBudget}
              onChange={(e) => setNewBudget(formatInputDots(e.target.value))}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap' }}>
              {COLOR_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setNewColor(hex)}
                  style={{
                    width: 44,
                    height: 44,
                    padding: 10,
                    borderRadius: '50%',
                    background: `${hex} content-box`,
                    border: newColor === hex ? '2px solid var(--ink)' : '2px solid transparent',
                  }}
                  aria-label={`Warna ${hex}`}
                />
              ))}
            </div>
            <button type="submit" className="btn btn-soft btn-sm">
              <IconPlus size={15} /> Tambah Pos
            </button>
          </div>
        </form>
      </section>

      {/* 2. Guardrails, Accounts & AI Provider Settings */}
      <section className="card">
        <h2 className="section-title" style={{ marginBottom: 12 }}>Aturan Batasan, AI Coach & Scan Struk</h2>
        <form onSubmit={handleSaveSettings} className="stack-12">
          <div className="grid-3">
            <div className="field">
              <label className="field-label" htmlFor="set-payday">Tgl Gajian</label>
              <input
                id="set-payday"
                type="number"
                min={1}
                max={31}
                className="input num"
                value={payday}
                onChange={(e) => setPayday(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="set-wants">Max Wants %</label>
              <input
                id="set-wants"
                type="number"
                min={5}
                max={80}
                className="input num"
                value={wantsCap}
                onChange={(e) => setWantsCap(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="set-cool">Tunda 24j (Rp)</label>
              <input
                id="set-cool"
                type="text"
                inputMode="numeric"
                className="input num"
                value={coolingOff}
                onChange={(e) => setCoolingOff(formatInputDots(e.target.value))}
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="set-accounts">Akun / Metode Pembayaran (pisahkan koma)</label>
            <input
              id="set-accounts"
              type="text"
              className="input"
              value={accountsText}
              onChange={(e) => setAccountsText(e.target.value)}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="set-ai">AI Coach & Vision Scanner Provider</label>
            <select
              id="set-ai"
              className="select"
              value={aiProvider}
              onChange={(e) => setAiProvider(e.target.value as AppSettings['ai_provider'])}
            >
              <option value="local">Local Engine + Apple Vision OCR di Mac mini (Offline, Gratis)</option>
              <option value="ollama">Ollama Local di Mac mini (100% Privat & Gratis)</option>
              <option value="gemini">Google Gemini API (gemini-2.5-flash · Vision + Coach terbaik)</option>
              <option value="openai">OpenAI / OpenAI-Compatible API</option>
            </select>
            <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
              {settings.native_ocr_available
                ? '✓ Apple Vision Neural Engine OCR aktif otomatis di Mac mini sebagai mesin scan lokal.'
                : '💡 Scan Struk menggunakan Vision LLM jika diset, dan otomatis memakai Apple Vision OCR saat berjalan di Mac mini.'}
            </div>
          </div>

          {aiProvider === 'ollama' && (
            <div className="stack-12">
              <div className="grid-2">
                <div className="field">
                  <label className="field-label">Ollama URL</label>
                  <input className="input" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} />
                </div>
                <div className="field">
                  <label className="field-label">Ollama Text Model</label>
                  <input className="input" value={ollamaModel} onChange={(e) => setOllamaModel(e.target.value)} placeholder="qwen2.5:7b" />
                </div>
              </div>
              <div className="field">
                <label className="field-label">Ollama Vision Model (untuk Scan Struk)</label>
                <input className="input" value={ollamaVisionModel} onChange={(e) => setOllamaVisionModel(e.target.value)} placeholder="qwen2.5vl:7b" />
              </div>
            </div>
          )}

          {aiProvider === 'gemini' && (
            <div className="grid-2">
              <div className="field">
                <label className="field-label">Gemini API Key {settings.gemini_api_key_set ? '(Tersimpan)' : ''}</label>
                <input
                  type="password"
                  className="input"
                  placeholder={settings.gemini_api_key_set ? '•••••••• (isi untuk ganti)' : 'AIza...'}
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label">Model</label>
                <input className="input" value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)} />
              </div>
            </div>
          )}

          {aiProvider === 'openai' && (
            <div className="stack-12">
              <div className="grid-2">
                <div className="field">
                  <label className="field-label">API Key {settings.openai_api_key_set ? '(Tersimpan)' : ''}</label>
                  <input
                    type="password"
                    className="input"
                    placeholder={settings.openai_api_key_set ? '••••••••' : 'sk-...'}
                    value={openaiKey}
                    onChange={(e) => setOpenaiKey(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label">Model</label>
                  <input className="input" value={openaiModel} onChange={(e) => setOpenaiModel(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label className="field-label">Base URL</label>
                <input className="input" value={openaiBase} onChange={(e) => setOpenaiBase(e.target.value)} />
              </div>
            </div>
          )}

          {/* PIN Lock */}
          <div style={{ paddingTop: 12, borderTop: '1px solid var(--border)' }} className="field">
            <label className="field-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <IconLock size={14} /> Kunci PIN Aplikasi {settings.has_pin ? '(Aktif)' : '(Nonaktif)'}
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="password"
                inputMode="numeric"
                className="input num"
                placeholder="Set PIN baru (min 4 digit)"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              {settings.has_pin && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={async () => {
                    await api.updateSettings({ clear_pin: true });
                    onUpdated('PIN kunci aplikasi dinonaktifkan.');
                  }}
                >
                  Hapus PIN
                </button>
              )}
            </div>
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={savingSettings}>
            {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan'}
          </button>
        </form>
      </section>

      {/* 3. iPhone Home Screen PWA & Apple Shortcuts Integration */}
      <section className="card stack-12">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconSmartphone size={19} />
          <h2 className="section-title">iPhone Home Screen & Apple Shortcuts</h2>
        </div>

        {!isStandalonePwa() && (
          <div style={{ padding: 13, borderRadius: 14, background: 'var(--brand-soft)', color: 'var(--brand-ink)', fontSize: 13, lineHeight: 1.55 }}>
            <strong>Cara Install di iPhone (Standalone App):</strong>
            <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>Aktifkan <strong>Tailscale</strong> di iPhone & buka URL HTTPS Mac mini di <strong>Safari</strong>.</li>
              <li>Tap ikon <strong>Share</strong> (kotak panah ke atas) di bawah Safari.</li>
              <li>Pilih <strong>Add to Home Screen</strong> → tap <strong>Add</strong>.</li>
            </ol>
          </div>
        )}

        <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
          <strong>Quick-Add Webhook (Apple Shortcuts / Back Tap iPhone):</strong>
          <div className="mono" style={{ marginTop: 6, padding: 10, borderRadius: 10, background: 'var(--surface-subtle)', border: '1px solid var(--border)', fontSize: 11.5, wordBreak: 'break-all' }}>
            POST {quickAddUrl}
            <br />
            Header: x-quick-add-token: {settings.quick_add_token}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={async () => {
              const res = await api.seedDemo(report.monthKey);
              onUpdated(`Ditambahkan ${res.inserted} transaksi contoh.`);
            }}
          >
            <IconSpark size={15} /> Isi Data Contoh 3 Bulan
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={async () => {
              if (!window.confirm('Hapus SEMUA transaksi? Alokasi pos-pos tetap aman.')) return;
              await api.clearDemo();
              onUpdated('Semua transaksi berhasil dikosongkan.');
            }}
          >
            <IconTrash size={15} /> Reset Semua Transaksi
          </button>
        </div>
      </section>
    </div>
  );
};

function StatementSettings({ report }: { report: MonthlyReport }) {
  const [rules, setRules] = useState<MerchantRule[]>([]);
  const [inbox, setInbox] = useState('');
  const [config, setConfig] = useState<Exclusions>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([statements.rules(), statements.inbox(), statements.exclusions()])
      .then(([data, status, filters]) => {
        if (!active) return;
        setRules(data.rules);
        setInbox(status.error ? 'Periksa izin dan lokasi folder' : status.enabled ? 'Aktif' : 'Nonaktif');
        setConfig(filters);
      }).catch(() => { if (active) setMessage('Pengaturan statement tidak dapat dimuat.'); });
    return () => { active = false; };
  }, []);

  async function update(task: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await task();
      setRules((await statements.rules()).rules);
      setMessage('Pengaturan berlaku untuk impor berikutnya.');
    } catch {
      setMessage('Gagal menyimpan. Periksa pilihan dan koneksi ke Saku.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack-12 statements">
      <div className="statement-row">
        <h2 className="section-title">Statement BCA</h2>
        <span className="section-meta">Inbox · {inbox || 'Memuat…'}</span>
      </div>
      <div className="section-meta">Gunakan folder lokal di Mac mini melalui SAKU_INBOX_DIR. Laporan dengan mutasi bank dianalisis secara lokal.</div>
      <details>
        <summary>Aturan merchant ({rules.length})</summary>
        {!rules.length && <p>Aktifkan “Ingat merchant ini” saat memeriksa transaksi.</p>}
        {rules.map(rule => (
          <div className="statement-row" key={rule.id}>
            <label className="field">
              {rule.merchant_key} · {rule.source_type === 'bca_cc' ? 'Kartu Kredit' : 'BCA'}
              <select className="select" value={rule.category_id ?? ''} disabled={busy}
                onChange={e => {
                  const category = Number(e.target.value) || null;
                  void update(() => statements.updateRule(rule.id, category));
                }}>
                <option value="">Abaikan otomatis</option>
                {rule.category_id && !report.categories.some(c => c.id === rule.category_id) &&
                  <option value={rule.category_id} disabled>Pos diarsipkan</option>}
                {report.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <button className="btn btn-secondary" disabled={busy} onClick={() => {
              if (window.confirm('Hapus aturan merchant ini?')) void update(() => statements.removeRule(rule.id));
            }}>Hapus</button>
          </div>
        ))}
      </details>
      {config && (
        <details>
          <summary>Transfer sendiri, investasi & nominal besar</summary>
          <form className="stack-12" onSubmit={e => {
            e.preventDefault();
            const values = new FormData(e.currentTarget);
            const list = (name: string) => String(values.get(name)).split(',').map(v => v.trim()).filter(Boolean);
            void update(() => statements.updateExclusions({
              aliases: list('aliases'), keywords: list('keywords'), threshold: Number(values.get('threshold')),
            }));
          }}>
            <p className="section-meta">Transfer yang cocok akan diabaikan. Pisahkan setiap entri dengan koma.</p>
            <label className="field">Nama rekening sendiri
              <input className="input" name="aliases" defaultValue={config.aliases.join(', ')} />
            </label>
            <label className="field">Kata kunci investasi
              <input className="input" name="keywords" defaultValue={config.keywords.join(', ')} />
            </label>
            <label className="field">Periksa merchant baru mulai dari (Rp)
              <input className="input" type="number" name="threshold" defaultValue={config.threshold} min="1" required />
            </label>
            <button className="btn btn-primary" disabled={busy}>Simpan filter</button>
          </form>
        </details>
      )}
      {message && <div role="status">{message}</div>}
    </section>
  );
}
