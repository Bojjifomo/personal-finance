/**
 * Smart Indonesian Spending Description Categorizer & Misclassification Auditor.
 * Combines:
 *   1) Personal transaction history learning from SQLite
 *   2) Rich Indonesian merchant & keyword rules
 *   3) Dual-category detection (Primary + Secondary pos)
 *   4) Impulse & trigger detection
 */

const CATEGORY_RULES = [
  {
    target: 'Coffee & Nongkrong',
    aliases: ['coffee', 'kopi', 'nongkrong', 'cafe', 'hangout', 'jajan'],
    keywords: [
      { kw: 'starbucks', w: 5 },
      { kw: 'kenangan', w: 5 },
      { kw: 'kopi kenangan', w: 6 },
      { kw: 'fore coffee', w: 6 },
      { kw: 'fore', w: 4 },
      { kw: 'tuku', w: 5 },
      { kw: 'janji jiwa', w: 5 },
      { kw: 'point coffee', w: 5 },
      { kw: 'tomoro', w: 5 },
      { kw: 'arabica', w: 5 },
      { kw: 'matcha', w: 4 },
      { kw: 'latte', w: 4 },
      { kw: 'americano', w: 4 },
      { kw: 'cappuccino', w: 4 },
      { kw: 'espresso', w: 4 },
      { kw: 'kopi', w: 4 },
      { kw: 'coffee', w: 4 },
      { kw: 'boba', w: 4 },
      { kw: 'chatime', w: 5 },
      { kw: 'mixue', w: 4 },
      { kw: 'haus', w: 3 },
      { kw: 'cafe', w: 4 },
      { kw: 'kafe', w: 4 },
      { kw: 'nongkrong', w: 5 },
      { kw: 'hangout', w: 5 },
      { kw: 'brunch', w: 4 },
      { kw: 'pastry', w: 3.5 },
      { kw: 'croissant', w: 3.5 },
      { kw: 'dessert', w: 3.5 },
      { kw: 'gelato', w: 4 },
      { kw: 'es krim', w: 3.5 },
      { kw: 'bar', w: 3.5 },
      { kw: 'cocktail', w: 5 },
      { kw: 'beer', w: 4 },
      { kw: 'bir', w: 4 },
    ],
  },
  {
    target: 'Food',
    aliases: ['food', 'makan', 'makanan', 'kuliner', 'dining'],
    keywords: [
      { kw: 'gofood', w: 4.5 },
      { kw: 'grabfood', w: 4.5 },
      { kw: 'shopeefood', w: 4.5 },
      { kw: 'warteg', w: 5 },
      { kw: 'padang', w: 5 },
      { kw: 'nasi', w: 4 },
      { kw: 'makan siang', w: 5 },
      { kw: 'makan malam', w: 5 },
      { kw: 'sarapan', w: 5 },
      { kw: 'breakfast', w: 4.5 },
      { kw: 'lunch', w: 4.5 },
      { kw: 'dinner', w: 4.5 },
      { kw: 'makan', w: 4 },
      { kw: 'ayam', w: 4 },
      { kw: 'bakso', w: 4.5 },
      { kw: 'mie', w: 4 },
      { kw: 'mi ayam', w: 4.5 },
      { kw: 'ramen', w: 4.5 },
      { kw: 'sushi', w: 4.5 },
      { kw: 'sate', w: 4.5 },
      { kw: 'soto', w: 4.5 },
      { kw: 'pecel', w: 4.5 },
      { kw: 'geprek', w: 4.5 },
      { kw: 'burger', w: 4 },
      { kw: 'pizza', w: 4 },
      { kw: 'martabak', w: 4 },
      { kw: 'seblak', w: 4 },
      { kw: 'dimsum', w: 4 },
      { kw: 'hokben', w: 5 },
      { kw: 'mcd', w: 5 },
      { kw: 'mcdonald', w: 5 },
      { kw: 'kfc', w: 5 },
      { kw: 'solaria', w: 5 },
      { kw: 'yoshinoya', w: 5 },
      { kw: 'marugame', w: 5 },
      { kw: 'roti', w: 3.5 },
      { kw: 'bakery', w: 3.5 },
      { kw: 'sayur', w: 4 },
      { kw: 'buah', w: 4 },
      { kw: 'lauk', w: 4 },
      { kw: 'meal prep', w: 5 },
      { kw: 'groceries', w: 4 },
      { kw: 'resto', w: 4 },
      { kw: 'restoran', w: 4 },
      { kw: 'warung', w: 4 },
      { kw: 'kantin', w: 4.5 },
      { kw: 'snack', w: 3 },
      { kw: 'camilan', w: 3 },
    ],
  },
  {
    target: 'Transportation',
    aliases: ['transport', 'transportation', 'bensin', 'ojol', 'commute'],
    keywords: [
      { kw: 'goride', w: 5.5 },
      { kw: 'gocar', w: 5.5 },
      { kw: 'gojek', w: 4.5 },
      { kw: 'grabcar', w: 5.5 },
      { kw: 'grabbike', w: 5.5 },
      { kw: 'grab', w: 3.5 },
      { kw: 'bluebird', w: 5.5 },
      { kw: 'taksi', w: 5 },
      { kw: 'taxi', w: 5 },
      { kw: 'pertamax', w: 6 },
      { kw: 'pertalite', w: 6 },
      { kw: 'pertamina', w: 5.5 },
      { kw: 'shell', w: 5 },
      { kw: 'spbu', w: 5.5 },
      { kw: 'bensin', w: 5.5 },
      { kw: 'bbm', w: 5 },
      { kw: 'parkir', w: 5 },
      { kw: 'e-toll', w: 5.5 },
      { kw: 'etoll', w: 5.5 },
      { kw: 'flazz', w: 4 },
      { kw: 'tol', w: 4.5 },
      { kw: 'mrt', w: 5 },
      { kw: 'lrt', w: 5 },
      { kw: 'krl', w: 5 },
      { kw: 'commuter', w: 5 },
      { kw: 'transjakarta', w: 5.5 },
      { kw: 'busway', w: 5 },
      { kw: 'kereta', w: 5 },
      { kw: 'kai', w: 4.5 },
      { kw: 'whoosh', w: 5 },
      { kw: 'cuci mobil', w: 5 },
      { kw: 'cuci motor', w: 5 },
      { kw: 'bengkel', w: 5 },
      { kw: 'oli', w: 4.5 },
      { kw: 'tambal ban', w: 5 },
    ],
  },
  {
    target: 'Supplies',
    aliases: ['supplies', 'kebutuhan', 'groceries', 'rumah', 'household'],
    keywords: [
      { kw: 'indomaret', w: 4.5 },
      { kw: 'alfamart', w: 4.5 },
      { kw: 'alfamidi', w: 4.5 },
      { kw: 'superindo', w: 5 },
      { kw: 'hypermart', w: 5 },
      { kw: 'ranch market', w: 5 },
      { kw: 'farmers market', w: 5 },
      { kw: 'supermarket', w: 5 },
      { kw: 'minimarket', w: 4.5 },
      { kw: 'sabun', w: 5 },
      { kw: 'shampo', w: 5 },
      { kw: 'shampoo', w: 5 },
      { kw: 'odol', w: 5 },
      { kw: 'tisu', w: 5 },
      { kw: 'tissue', w: 5 },
      { kw: 'detergen', w: 5 },
      { kw: 'laundry', w: 5 },
      { kw: 'toiletries', w: 5.5 },
      { kw: 'galon', w: 5 },
      { kw: 'aqua', w: 4 },
      { kw: 'token listrik', w: 5.5 },
      { kw: 'pln', w: 5 },
      { kw: 'listrik', w: 5 },
      { kw: 'air pdam', w: 5 },
      { kw: 'gas elpiji', w: 5 },
      { kw: 'skincare', w: 4 },
      { kw: 'apotek', w: 4.5 },
      { kw: 'obat', w: 4.5 },
      { kw: 'vitamin', w: 4 },
      { kw: 'guardian', w: 4.5 },
      { kw: 'watsons', w: 4.5 },
      { kw: 'belanja bulanan', w: 5.5 },
    ],
  },
  {
    target: 'Pulsa',
    aliases: ['pulsa', 'paket data', 'kuota', 'internet', 'wifi', 'telkom'],
    keywords: [
      { kw: 'pulsa', w: 6 },
      { kw: 'paket data', w: 6 },
      { kw: 'kuota', w: 5.5 },
      { kw: 'telkomsel', w: 5.5 },
      { kw: 'by.u', w: 5.5 },
      { kw: 'byu', w: 5 },
      { kw: 'indosat', w: 5.5 },
      { kw: 'xl axiata', w: 5.5 },
      { kw: 'smartfren', w: 5.5 },
      { kw: 'indihome', w: 5.5 },
      { kw: 'biznet', w: 5.5 },
      { kw: 'firstmedia', w: 5.5 },
      { kw: 'myrepublic', w: 5.5 },
      { kw: 'wifi', w: 5 },
      { kw: 'internet', w: 5 },
      { kw: 'pascabayar', w: 5.5 },
    ],
  },
  {
    target: 'Family',
    aliases: ['family', 'keluarga', 'ortu', 'orang tua', 'mama', 'papa'],
    keywords: [
      { kw: 'orang tua', w: 6 },
      { kw: 'ortu', w: 6 },
      { kw: 'mama', w: 5.5 },
      { kw: 'ibu', w: 5 },
      { kw: 'papa', w: 5.5 },
      { kw: 'ayah', w: 5.5 },
      { kw: 'bapak', w: 5 },
      { kw: 'keluarga', w: 5.5 },
      { kw: 'family', w: 5.5 },
      { kw: 'adik', w: 5 },
      { kw: 'kakak', w: 5 },
      { kw: 'istri', w: 5 },
      { kw: 'suami', w: 5 },
      { kw: 'anak', w: 4.5 },
      { kw: 'kirim bulanan', w: 5.5 },
      { kw: 'uang bulanan', w: 5 },
    ],
  },
  {
    target: 'Bank Admin',
    aliases: ['bank admin', 'admin', 'biaya admin', 'bank'],
    keywords: [
      { kw: 'admin bank', w: 6 },
      { kw: 'biaya admin', w: 6 },
      { kw: 'biaya transfer', w: 6 },
      { kw: 'bi-fast', w: 5.5 },
      { kw: 'bifast', w: 5.5 },
      { kw: 'topup fee', w: 5.5 },
      { kw: 'top up fee', w: 5.5 },
      { kw: 'materai', w: 5 },
      { kw: 'annual fee', w: 5.5 },
      { kw: 'bunga kartu', w: 5.5 },
      { kw: 'admin bulanan', w: 6 },
    ],
  },
  {
    target: 'Shopping',
    aliases: ['shopping', 'belanja', 'fashion', 'ecommerce', 'marketplace'],
    keywords: [
      { kw: 'shopee', w: 4.5 },
      { kw: 'tokopedia', w: 4.5 },
      { kw: 'lazada', w: 4.5 },
      { kw: 'blibli', w: 4.5 },
      { kw: 'tiktok shop', w: 5 },
      { kw: 'zalora', w: 5 },
      { kw: 'uniqlo', w: 5.5 },
      { kw: 'zara', w: 5.5 },
      { kw: 'h&m', w: 5.5 },
      { kw: 'nike', w: 5 },
      { kw: 'adidas', w: 5 },
      { kw: 'sepatu', w: 5 },
      { kw: 'baju', w: 5 },
      { kw: 'kaos', w: 5 },
      { kw: 'celana', w: 5 },
      { kw: 'jaket', w: 5 },
      { kw: 'tas', w: 4.5 },
      { kw: 'parfum', w: 5 },
      { kw: 'gadget', w: 5 },
      { kw: 'aksesoris', w: 4.5 },
      { kw: 'casing', w: 4.5 },
      { kw: 'desk setup', w: 5 },
      { kw: 'flash sale', w: 5 },
      { kw: 'checkout', w: 4 },
      { kw: 'kado', w: 4 },
      { kw: 'hadiah', w: 4 },
    ],
  },
  {
    target: 'Entertainment',
    aliases: ['entertainment', 'hiburan', 'bioskop', 'game', 'hobi'],
    keywords: [
      { kw: 'bioskop', w: 6 },
      { kw: 'xxi', w: 6 },
      { kw: 'cgv', w: 6 },
      { kw: 'cinepolis', w: 6 },
      { kw: 'imax', w: 6 },
      { kw: 'nonton', w: 5 },
      { kw: 'konser', w: 6 },
      { kw: 'tiket', w: 4 },
      { kw: 'steam', w: 5.5 },
      { kw: 'playstation', w: 5.5 },
      { kw: 'nintendo', w: 5.5 },
      { kw: 'game', w: 4.5 },
      { kw: 'gacha', w: 5.5 },
      { kw: 'topup game', w: 5.5 },
      { kw: 'karaoke', w: 5.5 },
      { kw: 'billiard', w: 5.5 },
      { kw: 'padel', w: 5 },
      { kw: 'badminton', w: 5 },
      { kw: 'gym', w: 4.5 },
      { kw: 'lari', w: 4 },
      { kw: 'racepack', w: 5.5 },
    ],
  },
  {
    target: 'Subscriptions',
    aliases: ['subscriptions', 'langganan', 'subs'],
    keywords: [
      { kw: 'spotify', w: 6 },
      { kw: 'netflix', w: 6 },
      { kw: 'youtube premium', w: 6 },
      { kw: 'youtube', w: 4.5 },
      { kw: 'icloud', w: 6 },
      { kw: 'apple one', w: 6 },
      { kw: 'apple music', w: 6 },
      { kw: 'google one', w: 6 },
      { kw: 'chatgpt', w: 6 },
      { kw: 'claude', w: 5.5 },
      { kw: 'openai', w: 5.5 },
      { kw: 'disney', w: 5.5 },
      { kw: 'vidio', w: 5 },
      { kw: 'canva', w: 5.5 },
      { kw: 'notion', w: 5.5 },
      { kw: 'langganan', w: 5.5 },
      { kw: 'subscription', w: 6 },
      { kw: 'membership', w: 5 },
    ],
  },
  {
    target: 'Biaya Lain-lain',
    aliases: ['biaya lain', 'lain-lain', 'misc', 'others'],
    keywords: [
      { kw: 'fotokopi', w: 4.5 },
      { kw: 'print', w: 4 },
      { kw: 'service', w: 3.5 },
      { kw: 'kurir', w: 4 },
      { kw: 'jne', w: 4.5 },
      { kw: 'j&t', w: 4.5 },
      { kw: 'sicepat', w: 4.5 },
      { kw: 'ongkir', w: 4 },
      { kw: 'donasi', w: 4.5 },
      { kw: 'sedekah', w: 4.5 },
      { kw: 'iuran', w: 4.5 },
      { kw: 'potong rambut', w: 4.5 },
      { kw: 'barbershop', w: 4.5 },
    ],
  },
];

const IMPULSE_SIGNALS = [
  { kw: 'flash sale', trigger: 'Promo / Diskon' },
  { kw: 'diskon', trigger: 'Promo / Diskon' },
  { kw: 'promo', trigger: 'Promo / Diskon' },
  { kw: 'tanggal kembar', trigger: 'Promo / Diskon' },
  { kw: 'checkout', trigger: 'Promo / Diskon' },
  { kw: 'ngidam', trigger: 'Laper / Bosen' },
  { kw: 'iseng', trigger: 'Laper / Bosen' },
  { kw: 'bosen', trigger: 'Laper / Bosen' },
  { kw: 'boba', trigger: 'Laper / Bosen' },
  { kw: 'mixue', trigger: 'Laper / Bosen' },
  { kw: 'martabak', trigger: 'Late Night' },
  { kw: 'tengah malam', trigger: 'Late Night' },
  { kw: 'larut malam', trigger: 'Late Night' },
  { kw: 'nongkrong', trigger: 'Nongkrong / FOMO' },
  { kw: 'fomo', trigger: 'Nongkrong / FOMO' },
  { kw: 'traktir', trigger: 'Nongkrong / FOMO' },
  { kw: 'malas masak', trigger: 'Malas Masak' },
  { kw: 'mager', trigger: 'Malas Masak' },
  { kw: 'gofood', trigger: 'Malas Masak' },
  { kw: 'grabfood', trigger: 'Malas Masak' },
  { kw: 'shopeefood', trigger: 'Malas Masak' },
  { kw: 'self reward', trigger: 'Stress / Reward' },
  { kw: 'reward', trigger: 'Stress / Reward' },
  { kw: 'capek', trigger: 'Stress / Reward' },
  { kw: 'gacha', trigger: 'Stress / Reward' },
];

const ACCOUNT_SIGNALS = [
  { pattern: /\b(m-?bca|bca|flazz)\b/i, account: 'BCA' },
  { pattern: /\b(bank\s*jago|jago)\b/i, account: 'Bank Jago' },
  { pattern: /\b(qris|gopay|go-?pay|ovo|dana|shopeepay|linkaja)\b/i, account: 'QRIS / GoPay' },
  { pattern: /\b(kartu\s*kredit|credit\s*card|visa|mastercard|\bcc\b)\b/i, account: 'Kartu Kredit' },
  { pattern: /\b(cash|tunai)\b/i, account: 'Cash' },
];

const STOPWORDS = new Set([
  'dan', 'yang', 'di', 'ke', 'dari', 'untuk', 'buat', 'beli', 'bayar', 'uang', 'biaya',
  'bulan', 'bulanan', 'hari', 'ini', 'kemarin', 'sama', 'dengan', 'pakai', 'via', 'total',
  'rp', 'idr', 'plus', 'lagi', 'aja', 'saja', 'bareng', 'karena', 'sudah', 'udah', 'pengeluaran',
  'transaksi', 'pembayaran', 'str', 'struk', 'nota', 'the', 'and', 'for', 'with',
]);

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.&/-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function keywordMatches(normText, kw) {
  if (kw.includes(' ') || kw.includes('.') || kw.includes('-') || kw.includes('&')) {
    return normText.includes(kw);
  }
  const re = new RegExp(`(?:^|\\s|/|&|-)${escapeRegExp(kw)}(?:$|\\s|/|&|-)`, 'i');
  return re.test(normText);
}

function findMatchingCategory(categories, rule) {
  const exact = categories.find((c) => c.name.toLowerCase() === rule.target.toLowerCase());
  if (exact) return exact;
  for (const alias of rule.aliases) {
    const found = categories.find((c) => c.name.toLowerCase().includes(alias));
    if (found) return found;
  }
  return null;
}

/**
 * Predict primary category, optional secondary category (dual-category),
 * impulsive hint, and payment account from an expense description.
 */
export function analyzeDescription(db, { description, amount = 0, time = '', accounts = [] }) {
  const raw = String(description || '').trim();
  const norm = normalizeText(raw);
  const categories = db
    .prepare('SELECT id, name, group_type, color, icon FROM categories WHERE is_archived = 0 ORDER BY sort_order ASC')
    .all();

  if (!norm || categories.length === 0) {
    return {
      primary: null,
      secondary: null,
      confidence: 0,
      reasons: [],
      suggestImpulsive: false,
      suggestedTrigger: null,
      suggestedAccount: null,
      source: 'none',
    };
  }

  const scores = new Map(); // categoryId -> { cat, score, hits: string[], fromHistory: boolean }
  const addScore = (cat, pts, reason, fromHistory = false) => {
    if (!cat) return;
    const entry = scores.get(cat.id) || { cat, score: 0, hits: [], fromHistory: false };
    entry.score += pts;
    if (reason && !entry.hits.includes(reason)) entry.hits.push(reason);
    if (fromHistory) entry.fromHistory = true;
    scores.set(cat.id, entry);
  };

  // 1. Direct match against user's own custom category names
  for (const cat of categories) {
    const cname = normalizeText(cat.name);
    if (cname.length >= 3 && keywordMatches(norm, cname)) {
      addScore(cat, 5.5, `cocok nama pos "${cat.name}"`, false);
    }
  }

  // 2. Indonesian Merchant & Keyword Rules (longest-first to avoid double-counting sub-phrases like "makan" inside "makan siang")
  for (const rule of CATEGORY_RULES) {
    const cat = findMatchingCategory(categories, rule);
    if (!cat) continue;
    const sortedKws = [...rule.keywords].sort((a, b) => b.kw.length - a.kw.length);
    const matchedPhrases = [];
    for (const item of sortedKws) {
      if (matchedPhrases.some((p) => p.includes(item.kw))) continue;
      if (keywordMatches(norm, item.kw)) {
        matchedPhrases.push(item.kw);
        addScore(cat, item.w, `"${item.kw}"`, false);
      }
    }
  }

  // 3. Personal History Learning from user's past transactions
  const tokens = norm
    .split(/[\s/+&-]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));

  if (tokens.length > 0) {
    const recentTx = db
      .prepare(`
        SELECT t.description, t.category_id, t.secondary_category_id
        FROM transactions t
        JOIN categories c ON c.id = t.category_id
        WHERE c.is_archived = 0
        ORDER BY t.id DESC
        LIMIT 300
      `)
      .all();

    const catById = new Map(categories.map((c) => [c.id, c]));
    const histHits = new Map(); // catId -> { count, matchedTokens: Set }

    for (const tx of recentTx) {
      const txNorm = normalizeText(tx.description);
      let matched = 0;
      let hitTok = '';
      for (const tok of tokens) {
        if (keywordMatches(txNorm, tok)) {
          matched++;
          hitTok = tok;
        }
      }
      if (matched > 0) {
        const cur = histHits.get(tx.category_id) || { count: 0, token: hitTok };
        cur.count += matched;
        histHits.set(tx.category_id, cur);
      }
    }

    for (const [cid, info] of histHits.entries()) {
      const cat = catById.get(cid);
      if (cat && info.count >= 1) {
        const boost = Math.min(4.2, 1.5 + Math.log2(info.count + 1) * 1.1);
        addScore(cat, boost, `riwayat "${info.token}" (${info.count}x)`, true);
      }
    }
  }

  const ranked = Array.from(scores.values()).sort((a, b) => b.score - a.score);
  const top1 = ranked[0] || null;
  const top2 = ranked[1] || null;

  // Dual-category triggers when second category is clearly supported (especially with conjunctions &, +, dan, sama, plus, ,)
  const hasConjunction = /(?:&|\+|,|\bdan\b|\bsama\b|\bplus\b|\bbareng\b)/i.test(raw);
  let secondary = null;
  if (top1 && top2 && top2.score >= 3.8 && (hasConjunction || top2.score >= top1.score * 0.42)) {
    secondary = {
      categoryId: top2.cat.id,
      categoryName: top2.cat.name,
      groupType: top2.cat.group_type,
      color: top2.cat.color,
      score: Math.round(top2.score * 10) / 10,
      reasons: top2.hits.slice(0, 2),
      suggestedSplitRatio: top2.score / (top1.score + top2.score),
    };
  }

  // Impulse & Trigger detection
  let suggestImpulsive = false;
  let suggestedTrigger = null;
  for (const sig of IMPULSE_SIGNALS) {
    if (keywordMatches(norm, sig.kw)) {
      suggestImpulsive = true;
      suggestedTrigger = sig.trigger;
      break;
    }
  }

  // Late night time check (>= 22:00 or < 05:00) for Wants or Food delivery
  if (!suggestImpulsive && /^\d{2}:\d{2}$/.test(time)) {
    const hr = Number(time.slice(0, 2));
    if ((hr >= 22 || hr < 5) && top1 && (top1.cat.group_type === 'Wants' || top1.cat.name === 'Food')) {
      suggestImpulsive = true;
      suggestedTrigger = 'Late Night';
    }
  }

  // Large Wants spending hint
  if (!suggestImpulsive && top1 && top1.cat.group_type === 'Wants' && Number(amount) >= 250000) {
    suggestImpulsive = true;
    suggestedTrigger = suggestedTrigger || 'Promo / Diskon';
  }

  // Payment Account hint
  let suggestedAccount = null;
  for (const sig of ACCOUNT_SIGNALS) {
    if (sig.pattern.test(raw)) {
      // Match to one of user's configured accounts if available
      const matchedAcc = accounts.find((a) => a.toLowerCase().includes(sig.account.toLowerCase().split(' ')[0]));
      suggestedAccount = matchedAcc || sig.account;
      break;
    }
  }

  const confidence = top1 ? Math.min(98, Math.round(45 + top1.score * 9)) : 0;
  const source = top1
    ? top1.fromHistory && top1.hits.some((h) => !h.startsWith('riwayat'))
      ? 'hybrid'
      : top1.fromHistory
      ? 'history'
      : 'rules'
    : 'none';

  return {
    primary: top1
      ? {
          categoryId: top1.cat.id,
          categoryName: top1.cat.name,
          groupType: top1.cat.group_type,
          color: top1.cat.color,
          score: Math.round(top1.score * 10) / 10,
          reasons: top1.hits.slice(0, 3),
        }
      : null,
    secondary,
    confidence,
    reasons: top1 ? top1.hits.slice(0, 3) : [],
    suggestImpulsive,
    suggestedTrigger,
    suggestedAccount,
    source,
  };
}

/**
 * Audit all transaction descriptions in a month:
 *  - Extracts recurring keywords / merchants (even across categories)
 *  - Flags potential category mismatches with 1-tap fix suggestions
 *  - Summarizes dual-category spending patterns
 */
export function auditDescriptionCategories(db, txRows, categories) {
  const keywordStats = new Map();
  const mismatchSuggestions = [];
  const dualPairMap = new Map();

  for (const tx of txRows) {
    const amt = Number(tx.amount) || 0;
    const norm = normalizeText(tx.description);

    // 1. Mine meaningful keywords/merchants from description
    const words = Array.from(
      new Set(
        norm
          .split(/[\s/+&,-]+/)
          .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
      )
    );
    for (const w of words) {
      const entry = keywordStats.get(w) || {
        keyword: w,
        count: 0,
        totalAmount: 0,
        impulsiveCount: 0,
        categories: new Set(),
      };
      entry.count += 1;
      entry.totalAmount += amt;
      if (tx.is_impulsive) entry.impulsiveCount += 1;
      entry.categories.add(tx.category_name);
      keywordStats.set(w, entry);
    }

    // 2. Dual-category pairs summary
    if (tx.secondary_category_id && tx.secondary_category_name) {
      const pairKey = `${tx.category_name} + ${tx.secondary_category_name}`;
      const pEntry = dualPairMap.get(pairKey) || {
        pair: pairKey,
        primaryName: tx.category_name,
        secondaryName: tx.secondary_category_name,
        count: 0,
        totalAmount: 0,
        splitAmount: 0,
      };
      pEntry.count += 1;
      pEntry.totalAmount += amt;
      pEntry.splitAmount += Number(tx.secondary_amount) || 0;
      dualPairMap.set(pairKey, pEntry);
    }

    // 3. Check description vs assigned category using pure rules (avoid self-confirming from history)
    const ruleScores = [];
    for (const rule of CATEGORY_RULES) {
      const cat = findMatchingCategory(categories, rule);
      if (!cat) continue;
      let sc = 0;
      const hits = [];
      for (const item of rule.keywords) {
        if (keywordMatches(norm, item.kw)) {
          sc += item.w;
          hits.push(`"${item.kw}"`);
        }
      }
      if (sc > 0) ruleScores.push({ cat, score: sc, hits });
    }
    ruleScores.sort((a, b) => b.score - a.score);

    const best = ruleScores[0];
    if (
      best &&
      best.score >= 4.5 &&
      best.cat.id !== tx.category_id &&
      best.cat.id !== tx.secondary_category_id
    ) {
      const currentRuleMatch = ruleScores.find((r) => r.cat.id === tx.category_id);
      const currentScore = currentRuleMatch ? currentRuleMatch.score : 0;
      // Flag only if the suggested category clearly outscores the assigned category
      if (best.score >= currentScore + 3.5) {
        mismatchSuggestions.push({
          txId: tx.id,
          date: tx.date,
          description: tx.description,
          amount: amt,
          currentCategoryId: tx.category_id,
          currentCategoryName: tx.category_name,
          suggestedCategoryId: best.cat.id,
          suggestedCategoryName: best.cat.name,
          suggestedGroupType: best.cat.group_type,
          reason: `Keterangan memuat ${best.hits.slice(0, 2).join(' & ')}`,
          suggestDual: currentScore >= 3,
        });
      }
    }
  }

  const topKeywords = Array.from(keywordStats.values())
    .filter((k) => k.count >= 2 || k.totalAmount >= 300000)
    .sort((a, b) => b.totalAmount - a.totalAmount)
    .slice(0, 10)
    .map((k) => ({
      keyword: k.keyword,
      count: k.count,
      totalAmount: k.totalAmount,
      impulsiveCount: k.impulsiveCount,
      categories: Array.from(k.categories),
    }));

  const dualCategoryPairs = Array.from(dualPairMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);

  return {
    topKeywords,
    mismatchSuggestions: mismatchSuggestions.slice(0, 8),
    dualCategoryPairs,
  };
}
