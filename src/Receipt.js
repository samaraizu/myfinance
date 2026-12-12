/**
 * レシートデータの純粋ロジック（GASサービスに依存しない）。
 * Node のテストからも読み込めるよう、Apps Script API は使わない。
 */

function buildPrompt_(categories, retryHint) {
  const lines = [
    'あなたは日本のレシートを読み取るアシスタントです。画像のレシートから購入情報を抽出し、指定のJSONスキーマで返してください。',
    '',
    'ルール:',
    '- purchase_date は YYYY-MM-DD 形式。和暦や2桁年は西暦に直す。読めなければ null。',
    '- purchase_time は購入時刻を24時間表記の HH:MM で。読めなければ null。',
    '- store_name は店舗名（チェーン名＋支店名があれば両方）。',
    '- items には商品行のみを入れる。小計・合計・税・お預り・お釣り・ポイント・支払方法の行は含めない。',
    '- スーパー以外（家電量販店・ドラッグストア・衣料品店など）のレシートも同じく商品行をすべて items に入れる。家電量販店では品名・メーカー・型番・JANコード・保証などが複数行にまたがることが多いので、1商品＝1品目にまとめ、name_raw には品名（なければ型番）を入れる。',
    '- 商品が1つでも印字されていれば items を空にしない。',
    '- name_raw はレシートの表記そのまま。name_normalized は一般的な日本語の商品名に直す（例: ギュウコマ → 牛こま切れ肉、Gオレンジ100 → オレンジジュース）。',
    '- quantity は個数（記載がなければ 1）。unit_price は単価（記載がなければ amount / quantity）。',
    '- amount は値引き前の行金額。',
    '- 「値引」「割引」「半額」などの行は独立した品目にせず、直前の該当品目の discount に正の数で入れる。値引きがなければ 0。',
    `- category は次から必ず1つ選ぶ: ${categories.join(' / ')}`,
    '- total はレシートの合計（支払総額）。ポイント利用・クーポン利用・商品券は支払方法なので total から差し引かない。tax は消費税額（内税・外税どちらでも記載の税額、なければ null）。',
    '- 金額はすべて円の数値（カンマや記号なし）。',
  ];
  if (retryHint) lines.push('', retryHint);
  return lines.join('\n');
}

/** 明細が空だったときの再読み取り用の追加指示。 */
const EMPTY_ITEMS_RETRY_HINT = '注意: 前回の読み取りでは items が空でした。レシートの上から順に商品名と金額の行をもう一度確認し、すべての商品を items に入れてください。';

function buildResponseSchema_(categories) {
  return {
    type: 'OBJECT',
    properties: {
      purchase_date: { type: 'STRING', nullable: true },
      purchase_time: { type: 'STRING', nullable: true },
      store_name: { type: 'STRING', nullable: true },
      items: {
        type: 'ARRAY',
        minItems: 1,
        items: {
          type: 'OBJECT',
          properties: {
            name_raw: { type: 'STRING' },
            name_normalized: { type: 'STRING' },
            quantity: { type: 'NUMBER' },
            unit_price: { type: 'NUMBER', nullable: true },
            amount: { type: 'NUMBER' },
            discount: { type: 'NUMBER' },
            category: { type: 'STRING', enum: categories },
          },
          required: ['name_raw', 'name_normalized', 'quantity', 'amount', 'discount', 'category'],
        },
      },
      total: { type: 'NUMBER' },
      tax: { type: 'NUMBER', nullable: true },
    },
    required: ['items', 'total'],
  };
}

/** Gemini の generateContent レスポンスからJSON本体を取り出す。失敗時は例外。 */
function parseGeminiResponse_(response) {
  const candidate = response && response.candidates && response.candidates[0];
  if (!candidate) {
    const reason = response && response.promptFeedback && response.promptFeedback.blockReason;
    throw new Error(`Geminiから候補が返りませんでした${reason ? `（${reason}）` : ''}`);
  }
  const parts = (candidate.content && candidate.content.parts) || [];
  const text = parts.map((p) => p.text || '').join('').trim();
  if (!text) throw new Error(`Geminiの応答が空です（finishReason: ${candidate.finishReason}）`);
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let data;
  try {
    data = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`GeminiのJSONをパースできません: ${cleaned.slice(0, 200)}`);
  }
  if (!data || !Array.isArray(data.items)) throw new Error('JSONに items 配列がありません');
  if (typeof toNumber_(data.total) !== 'number') throw new Error('JSONに total がありません');
  return data;
}

/** 混雑・一時障害など、時間を置けば通る可能性があるステータスか。 */
function isRetryableStatus_(code) {
  return code === 429 || code === 500 || code === 502 || code === 503 || code === 504;
}

function toNumber_(value) {
  if (typeof value === 'number' && isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value.replace(/[,，¥￥円\s]/g, ''));
    if (value.trim() !== '' && isFinite(n)) return n;
  }
  return null;
}

function normalizeDate_(value) {
  if (!value) return null;
  const m = String(value).match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeTime_(value) {
  const m = String(value || '').match(/(\d{1,2})[:：時](\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/** 店舗名の表記ゆれ（全角半角・大小文字・空白）を吸収した比較用キー。 */
function storeKey_(store) {
  return String(store || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

/**
 * 同じレシートか。日付と合計が一致し、さらに
 * 両方に時刻があれば時刻、どちらかになければ店舗名が一致すれば同一とみなす。
 * 同じ店で同じ金額の買い物を1日に2回しても、時刻が読めていれば別物として扱える。
 */
function isSameReceipt_(a, b) {
  if (a.date !== b.date || Number(a.total) !== Number(b.total)) return false;
  if (a.time && b.time) return a.time === b.time;
  return storeKey_(a.store) === storeKey_(b.store);
}

/** Gemini の生データを検証・整形し、明細合計チェックまで済ませる。 */
function normalizeReceipt_(raw, categories, tolerance) {
  const allowed = new Set(categories);
  const items = raw.items
    .map((it) => {
      const quantity = toNumber_(it.quantity) || 1;
      const amount = Math.round(toNumber_(it.amount) || 0);
      const discount = Math.abs(Math.round(toNumber_(it.discount) || 0));
      const unitPrice = toNumber_(it.unit_price);
      const nameRaw = String(it.name_raw || '').trim();
      return {
        nameRaw,
        name: String(it.name_normalized || '').trim() || nameRaw,
        category: allowed.has(it.category) ? it.category : FALLBACK_CATEGORY,
        quantity,
        unitPrice: unitPrice !== null ? Math.round(unitPrice) : Math.round(amount / quantity),
        discount,
        amount: amount - discount, // 値引き後の金額
      };
    })
    .filter((it) => it.nameRaw || it.amount !== 0);

  const total = Math.round(toNumber_(raw.total) || 0);
  // 明細が取れなかった場合も、カテゴリ集計から漏れないよう合計を1行で残し、要確認にする
  const itemsMissing = items.length === 0 && total !== 0;
  if (itemsMissing) {
    items.push({
      nameRaw: '（明細読み取れず）', name: '明細読み取れず', category: FALLBACK_CATEGORY,
      quantity: 1, unitPrice: total, discount: 0, amount: total,
    });
  }
  const taxValue = toNumber_(raw.tax);
  const tax = taxValue !== null ? Math.round(taxValue) : null;
  const itemsSum = items.reduce((sum, it) => sum + it.amount, 0);
  const check = checkTotals_(itemsSum, total, tax, tolerance);

  return {
    date: normalizeDate_(raw.purchase_date),
    time: normalizeTime_(raw.purchase_time),
    store: String(raw.store_name || '').trim() || '不明',
    total,
    tax,
    items,
    itemsSum,
    diff: check.diff,
    ok: check.ok && !itemsMissing,
    itemsMissing,
  };
}

/**
 * 内税なら 明細合計 = 合計、外税なら 明細合計 + 税 = 合計 になるはず。
 * どちらかが許容誤差内なら OK とする。diff は「合計 − 明細合計（外税一致時は税込）」。
 */
function checkTotals_(itemsSum, total, tax, tolerance) {
  const tol = tolerance == null ? 1 : tolerance;
  const inclusiveDiff = total - itemsSum;
  if (Math.abs(inclusiveDiff) <= tol) return { ok: true, diff: inclusiveDiff };
  if (tax) {
    const exclusiveDiff = total - (itemsSum + tax);
    if (Math.abs(exclusiveDiff) <= tol) return { ok: true, diff: exclusiveDiff };
  }
  return { ok: false, diff: inclusiveDiff };
}
