import { getMonthlyReport } from './analytics.mjs';
import { getSettings } from './db.mjs';

function fmtRp(n) {
  const abs = Math.abs(Math.round(Number(n) || 0));
  const s = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${n < 0 ? '-' : ''}Rp ${s}`;
}

export function buildLocalCoachSummary(report, settings) {
  const { summary, categories, behavior, remainingDays, monthLabel, elapsedDays, totalDays } = report;

  if (summary.txCount === 0) {
    return {
      provider: 'local',
      model: 'Saku Behavioral Engine v1',
      score: 100,
      status_badge: 'Siap Mulai',
      headline: `Belum ada pengeluaran tercatat di ${monthLabel}.`,
      narrative: `Alokasi budget bulananmu saat ini ${fmtRp(summary.totalBudget)} (${fmtRp(summary.idealDailyBudget)}/hari). Mulai catat setiap transaksi termasuk jajan kecil supaya pola pengeluaran dan pemicu impulsif bisa terbaca akurat.`,
      score_breakdown: {
        budget_adherence: 35,
        pace_control: 25,
        wants_balance: 20,
        impulse_control: 20,
      },
      key_findings: [
        `Target batas harian ideal bulan ini adalah ${fmtRp(summary.idealDailyBudget)} per hari.`,
        `Alokasi Needs ${fmtRp(summary.needsAllocated)} dan Wants ${fmtRp(summary.wantsAllocated)}.`,
        `Aturan cooling-off aktif untuk belanja Wants di atas ${fmtRp(settings.cooling_off_threshold)}.`,
      ],
      boundaries: [
        {
          title: 'Batas Harian Aman',
          value: `${fmtRp(summary.dailySafeToSpend)} / hari`,
          detail: `Berlaku untuk ${remainingDays} hari tersisa di ${monthLabel}.`,
          level: 'safe',
        },
        {
          title: 'Aturan Tunda 24 Jam',
          value: `> ${fmtRp(settings.cooling_off_threshold)}`,
          detail: 'Setiap keinginan belanja non-esensial di atas angka ini wajib masuk wishlist dulu 24 jam.',
          level: 'info',
        },
      ],
      action_plan: [
        'Biasakan catat pengeluaran langsung maksimal 1 menit setelah bayar QRIS/transfer.',
        'Tandai transaksi dengan tombol "Impulsif" + pemicunya agar AI Coach bisa bantu mengerem kebiasaan bocor halus.',
        'Cek simulator "Boleh Beli Nggak?" sebelum checkout belanjaan Wants.',
      ],
      reallocation_suggestions: [],
    };
  }

  // 1. Score Calculation (0 - 100)
  // Budget adherence (35 pts)
  const overCats = categories.filter((c) => c.status === 'over');
  const warnCats = categories.filter((c) => c.status === 'warning');
  let budgetPts = 35;
  if (summary.totalBudget > 0) {
    if (summary.budgetUsedPct > 100) {
      budgetPts = Math.max(0, Math.round(35 - (summary.budgetUsedPct - 100) * 1.1 - overCats.length * 4));
    } else if (summary.budgetUsedPct > 85) {
      budgetPts = Math.max(15, Math.round(35 - (summary.budgetUsedPct - 85) * 0.8 - overCats.length * 4));
    } else {
      budgetPts = Math.max(18, 35 - overCats.length * 5);
    }
  }

  // Pace control (25 pts)
  let pacePts = 25;
  if (report.isCurrentMonth && summary.totalBudget > 0) {
    const drift = summary.budgetUsedPct - report.monthElapsedPct;
    if (drift > 0) {
      pacePts = Math.max(0, Math.round(25 - drift * 0.8));
    }
  } else if (summary.budgetUsedPct > 100) {
    pacePts = Math.max(0, Math.round(25 - (summary.budgetUsedPct - 100) * 0.7));
  }

  // Wants balance (20 pts)
  let wantsPts = 20;
  if (summary.wantsPct > settings.wants_cap_percent) {
    wantsPts = Math.max(0, Math.round(20 - (summary.wantsPct - settings.wants_cap_percent) * 0.9));
  }

  // Impulse control (20 pts)
  let impulsePts = 20;
  if (summary.impulsiveRatio > 10) {
    impulsePts = Math.max(0, Math.round(20 - (summary.impulsiveRatio - 10) * 0.65));
  }

  const score = Math.max(0, Math.min(100, budgetPts + pacePts + wantsPts + impulsePts));

  let status_badge = 'Terkendali';
  if (score < 55 || summary.budgetUsedPct >= 100) status_badge = 'Waspada Overbudget';
  else if (score < 78 || summary.paceStatus === 'overpace') status_badge = 'Perlu Rem';

  // 2. Key Findings (specific, data-driven Indonesian)
  const key_findings = [];

  if (summary.totalBudget > 0) {
    const projectedDiff = summary.projectedMonthTotal - summary.totalBudget;
    if (report.isCurrentMonth && projectedDiff > 0) {
      key_findings.push(
        `Kecepatan spending saat ini ${fmtRp(summary.dailyBurnRate)}/hari (${summary.budgetUsedPct}% terpakai di hari ke-${elapsedDays}/${totalDays}). Jika ritme ini berlanjut, akhir bulan berpotensi tembus ${fmtRp(summary.projectedMonthTotal)} (over ${fmtRp(projectedDiff)}).`
      );
    } else if (summary.remainingBudget < 0) {
      key_findings.push(
        `Total spending ${monthLabel} sudah melewati budget sebesar ${fmtRp(Math.abs(summary.remainingBudget))} (${summary.budgetUsedPct}% dari batas ${fmtRp(summary.totalBudget)}).`
      );
    } else {
      key_findings.push(
        `Realisasi spending ${fmtRp(summary.totalSpent)} (${summary.budgetUsedPct}% dari budget ${fmtRp(summary.totalBudget)}). Sisa ruang aman: ${fmtRp(summary.remainingBudget)}.`
      );
    }
  }

  if (overCats.length > 0) {
    const topOver = [...overCats].sort((a, b) => b.percentUsed - a.percentUsed)[0];
    key_findings.push(
      `Ada ${overCats.length} pos yang jebol batas: paling tinggi ${topOver.name} (${topOver.percentUsed}%, over ${fmtRp(Math.abs(topOver.remaining))}).`
    );
  } else if (warnCats.length > 0) {
    const topWarn = [...warnCats].sort((a, b) => b.percentUsed - a.percentUsed)[0];
    key_findings.push(
      `Pos ${topWarn.name} sudah di zona kuning (${topWarn.percentUsed}% terpakai, sisa ${fmtRp(topWarn.remaining)}).`
    );
  }

  if (summary.impulsiveCount > 0) {
    const topTrig = behavior.triggers[0];
    key_findings.push(
      `Tercatat ${summary.impulsiveCount} transaksi impulsif senilai ${fmtRp(summary.impulsiveTotal)} (${summary.impulsiveRatio}% dari total spending). Pemicu terbesar: "${topTrig?.trigger || 'Tidak diketahui'}" (${fmtRp(topTrig?.amount || 0)}).`
    );
  }

  if (summary.wantsPct > settings.wants_cap_percent) {
    key_findings.push(
      `Porsi Wants mencapai ${summary.wantsPct}% (${fmtRp(summary.wantsSpent)}), di atas target batas maksimalmu (${settings.wants_cap_percent}%).`
    );
  }

  // Late night or weekend spike
  const lateNight = behavior.timeOfDay.find((t) => t.bucket.startsWith('Late Night'));
  if (lateNight && lateNight.total > 0 && lateNight.total >= summary.totalSpent * 0.1) {
    key_findings.push(
      `Waspada transaksi larut malam (22:00–05:00): ${lateNight.count}x senilai ${fmtRp(lateNight.total)} — mayoritas rawan keputusan impulsif saat capek.`
    );
  } else if (behavior.weekendShare >= 38) {
    key_findings.push(
      `Pengeluaran akhir pekan (Sabtu–Minggu) menyumbang ${behavior.weekendShare}% (${fmtRp(behavior.weekendTotal)}) dari total bulan ini.`
    );
  }

  if (behavior.latteLeaks.length > 0) {
    const topLeak = behavior.latteLeaks[0];
    key_findings.push(
      `Bocor halus terdeteksi di ${topLeak.category}: ${topLeak.count} transaksi kecil rata-rata ${fmtRp(topLeak.avgAmount)}, total diam-diam mencapai ${fmtRp(topLeak.amount)}.`
    );
  }

  if (report.descriptionInsights?.mismatchSuggestions?.length > 0) {
    const m = report.descriptionInsights.mismatchSuggestions[0];
    key_findings.push(
      `Analisa keterangan menemukan ${report.descriptionInsights.mismatchSuggestions.length} transaksi berpotensi kurang pas posnya (misal "${m.description}" di ${m.currentCategoryName} → lebih cocok ${m.suggestedCategoryName}).`
    );
  } else if (report.descriptionInsights?.topKeywords?.length > 0) {
    const kw = report.descriptionInsights.topKeywords[0];
    if (kw.count >= 2) {
      key_findings.push(
        `Kata kunci paling sering muncul di keterangan: "${kw.keyword}" (${kw.count}x, total ${fmtRp(kw.totalAmount)}).`
      );
    }
  }

  // 3. Concrete Boundaries ("Batasan")
  const boundaries = [
    {
      title: 'Batas Harian Aman (Safe-to-Spend)',
      value: summary.remainingBudget > 0 ? `${fmtRp(summary.dailySafeToSpend)} / hari` : 'Rp 0 (Mode Hemat Ketat)',
      detail:
        summary.remainingBudget > 0
          ? `Maksimal belanja rata-rata untuk ${remainingDays} hari tersisa agar tidak overbudget.`
          : 'Budget bulan ini sudah habis. Hentikan seluruh pos Wants sampai gajian berikutnya.',
      level: summary.remainingBudget <= 0 ? 'over' : summary.dailySafeToSpend < summary.idealDailyBudget * 0.7 ? 'warning' : 'safe',
    },
    {
      title: 'Aturan Tunda 24 Jam (Cooling-Off)',
      value: `Wants > ${fmtRp(settings.cooling_off_threshold)}`,
      detail: 'Jangan langsung checkout. Simpan di catatan selama 24 jam — 70% dorongan impulsif hilang keesokan harinya.',
      level: 'info',
    },
  ];

  // Add top tight pos boundaries
  const tightCats = [...categories]
    .filter((c) => c.allocated > 0 && c.percentUsed >= 70)
    .sort((a, b) => b.percentUsed - a.percentUsed)
    .slice(0, 3);

  for (const c of tightCats) {
    boundaries.push({
      title: `Rem Pos ${c.name}`,
      value: c.remaining > 0 ? `Sisa ${fmtRp(c.remaining)}` : `Over ${fmtRp(Math.abs(c.remaining))}`,
      detail:
        c.remaining > 0
          ? `Terpakai ${c.percentUsed}%. Jatah aman tinggal ${fmtRp(c.dailySafe)}/hari.`
          : `Sudah tembus ${c.percentUsed}% dari alokasi ${fmtRp(c.allocated)}. Freeze transaksi di pos ini dulu.`,
      level: c.status,
    });
  }

  // 4. Tailored Anti-Impulse Action Plan
  const action_plan = [];
  const topTriggerName = behavior.triggers[0]?.trigger || '';
  if (topTriggerName.includes('Promo')) {
    action_plan.push('Matikan notifikasi promo e-commerce & unfollow akun racun belanja. Ingat: diskon 50% untuk barang tidak butuh tetap boros 100%.');
  }
  if (topTriggerName.includes('Late Night') || (lateNight && lateNight.total > 0)) {
    action_plan.push('Pasang "Jam Malam Belanja" pukul 21:30 — dilarang buka marketplace/GoFood setelah jam tersebut.');
  }
  if (topTriggerName.includes('Laper') || topTriggerName.includes('Malas')) {
    action_plan.push('Siapkan stok camilan/kopi & lauk praktis di rumah agar tidak refleks pesan delivery saat lapar atau bosan.');
  }
  if (topTriggerName.includes('Nongkrong')) {
    action_plan.push('Tetapkan budget nongkrong mingguan tunai/e-wallet terpisah — begitu habis, ajak teman aktivitas low-cost.');
  }
  if (topTriggerName.includes('Stress')) {
    action_plan.push('Ganti "self-reward belanja" dengan reward gratis (jalan kaki, olahraga, tidur cukup, nonton film di rumah).');
  }

  const qrisAcc = behavior.accounts.find((a) => /qris|gopay|ovo|dana|shopeepay/i.test(a.account));
  if (qrisAcc && qrisAcc.share >= 30) {
    action_plan.push(
      `Transaksi lewat ${qrisAcc.account} menyumbang ${qrisAcc.share}% (${fmtRp(qrisAcc.amount)}). Top-up hanya 1x seminggu sebesar jatah mingguan agar ada "friksi" alami saat saldo menipis.`
    );
  }
  if (action_plan.length < 3) {
    action_plan.push('Gunakan fitur simulator "Boleh Beli Nggak?" sebelum transaksi Wants agar dampak ke sisa harian langsung terlihat.');
    action_plan.push('Review pos warna kuning setiap hari Minggu malam selama 3 menit sebelum minggu baru mulai.');
  }

  // 5. Reallocation suggestions
  const reallocation_suggestions = [];
  const surplusCats = categories
    .filter((c) => c.allocated >= 200000 && c.percentUsed < 45 && c.remaining >= 150000)
    .sort((a, b) => b.remaining - a.remaining);
  for (const oc of overCats.slice(0, 2)) {
    const donor = surplusCats.find((s) => s.id !== oc.id);
    if (donor) {
      const shiftAmt = Math.min(Math.abs(oc.remaining), Math.round(donor.remaining * 0.5));
      reallocation_suggestions.push(
        `Bulan depan, pertimbangkan evaluasi pos ${oc.name} (over ${fmtRp(Math.abs(oc.remaining))}) — jika memang kebutuhan rutin, geser sekitar ${fmtRp(shiftAmt)} dari pos ${donor.name} yang masih longgar (${donor.percentUsed}%).`
      );
    } else {
      reallocation_suggestions.push(
        `Pos ${oc.name} melewati batas ${fmtRp(oc.allocated)}. Tetapkan hard-cap mingguan ${fmtRp(Math.round(oc.allocated / 4))}/minggu bulan depan.`
      );
    }
  }

  const headline =
    status_badge === 'Terkendali'
      ? `Spending ${monthLabel} cukup disiplin — tetap jaga ritme di bawah ${fmtRp(summary.dailySafeToSpend)}/hari.`
      : status_badge === 'Perlu Rem'
      ? `Ritme spending ${monthLabel} mulai ngebut — waktunya rem pos Wants & transaksi impulsif.`
      : `Peringatan: spending ${monthLabel} melewati jalur aman — aktifkan mode rem ketat sekarang.`;

  const narrative = `Dari total budget ${fmtRp(summary.totalBudget)}, kamu sudah membelanjakan ${fmtRp(summary.totalSpent)} (${summary.budgetUsedPct}%) lewat ${summary.txCount} transaksi. Komposisi Needs ${summary.needsPct}% vs Wants ${summary.wantsPct}%, dengan rasio impulsif ${summary.impulsiveRatio}%. Fokus utama untuk ${remainingDays} hari ke depan adalah menjaga pengeluaran harian maksimal ${fmtRp(summary.dailySafeToSpend)}/hari.`;

  return {
    provider: 'local',
    model: 'Saku Behavioral Engine v1',
    score,
    status_badge,
    headline,
    narrative,
    score_breakdown: {
      budget_adherence: budgetPts,
      pace_control: pacePts,
      wants_balance: wantsPts,
      impulse_control: impulsePts,
    },
    key_findings: key_findings.slice(0, 5),
    boundaries,
    action_plan: action_plan.slice(0, 4),
    reallocation_suggestions,
  };
}

function buildLlmPrompt(report, localBaseline, settings) {
  const compactData = {
    month: report.monthLabel,
    elapsedDays: report.elapsedDays,
    totalDays: report.totalDays,
    remainingDays: report.remainingDays,
    totalBudget: report.summary.totalBudget,
    totalSpent: report.summary.totalSpent,
    remainingBudget: report.summary.remainingBudget,
    dailyBurnRate: report.summary.dailyBurnRate,
    dailySafeToSpend: report.summary.dailySafeToSpend,
    projectedMonthTotal: report.summary.projectedMonthTotal,
    needsPct: report.summary.needsPct,
    wantsPct: report.summary.wantsPct,
    wantsCapPercent: settings.wants_cap_percent,
    impulsiveTotal: report.summary.impulsiveTotal,
    impulsiveCount: report.summary.impulsiveCount,
    impulsiveRatio: report.summary.impulsiveRatio,
    coolingOffThreshold: settings.cooling_off_threshold,
    categories: report.categories.map((c) => ({
      name: c.name,
      group: c.group_type,
      allocated: c.allocated,
      spent: c.spent,
      percentUsed: c.percentUsed,
      impulsiveSpent: c.impulsiveSpent,
    })),
    topTriggers: report.behavior.triggers.slice(0, 5),
    timeOfDay: report.behavior.timeOfDay,
    latteLeaks: report.behavior.latteLeaks.slice(0, 4),
    recentImpulsiveTx: report.recentTransactions
      .filter((t) => t.is_impulsive)
      .slice(0, 6)
      .map((t) => ({ desc: t.description, cat: t.category_name, amount: t.amount, trigger: t.impulse_trigger, time: t.time })),
  };

  return `Kamu adalah personal spending coach berbahasa Indonesia yang tajam, suportif, tidak menggurui, dan sangat konkret dengan angka Rupiah.
Analisis data pengeluaran bulanan pengguna berikut dan berikan saran agar lebih efektif, tidak impulsif, dan tahu batasan jelas.

DATA SPENDING:
${JSON.stringify(compactData, null, 2)}

BASELINE SCORE: ${localBaseline.score}/100

Balas HANYA dalam JSON valid (tanpa markdown fence) dengan struktur tepat seperti ini:
{
  "headline": "1 kalimat ringkas diagnosis bulan ini",
  "narrative": "2-3 kalimat ringkasan hangat tapi tegas menyebut angka Rp spesifik",
  "key_findings": ["3 sampai 5 temuan paling penting dengan angka Rp & nama pos"],
  "action_plan": ["3 sampai 4 langkah konkret anti-impulsif yang bisa langsung dilakukan minggu ini"],
  "reallocation_suggestions": ["1 sampai 2 saran penyesuaian budget pos bulan depan"]
}`;
}

function tryParseJson(text) {
  if (!text) return null;
  const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callOllama(prompt, settings) {
  const url = `${settings.ollama_url.replace(/\/+$/, '')}/api/chat`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      model: settings.ollama_model,
      stream: false,
      format: 'json',
      messages: [
        { role: 'system', content: 'You are a concise Indonesian personal spending coach. Always output valid JSON.' },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const data = await res.json();
  return { text: data?.message?.content || '', model: settings.ollama_model };
}

async function callGemini(prompt, settings) {
  if (!settings.gemini_api_key) throw new Error('Gemini API key belum diisi');
  const model = settings.gemini_model || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.gemini_api_key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { text, model };
}

async function callOpenAi(prompt, settings) {
  if (!settings.openai_api_key) throw new Error('OpenAI API key belum diisi');
  const base = (settings.openai_base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.openai_model || 'gpt-4o-mini';
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.openai_api_key}`,
    },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      temperature: 0.4,
      messages: [
        { role: 'system', content: 'You are a concise Indonesian personal spending coach. Always output valid JSON.' },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return { text, model };
}

export async function generateAiReview(db, monthKey, requestedProvider) {
  // Read the ledger and its bank provenance in one snapshot. A concurrent
  // deletion must not remove a privacy flag after totals have been read.
  let report;
  db.exec('SAVEPOINT coach_report');
  try {
    report = getMonthlyReport(db, monthKey);
  } catch (error) {
    db.exec('ROLLBACK TO coach_report');
    throw error;
  } finally {
    db.exec('RELEASE coach_report');
  }
  const settings = getSettings(db);
  const local = buildLocalCoachSummary(report, settings);
  const provider = requestedProvider || settings.ai_provider || 'local';

  let result = local;
  let fallbackNotice = null;

  // The six-month report can contain bank data even in a manual-only month.
  // Gate before building any prompt, including explicit provider overrides.
  if (provider !== 'local' && report.hasStatementData) {
    fallbackNotice = 'Laporan mencakup mutasi bank. Analisis dilakukan di Saku secara lokal.';
  } else if (provider !== 'local' && report.summary.txCount > 0) {
    try {
      const prompt = buildLlmPrompt(report, local, settings);
      let llmOut;
      if (provider === 'ollama') llmOut = await callOllama(prompt, settings);
      else if (provider === 'gemini') llmOut = await callGemini(prompt, settings);
      else if (provider === 'openai') llmOut = await callOpenAi(prompt, settings);

      const parsed = tryParseJson(llmOut?.text);
      if (parsed && parsed.headline && parsed.narrative) {
        result = {
          ...local,
          provider,
          model: llmOut.model,
          headline: String(parsed.headline),
          narrative: String(parsed.narrative),
          key_findings: Array.isArray(parsed.key_findings) && parsed.key_findings.length > 0 ? parsed.key_findings.map(String) : local.key_findings,
          action_plan: Array.isArray(parsed.action_plan) && parsed.action_plan.length > 0 ? parsed.action_plan.map(String) : local.action_plan,
          reallocation_suggestions:
            Array.isArray(parsed.reallocation_suggestions) ? parsed.reallocation_suggestions.map(String) : local.reallocation_suggestions,
        };
      } else {
        fallbackNotice = `Respons ${provider} tidak berbentuk JSON valid, menampilkan analisis lokal.`;
      }
    } catch (err) {
      fallbackNotice = `Provider ${provider} tidak dapat dihubungi (${err.message}). Menampilkan analisis lokal otomatis.`;
    }
  }

  const finalPayload = { ...result, fallbackNotice, generatedAt: new Date().toISOString() };

  db.prepare(`
    INSERT INTO ai_reviews (month_key, provider, model, summary_json)
    VALUES (?, ?, ?, ?)
  `).run(report.monthKey, finalPayload.provider, finalPayload.model || '', JSON.stringify(finalPayload));

  return finalPayload;
}

export function simulatePurchase(db, { monthKey, categoryId, amount, description }) {
  const report = getMonthlyReport(db, monthKey);
  const settings = getSettings(db);
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  const cat = report.categories.find((c) => c.id === Number(categoryId));

  if (!cat || amt <= 0) {
    throw new Error('Pilih pos pengeluaran dan masukkan nominal yang valid.');
  }

  const newCatSpent = cat.spent + amt;
  const newCatPct = cat.allocated > 0 ? Math.round((newCatSpent / cat.allocated) * 1000) / 10 : 100;
  const newCatRemaining = cat.allocated - newCatSpent;

  const newTotalSpent = report.summary.totalSpent + amt;
  const newTotalRemaining = report.summary.totalBudget - newTotalSpent;
  const newDailySafe = newTotalRemaining > 0 ? Math.floor(newTotalRemaining / report.remainingDays) : 0;
  const daysOfBudgetEaten =
    report.summary.idealDailyBudget > 0 ? Math.round((amt / report.summary.idealDailyBudget) * 10) / 10 : 0;

  let verdict = 'AMAN';
  let verdictTitle = 'Masih dalam batas aman';
  const reasons = [];

  if (newTotalRemaining < 0 || newCatRemaining < 0) {
    verdict = 'TAHAN_DULU';
    verdictTitle = 'Tahan dulu — bakal jebol batas!';
    if (newCatRemaining < 0) {
      reasons.push(`Pos ${cat.name} akan tembus ${newCatPct}% (over ${fmtRp(Math.abs(newCatRemaining))}).`);
    }
    if (newTotalRemaining < 0) {
      reasons.push(`Total budget bulananmu akan minus ${fmtRp(Math.abs(newTotalRemaining))}.`);
    }
  } else if (
    (cat.group_type === 'Wants' && amt >= settings.cooling_off_threshold) ||
    newCatPct >= 85 ||
    newDailySafe < report.summary.idealDailyBudget * 0.65
  ) {
    verdict = 'PIKIR_24_JAM';
    verdictTitle = 'Pikir dulu 24 jam sebelum beli';
    if (cat.group_type === 'Wants' && amt >= settings.cooling_off_threshold) {
      reasons.push(`Nominal ini di atas batas cooling-off Wants (${fmtRp(settings.cooling_off_threshold)}).`);
    }
    if (newCatPct >= 85) {
      reasons.push(`Pos ${cat.name} akan melonjak dari ${cat.percentUsed}% ke ${newCatPct}%.`);
    }
    if (newDailySafe < report.summary.idealDailyBudget * 0.65) {
      reasons.push(`Jatah harian amanmu turun dari ${fmtRp(report.summary.dailySafeToSpend)} jadi ${fmtRp(newDailySafe)}/hari.`);
    }
  } else {
    reasons.push(`Pos ${cat.name} masih di ${newCatPct}% (sisa ${fmtRp(newCatRemaining)}).`);
    reasons.push(`Jatah harian aman masih sehat di ${fmtRp(newDailySafe)}/hari.`);
  }

  return {
    verdict,
    verdictTitle,
    description: description || cat.name,
    categoryName: cat.name,
    groupType: cat.group_type,
    amount: amt,
    before: {
      catPct: cat.percentUsed,
      catRemaining: cat.remaining,
      dailySafe: report.summary.dailySafeToSpend,
    },
    after: {
      catPct: newCatPct,
      catRemaining: newCatRemaining,
      totalRemaining: newTotalRemaining,
      dailySafe: newDailySafe,
    },
    daysOfBudgetEaten,
    reasons,
  };
}
