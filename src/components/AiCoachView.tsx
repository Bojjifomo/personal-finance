import React, { useEffect, useState } from 'react';
import { api } from '../api';
import type { AiCoachReview, AppSettings, MonthlyReport, SimulationResult } from '../types';
import { formatInputDots, formatRp, parseDigits } from '../utils/format';
import { IconCheck, IconShield, IconSpark } from './Icons';

interface AiCoachViewProps {
  report: MonthlyReport;
  settings: AppSettings;
  refreshSignal: number;
  onOpenSettings: () => void;
}

export const AiCoachView: React.FC<AiCoachViewProps> = ({
  report,
  settings,
  refreshSignal,
  onOpenSettings,
}) => {
  const [review, setReview] = useState<AiCoachReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  // "Boleh Beli Nggak?" Pre-Purchase Impulse Simulator state
  const [simAmountStr, setSimAmountStr] = useState('');
  const [simCatId, setSimCatId] = useState<number>(
    report.categories.find((c) => c.group_type === 'Wants')?.id || report.categories[0]?.id || 0
  );
  const [simDesc, setSimDesc] = useState('');
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getLocalAi(report.monthKey)
      .then((res) => {
        if (!active) return;
        // Prefer latest LLM review for this month if generated recently, else fresh local analysis
        const latestLlm = res.history.find((h) => h.provider !== 'local');
        setReview(latestLlm ? latestLlm.summary : res.local);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [report.monthKey, refreshSignal]);

  const handleGenerateReview = async () => {
    setGenerating(true);
    try {
      const res = await api.generateAiReview(report.monthKey, settings.ai_provider);
      setReview(res.review);
    } finally {
      setGenerating(false);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseDigits(simAmountStr);
    if (!amt || !simCatId) return;
    setSimLoading(true);
    try {
      const res = await api.simulatePurchase({
        monthKey: report.monthKey,
        categoryId: simCatId,
        amount: amt,
        description: simDesc.trim() || undefined,
      });
      setSimResult(res);
    } finally {
      setSimLoading(false);
    }
  };

  const score = review?.score ?? 0;
  const ringR = 36;
  const ringC = 2 * Math.PI * ringR;
  const ringOffset = ringC * (1 - score / 100);
  const ringColor = score >= 78 ? '#16A34A' : score >= 55 ? '#D97706' : '#E11D48';

  const providerLabel =
    settings.ai_provider === 'ollama'
      ? `Ollama (${settings.ollama_model})`
      : settings.ai_provider === 'gemini'
      ? `Gemini (${settings.gemini_model})`
      : settings.ai_provider === 'openai'
      ? `OpenAI (${settings.openai_model})`
      : 'Local Behavioral Engine';

  return (
    <div className="stack-16">
      {/* Top Score & AI Summary Card */}
      <section className="card">
        {loading || !review ? (
          <div style={{ padding: '18px 0', color: 'var(--ink-3)', textAlign: 'center' }}>
            Menganalisis pola spending {report.monthLabel}...
          </div>
        ) : (
          <div className="stack-16">
            <div className="score-header">
              <div className="score-ring-wrap">
                <svg width="88" height="88" viewBox="0 0 88 88">
                  <circle cx="44" cy="44" r={ringR} fill="none" stroke="#EFECE4" strokeWidth="8" />
                  <circle
                    cx="44"
                    cy="44"
                    r={ringR}
                    fill="none"
                    stroke={ringColor}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={ringC}
                    strokeDashoffset={ringOffset}
                    transform="rotate(-90 44 44)"
                    style={{ transition: 'stroke-dashoffset 450ms ease' }}
                  />
                </svg>
                <div className="score-ring-num">
                  <span className="num" style={{ fontSize: 22, fontWeight: 800, lineHeight: 1 }}>{score}</span>
                  <span style={{ fontSize: 10, color: 'var(--ink-3)', fontWeight: 700 }}>SKOR</span>
                </div>
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                  <span className={`pill ${score >= 78 ? 'pill-safe' : score >= 55 ? 'pill-warn' : 'pill-over'}`}>
                    {review.status_badge}
                  </span>
                  <span className="pill pill-neutral" style={{ fontSize: 11 }}>
                    {review.model || review.provider}
                  </span>
                </div>
                <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.3 }}>
                  {review.headline}
                </h2>
              </div>
            </div>

            <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.6 }}>
              {review.narrative}
            </p>

            {/* Score Breakdown */}
            <div className="grid-2" style={{ gap: 8 }}>
              {[
                { k: 'Kepatuhan Budget', v: review.score_breakdown.budget_adherence, max: 35 },
                { k: 'Kontrol Kecepatan', v: review.score_breakdown.pace_control, max: 25 },
                { k: 'Porsi Wants', v: review.score_breakdown.wants_balance, max: 20 },
                { k: 'Rem Impulsif', v: review.score_breakdown.impulse_control, max: 20 },
              ].map((b) => (
                <div key={b.k} style={{ padding: '9px 11px', background: 'var(--surface-subtle)', border: '1px solid var(--border)', borderRadius: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span style={{ color: 'var(--ink-2)', fontWeight: 650 }}>{b.k}</span>
                    <span className="num" style={{ fontWeight: 800 }}>{b.v}/{b.max}</span>
                  </div>
                  <div className="progress-track progress-track-sm" style={{ marginTop: 6 }}>
                    <div
                      className={`progress-fill ${b.v / b.max >= 0.75 ? 'safe' : b.v / b.max >= 0.5 ? 'warning' : 'over'}`}
                      style={{ width: `${Math.round((b.v / b.max) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {review.fallbackNotice && (
              <div className="offline-banner" style={{ marginBottom: 0 }}>
                {review.fallbackNotice}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleGenerateReview}
                disabled={generating}
              >
                <IconSpark size={17} />
                {generating ? 'Menganalisis...' : `Generate AI Summary (${providerLabel})`}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
                Atur AI (Ollama / Gemini)
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Interactive Pre-Purchase Impulse Simulator ("Boleh Beli Nggak?") */}
      <section className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <IconShield size={19} />
          <h2 className="section-title">Cek Sebelum Beli ("Boleh Beli Nggak?")</h2>
        </div>
        <div style={{ fontSize: 13, color: 'var(--ink-3)', marginBottom: 14 }}>
          Lagi tergoda checkout? Uji dulu dampaknya ke sisa budget harianmu sebelum bayar.
        </div>

        <form onSubmit={handleSimulate} className="stack-12">
          <div className="grid-2">
            <div className="field">
              <label className="field-label" htmlFor="sim-amt">Harga Barang (Rp)</label>
              <input
                id="sim-amt"
                type="text"
                inputMode="numeric"
                className="input num"
                placeholder="250.000"
                value={simAmountStr}
                onChange={(e) => setSimAmountStr(formatInputDots(e.target.value))}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sim-cat">Masuk Pos</label>
              <select
                id="sim-cat"
                className="select"
                value={simCatId}
                onChange={(e) => setSimCatId(Number(e.target.value))}
              >
                {report.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.group_type})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="input"
              placeholder="Mau beli apa? (opsional, misal: Sepatu lari, Kopi, Baju)"
              value={simDesc}
              onChange={(e) => setSimDesc(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" style={{ whiteSpace: 'nowrap' }} disabled={simLoading}>
              {simLoading ? 'Cek...' : 'Uji Dampak'}
            </button>
          </div>
        </form>

        {simResult && (
          <div
            style={{
              marginTop: 14,
              padding: 15,
              borderRadius: 16,
              background:
                simResult.verdict === 'AMAN'
                  ? 'var(--safe-soft)'
                  : simResult.verdict === 'PIKIR_24_JAM'
                  ? 'var(--warn-soft)'
                  : 'var(--over-soft)',
              color:
                simResult.verdict === 'AMAN'
                  ? 'var(--safe)'
                  : simResult.verdict === 'PIKIR_24_JAM'
                  ? 'var(--warn)'
                  : 'var(--over)',
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 15.5, marginBottom: 6 }}>
              {simResult.verdictTitle}
            </div>
            <div style={{ fontSize: 13, marginBottom: 10, color: 'var(--ink)' }}>
              Pembelian <strong>{formatRp(simResult.amount)}</strong> ini setara{' '}
              <strong className="num">{simResult.daysOfBudgetEaten} hari</strong> jatah budget idealmu.
            </div>
            <div className="grid-2" style={{ gap: 8, marginBottom: 10 }}>
              <div style={{ background: 'rgba(255,255,255,0.75)', padding: '8px 10px', borderRadius: 10, color: 'var(--ink)' }}>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 700 }}>Pos {simResult.categoryName}</div>
                <div className="num" style={{ fontSize: 13.5, fontWeight: 800 }}>
                  {simResult.before.catPct}% → {simResult.after.catPct}%
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.75)', padding: '8px 10px', borderRadius: 10, color: 'var(--ink)' }}>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 700 }}>Aman / Hari</div>
                <div className="num" style={{ fontSize: 13.5, fontWeight: 800 }}>
                  {formatRp(simResult.before.dailySafe, true)} → {formatRp(simResult.after.dailySafe, true)}
                </div>
              </div>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--ink)' }}>
              {simResult.reasons.map((r, idx) => (
                <li key={idx}>{r}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Boundaries ("Batasan Kamu Bulan Ini") */}
      {review && review.boundaries.length > 0 && (
        <section className="card">
          <h2 className="section-title" style={{ marginBottom: 12 }}>Batasan & Guardrails Bulan Ini</h2>
          <div className="stack-12">
            {review.boundaries.map((b, i) => (
              <div key={i} className={`boundary-card ${b.level}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10 }}>
                  <span style={{ fontWeight: 750, fontSize: 14 }}>{b.title}</span>
                  <span className="num" style={{ fontWeight: 800, fontSize: 14 }}>{b.value}</span>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ink-2)', marginTop: 4 }}>{b.detail}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Key Findings & Action Plan */}
      {review && (
        <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
          <section className="card">
            <h2 className="section-title" style={{ marginBottom: 12 }}>Temuan Penting</h2>
            <ul className="finding-list">
              {review.key_findings.map((item, i) => (
                <li key={i} className="finding-item">
                  <span className="finding-bullet">{i + 1}</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="card">
            <h2 className="section-title" style={{ marginBottom: 12 }}>Langkah Anti-Impulsif Minggu Ini</h2>
            <ul className="finding-list">
              {review.action_plan.map((item, i) => (
                <li key={i} className="finding-item">
                  <span className="finding-bullet" style={{ background: 'var(--safe-soft)', color: 'var(--safe)' }}>
                    <IconCheck size={13} />
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            {review.reallocation_suggestions.length > 0 && (
              <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--ink-3)', marginBottom: 8 }}>
                  SARAN REALOKASI BULAN DEPAN
                </div>
                <div className="stack-12" style={{ gap: 8 }}>
                  {review.reallocation_suggestions.map((s, idx) => (
                    <div key={idx} style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.5 }}>
                      • {s}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
