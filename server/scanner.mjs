import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { getSettings } from './db.mjs';
import { analyzeDescription } from './categorizer.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ID_MONTH_MAP = {
  jan: '01', januari: '01', january: '01',
  feb: '02', februari: '02', february: '02',
  mar: '03', maret: '03', march: '03',
  apr: '04', april: '04',
  mei: '05', may: '05',
  jun: '06', juni: '06', june: '06',
  jul: '07', juli: '07', july: '07',
  agu: '08', ags: '08', agustus: '08', aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  okt: '10', oktober: '10', oct: '10', october: '10',
  nov: '11', november: '11',
  des: '12', desember: '12', dec: '12', december: '12',
};

function parseIdrToken(raw) {
  let s = String(raw || '').trim().replace(/^rp\.?\s*/i, '').replace(/^idr\s*/i, '');
  // Strip trailing decimal cents like ,00 or .00
  s = s.replace(/[,.]00$/, '');
  // Remove thousand separators (. or , or space)
  const digits = s.replace(/[.,\s]/g, '');
  if (!/^\d{3,10}$/.test(digits)) return 0;
  const val = Number(digits);
  // Filter unlikely phone/receipt serial numbers (> 250jt) or tiny qty (< 500)
  if (val < 500 || val > 250_000_000) return 0;
  return val;
}

/**
 * Parses messy Indonesian receipt or QRIS/m-banking screenshot OCR text
 * into structured amount, description (merchant + items), date, time, account, and line items.
 */
export function parseIndonesianReceiptText(ocrText) {
  const lines = String(ocrText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const fullText = lines.join('\n');
  let amount = 0;
  let bestPriority = -1;

  // 1. Extract Total Amount with priority scoring
  const totalRegex = /\b(grand\s*total|total\s*bayar|total\s*pembayaran|total\s*belanja|total\s*transaksi|jumlah\s*bayar|nominal|amount\s*paid|total|subtotal|tagihan)\b/i;
  const ignoreAmountRegex = /\b(kembali|kembalian|change|tunai\s*diterima|cash\s*tendered|poin|point|saldo|balance|no\.?\s*ref|ref|resi|telp|hp|npwp|id\s*transaksi|va|rekening)\b/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ignoreAmountRegex.test(line) && !totalRegex.test(line)) continue;

    // Look at numbers in this line AND next line (many QRIS screenshots put "Total" on line i and "Rp 45.000" on line i+1)
    const candidateLines = [line];
    if (totalRegex.test(line) && lines[i + 1]) {
      candidateLines.push(lines[i + 1]);
    }

    for (let offset = 0; offset < candidateLines.length; offset++) {
      const target = candidateLines[offset];
      const matches = target.match(/(?:rp\.?|idr)?\s*\d{1,3}(?:[.,]\d{3})+(?:[.,]00)?|\b(?:rp\.?|idr)\s*\d{4,9}\b/gi) || [];
      for (const m of matches) {
        const val = parseIdrToken(m);
        if (!val) continue;
        let prio = 1;
        if (/grand\s*total|total\s*bayar|total\s*pembayaran|nominal|jumlah\s*bayar/i.test(line)) prio = 5;
        else if (/\btotal\b/i.test(line)) prio = 4;
        else if (/rp\.?|idr/i.test(m)) prio = 2.5;
        if (offset === 1) prio -= 0.1;

        if (prio > bestPriority || (prio === bestPriority && val > amount)) {
          bestPriority = prio;
          amount = val;
        }
      }
    }
  }

  // 2. Extract Date (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YY, or "04 Des 2026")
  let date = null;
  const isoMatch = fullText.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  if (!date) {
    const dmyMatch = fullText.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/);
    if (dmyMatch) {
      const [, d, m, yRaw] = dmyMatch;
      const y = yRaw.length === 2 ? `20${yRaw}` : yRaw;
      if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
        date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      }
    }
  }
  if (!date) {
    const textDateMatch = fullText.match(
      /\b(\d{1,2})\s+(jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|mei|may|jun(?:i|e)?|jul(?:i|y)?|agu(?:stus)?|ags|aug(?:ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|des(?:ember)?|dec(?:ember)?)\s+(20\d{2}|\d{2})\b/i
    );
    if (textDateMatch) {
      const [, d, mWord, yRaw] = textDateMatch;
      const m = ID_MONTH_MAP[mWord.toLowerCase()];
      const y = yRaw.length === 2 ? `20${yRaw}` : yRaw;
      if (m) date = `${y}-${m}-${d.padStart(2, '0')}`;
    }
  }

  // 3. Extract Time (HH:MM)
  let time = null;
  const timeMatch = fullText.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)(?::[0-5]\d)?\s*(?:wib|wita|wit)?\b/i);
  if (timeMatch) {
    time = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
  }

  // 4. Extract Payment Account
  let account = null;
  if (/\b(m-?bca|mybca|bca\s*mobile|bca)\b/i.test(fullText)) account = 'BCA';
  else if (/\b(bank\s*jago|jago)\b/i.test(fullText)) account = 'Bank Jago';
  else if (/\b(qris|gopay|go-?pay|ovo|dana|shopeepay)\b/i.test(fullText)) account = 'QRIS / GoPay';
  else if (/\b(visa|mastercard|credit\s*card|kartu\s*kredit)\b/i.test(fullText)) account = 'Kartu Kredit';
  else if (/\b(tunai|cash)\b/i.test(fullText)) account = 'Cash';

  // 5. Extract Merchant & Item hints
  const noiseLine =
    /^(struk|nota|receipt|pembayaran|transaksi|berhasil|sukses|success|payment|qris|m-?bca|mybca|gopay|bank\s*jago|tanggal|date|waktu|time|no\.?\s*ref|ref|id|kasir|cashier|jl\.|jalan|telp|phone|npwp|pt\.|cv\.|terima\s*kasih|thank\s*you|total|subtotal|grand|ppn|tax|pb1|diskon|kembali|tunai|rp\.?\s*\d)/i;

  let merchant = '';
  // Look for explicit "Merchant / Penerima / Tujuan / Ke" label in QRIS/e-wallet screenshots
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(?:merchant|penerima|nama\s*merchant|bayar\s*ke|ke|tujuan|outlet|store)\s*[:\-]?\s*(.*)$/i);
    if (m) {
      const candidate = (m[1] || lines[i + 1] || '').trim();
      if (candidate.length >= 2 && !/^\d+$/.test(candidate)) {
        merchant = candidate;
        break;
      }
    }
  }

  // Otherwise pick the first clean non-noise header line (typical thermal receipt)
  if (!merchant) {
    for (const line of lines.slice(0, 8)) {
      if (line.length < 3 || line.length > 55) continue;
      if (/^[\d\s.,:/-]+$/.test(line)) continue;
      if (noiseLine.test(line)) continue;
      merchant = line;
      break;
    }
  }

  // Extract up to 3 item lines (lines with letters + price that aren't totals/taxes)
  const items = [];
  for (const line of lines) {
    if (line === merchant) continue;
    if (totalRegex.test(line) || ignoreAmountRegex.test(line) || noiseLine.test(line)) continue;
    const itemMatch = line.match(/^([A-Za-z0-9\s&()./'-]{3,38}?)\s+(?:rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+$/i);
    if (itemMatch) {
      const itemName = itemMatch[1].replace(/^\d+\s*[xX]\s*/, '').trim();
      if (itemName.length >= 3 && !/^(ppn|tax|pb1|service|admin|disc)/i.test(itemName)) {
        items.push(itemName);
      }
    }
    if (items.length >= 3) break;
  }

  let description = merchant || items[0] || 'Belanja (Scan Struk)';
  if (merchant && items.length > 0) {
    description = `${merchant} — ${items.slice(0, 2).join(', ')}`;
  }

  return {
    amount,
    description: description.slice(0, 110),
    merchant,
    items,
    date,
    time,
    account,
  };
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

function buildVisionPrompt(categories, accounts) {
  const catList = categories.map((c) => `${c.id}: ${c.name} (${c.group_type})`).join('\n');
  return `Kamu adalah asisten pencatat pengeluaran pribadi berbahasa Indonesia.
Baca foto struk belanja atau screenshot pembayaran (QRIS, m-BCA, Bank Jago, GoPay, GoFood, Shopee, dll) ini dengan teliti.

DAFTAR POS KATEGORI AKTIF PENGGUNA:
${catList}

DAFTAR AKUN PEMBAYARAN:
${accounts.join(', ')}

Tugasmu:
1. Ekstrak nominal TOTAL akhir yang dibayar (bilangan bulat IDR, bukan kembalian/nomor referensi).
2. Buat keterangan ringkas & jelas (nama merchant + 1-2 item utama jika terlihat).
3. Tentukan 1 kategori utama (primary_category_id) yang paling cocok dari daftar di atas.
4. Jika struk jelas mencakup 2 kategori berbeda (misal makan + kopi/nongkrong, atau groceries + snack impulsif), isi juga secondary_category_id dan estimasi secondary_amount (atau 0 jika hanya tag sekunder). Jika hanya 1 kategori, isi secondary_category_id: null dan secondary_amount: 0.
5. Deteksi apakah transaksi cenderung impulsif (is_impulsive: true/false) dan pemicunya jika ya.

Balas HANYA JSON valid:
{
  "amount": 55000,
  "description": "Kopi Kenangan — Es Kopi Susu & Roti",
  "merchant": "Kopi Kenangan",
  "items": ["Es Kopi Susu", "Roti"],
  "date": "YYYY-MM-DD atau null jika tidak terbaca",
  "time": "HH:MM atau null jika tidak terbaca",
  "account": "nama akun paling cocok dari daftar atau null",
  "primary_category_id": 8,
  "secondary_category_id": null,
  "secondary_amount": 0,
  "is_impulsive": false,
  "impulse_trigger": null,
  "reasoning": "1 kalimat singkat kenapa masuk kategori tersebut"
}`;
}

async function scanWithGemini(base64Data, mimeType, prompt, settings) {
  if (!settings.gemini_api_key) throw new Error('Gemini API key belum diisi');
  const model = settings.gemini_model || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.gemini_api_key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(35000),
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } },
          ],
        },
      ],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini Vision HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { parsed: tryParseJson(text), engine: `Gemini Vision (${model})` };
}

async function scanWithOpenAi(base64Data, mimeType, prompt, settings) {
  if (!settings.openai_api_key) throw new Error('OpenAI API key belum diisi');
  const base = (settings.openai_base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.openai_model || 'gpt-4o-mini';
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.openai_api_key}`,
    },
    signal: AbortSignal.timeout(35000),
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      temperature: 0.2,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Data}` } },
          ],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI Vision HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return { parsed: tryParseJson(text), engine: `OpenAI Vision (${model})` };
}

async function scanWithOllama(base64Data, prompt, settings) {
  const visionModel = settings.ollama_vision_model || settings.ollama_model;
  if (!visionModel) throw new Error('Ollama vision model belum diset');
  const url = `${settings.ollama_url.replace(/\/+$/, '')}/api/chat`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(55000),
    body: JSON.stringify({
      model: visionModel,
      stream: false,
      format: 'json',
      messages: [{ role: 'user', content: prompt, images: [base64Data] }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama Vision HTTP ${res.status}`);
  const data = await res.json();
  return { parsed: tryParseJson(data?.message?.content || ''), engine: `Ollama Vision (${visionModel})` };
}

async function runLocalOsOcr(imageBuffer, ext = 'jpg') {
  const tmpFile = path.join(os.tmpdir(), `saku-scan-${crypto.randomBytes(6).toString('hex')}.${ext}`);
  fs.writeFileSync(tmpFile, imageBuffer);

  try {
    // 1. macOS Mac mini: native Apple Vision Neural Engine OCR (zero extra dependencies!)
    if (process.platform === 'darwin') {
      const swiftScript = path.join(ROOT_DIR, 'scripts', 'macos-ocr.swift');
      const { stdout } = await execFileAsync('swift', [swiftScript, tmpFile], { timeout: 25000 });
      return { text: stdout.trim(), engine: 'Apple Vision OCR (Mac mini)' };
    }

    // 2. Linux / fallback: tesseract CLI if installed
    try {
      const { stdout } = await execFileAsync('tesseract', [tmpFile, 'stdout', '-l', 'ind+eng'], { timeout: 20000 });
      return { text: stdout.trim(), engine: 'Tesseract Local OCR' };
    } catch {
      const { stdout } = await execFileAsync('tesseract', [tmpFile, 'stdout'], { timeout: 20000 });
      return { text: stdout.trim(), engine: 'Tesseract Local OCR' };
    }
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

/**
 * Unified Receipt/QRIS Photo Scanner.
 * Accepts either:
 *   - imageBase64 (data URL or raw base64) + mimeType
 *   - rawText (direct OCR text for testing / fallback)
 */
export async function scanReceipt(db, { imageBase64, mimeType = 'image/jpeg', rawText = '' }) {
  const settings = getSettings(db);
  const categories = db
    .prepare('SELECT id, name, group_type, color, icon FROM categories WHERE is_archived = 0 ORDER BY sort_order ASC')
    .all();
  const catIds = new Set(categories.map((c) => c.id));

  let cleanBase64 = '';
  let detectedMime = mimeType;
  if (imageBase64) {
    const m = String(imageBase64).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (m) {
      detectedMime = m[1];
      cleanBase64 = m[2];
    } else {
      cleanBase64 = String(imageBase64).trim();
    }
  }

  let fallbackNotice = null;

  // Tier 1: Try configured Multimodal Vision LLM (Gemini / OpenAI / Ollama Vision)
  if (cleanBase64 && settings.ai_provider !== 'local') {
    const prompt = buildVisionPrompt(categories, settings.accounts);
    try {
      let visionOut = null;
      if (settings.ai_provider === 'gemini' && settings.gemini_api_key) {
        visionOut = await scanWithGemini(cleanBase64, detectedMime, prompt, settings);
      } else if (settings.ai_provider === 'openai' && settings.openai_api_key) {
        visionOut = await scanWithOpenAi(cleanBase64, detectedMime, prompt, settings);
      } else if (settings.ai_provider === 'ollama') {
        visionOut = await scanWithOllama(cleanBase64, prompt, settings);
      }

      if (visionOut?.parsed && (visionOut.parsed.amount || visionOut.parsed.description)) {
        const p = visionOut.parsed;
        const primaryId = catIds.has(Number(p.primary_category_id)) ? Number(p.primary_category_id) : null;
        const secId =
          p.secondary_category_id && catIds.has(Number(p.secondary_category_id)) && Number(p.secondary_category_id) !== primaryId
            ? Number(p.secondary_category_id)
            : null;
        const amount = Math.max(0, Math.round(Number(String(p.amount || 0).replace(/[^\d]/g, ''))));
        const secAmt = secId ? Math.min(Math.max(0, Math.round(Number(p.secondary_amount) || 0)), Math.max(0, amount - 1)) : 0;

        // Enrich with local analyzer if Vision didn't pick a category
        const localGuess = analyzeDescription(db, {
          description: p.description || p.merchant || '',
          amount,
          time: p.time || '',
          accounts: settings.accounts,
        });

        return {
          ok: true,
          engine: visionOut.engine,
          amount,
          description: String(p.description || p.merchant || 'Belanja').trim(),
          merchant: p.merchant || '',
          items: Array.isArray(p.items) ? p.items.map(String) : [],
          date: /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : null,
          time: /^\d{2}:\d{2}$/.test(p.time || '') ? p.time : null,
          account: p.account || localGuess.suggestedAccount || settings.accounts[0] || 'BCA',
          primary_category_id: primaryId || localGuess.primary?.categoryId || categories[0]?.id || null,
          secondary_category_id: secId || (primaryId ? null : localGuess.secondary?.categoryId || null),
          secondary_amount: secAmt,
          is_impulsive: Boolean(p.is_impulsive ?? localGuess.suggestImpulsive),
          impulse_trigger: p.impulse_trigger || localGuess.suggestedTrigger || null,
          reasoning: p.reasoning || localGuess.reasons.join(', ') || 'Diekstrak langsung dari foto struk',
          rawOcrText: '',
          fallbackNotice: null,
        };
      }
    } catch (err) {
      fallbackNotice = `Vision ${settings.ai_provider} gagal (${err.message}), dialihkan ke OCR lokal.`;
    }
  }

  // Tier 2: Local OCR (macOS Apple Vision on Mac mini / Tesseract on Linux) or provided rawText
  let ocrText = String(rawText || '').trim();
  let engine = 'Local Receipt Parser';

  if (!ocrText && cleanBase64) {
    const ext = detectedMime.includes('png') ? 'png' : 'jpg';
    const buf = Buffer.from(cleanBase64, 'base64');
    try {
      const localRes = await runLocalOsOcr(buf, ext);
      ocrText = localRes.text;
      engine = localRes.engine;
    } catch (err) {
      throw new Error(
        `OCR lokal tidak tersedia di mesin ini (${err.message}). Aktifkan Gemini/OpenAI/Ollama Vision di Pengaturan, atau jalankan di Mac mini (Apple Vision OCR bawaan macOS).`
      );
    }
  }

  if (!ocrText) {
    throw new Error('Teks tidak terbaca dari foto. Coba foto struk lebih jelas & terang.');
  }

  const parsed = parseIndonesianReceiptText(ocrText);
  const analysis = analyzeDescription(db, {
    description: `${parsed.description} ${parsed.items.join(' ')}`,
    amount: parsed.amount,
    time: parsed.time || '',
    accounts: settings.accounts,
  });

  // Match account to user's configured list
  let finalAccount = settings.accounts[0] || 'BCA';
  const accCandidate = parsed.account || analysis.suggestedAccount;
  if (accCandidate) {
    const matched = settings.accounts.find((a) => a.toLowerCase().includes(accCandidate.toLowerCase().split(' ')[0]));
    finalAccount = matched || accCandidate;
  }

  return {
    ok: true,
    engine,
    amount: parsed.amount,
    description: parsed.description,
    merchant: parsed.merchant,
    items: parsed.items,
    date: parsed.date,
    time: parsed.time,
    account: finalAccount,
    primary_category_id: analysis.primary?.categoryId || categories[0]?.id || null,
    secondary_category_id: analysis.secondary?.categoryId || null,
    secondary_amount:
      analysis.secondary && parsed.amount > 0
        ? Math.round((parsed.amount * (analysis.secondary.suggestedSplitRatio || 0.4)) / 1000) * 1000
        : 0,
    is_impulsive: analysis.suggestImpulsive,
    impulse_trigger: analysis.suggestedTrigger,
    reasoning:
      analysis.reasons.length > 0
        ? `Terdeteksi ${analysis.reasons.join(', ')}${analysis.secondary ? ` + pos kedua ${analysis.secondary.categoryName}` : ''}`
        : 'Diekstrak dari teks struk',
    rawOcrText: ocrText.slice(0, 1200),
    fallbackNotice,
  };
}
