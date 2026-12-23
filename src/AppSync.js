/**
 * マイファイナンス（Cloudflare Worker）のデータを Finance-1.0 に書き出す。
 *
 * アプリは同期のたびに Worker の /api/data に全データを保存している。
 * ここではそれを10分おきに読みに行き、アプリ側の更新日時が変わったときだけ
 * 【アプリ】シートを書き直す（Worker 側の変更・Google の鍵は不要）。
 *
 * 初回：スクリプトプロパティ MF_APP_KEY にアプリの App key を入れ、setupAppSync() を1回実行。
 * 【アプリ】で始まるシートは毎回まるごと書き直すので、手で書き込まないこと。他のシートには触らない。
 */
const APP_SYNC = {
  URL: 'https://myfinance.toneclown17.workers.dev/api/data',
  SPREADSHEET_ID: '1iXfZPggxoxpQIiP6MJUKbHF62628p-poP-nuuYCGbiA', // Finance-1.0
  KEY_PROP: 'MF_APP_KEY',
  AT_PROP: 'MF_APP_SYNCED_AT',
  MINUTES: 10,
  CHUNK: 40000, // 1セル5万文字までなので余裕をみて分割
  SHEET: {
    TX: '【アプリ】明細',
    BACKS: '【アプリ】割り勘',
    WISH: '【アプリ】欲しいもの',
    BACKUP: '【アプリ】バックアップ',
  },
  HEADERS: {
    TX: ['日付', 'カード', '店舗・内容', '内訳', 'カテゴリ', '金額', '明細の合計', '経費', 'メモ', '状態', '取り込み元', 'ID'],
    BACKS: ['日付', '相手', '金額', '受け取り方', '状態', '元の明細', '記録方法', 'ID'],
    WISH: ['名前', 'カテゴリ', '価格', '優先度', '予算に入れる', 'メモ', 'ID'],
  },
};

/** 初回に1回だけ実行：10分おきのトリガーを作り、その場で1回書き出す。 */
function setupAppSync() {
  if (!PropertiesService.getScriptProperties().getProperty(APP_SYNC.KEY_PROP)) {
    throw new Error(`スクリプトプロパティ ${APP_SYNC.KEY_PROP} に、アプリの設定にある App key を入れてください。`);
  }
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncAppData')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncAppData').timeBased().everyMinutes(APP_SYNC.MINUTES).create();
  syncAppDataNow();
}

/** 更新がなくても今すぐ書き直す（手動用）。 */
function syncAppDataNow() {
  syncAppData({ force: true });
}

/** トリガー本体。アプリ側に更新があったときだけ書き出す。 */
function syncAppData(opts) {
  const force = !!(opts && opts.force);
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty(APP_SYNC.KEY_PROP);
  if (!key) throw new Error(`スクリプトプロパティ ${APP_SYNC.KEY_PROP} が未設定です。`);

  const res = UrlFetchApp.fetch(APP_SYNC.URL, { headers: { 'X-App-Key': key }, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code === 404) return; // アプリ側にまだ保存がない
  if (code !== 200) throw new Error(`アプリのデータを読めませんでした（${code}）: ${res.getContentText().slice(0, 200)}`);

  const saved = JSON.parse(res.getContentText());
  const updatedAt = Number(saved.updatedAt) || 0;
  if (!force && String(updatedAt) === props.getProperty(APP_SYNC.AT_PROP)) return;
  const data = saved.data || {};
  if (data.sample) return; // サンプルデータのままなら書かない（本物を上書きしないため）

  const lock = LockService.getScriptLock(); // レシート処理と同時に書かない
  if (!lock.tryLock(20000)) return; // 混んでいたら次の回に回す
  try {
    const ss = SpreadsheetApp.openById(APP_SYNC.SPREADSHEET_ID);
    const ref = new Date(updatedAt || Date.now());
    const tables = buildAppTables_(data, ref);
    writeAppTable_(ss, APP_SYNC.SHEET.TX, APP_SYNC.HEADERS.TX, tables.tx, { dateCols: [1], yenCols: [6, 7] });
    writeAppTable_(ss, APP_SYNC.SHEET.BACKS, APP_SYNC.HEADERS.BACKS, tables.backs, { dateCols: [1], yenCols: [3] });
    writeAppTable_(ss, APP_SYNC.SHEET.WISH, APP_SYNC.HEADERS.WISH, tables.wish, { yenCols: [3] });
    writeAppBackup_(ss, data, updatedAt, tables);
    props.setProperty(APP_SYNC.AT_PROP, String(updatedAt));
  } finally {
    lock.releaseLock();
  }
}

// ---- ここから下はシートに依存しない変換（test/appsync.test.js で確認） ----

/** アプリの「11/19」形式の日付に年を補う。基準月より後の月は前年とみなす。 */
function appDate_(md, ref) {
  const m = String(md || '').match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return '';
  const refJst = new Date(ref.getTime() + 9 * 3600 * 1000);
  const month = +m[1];
  const year = refJst.getUTCFullYear() - (month > refJst.getUTCMonth() + 1 ? 1 : 0);
  return `${year}/${String(month).padStart(2, '0')}/${String(+m[2]).padStart(2, '0')}`;
}

/** アプリの isBiz と同じ判定：自分で付けた印を優先、なければ Business カテゴリなら経費。 */
function appIsBiz_(t) {
  if (t.biz !== undefined) return !!t.biz;
  return t.cat === 'Business' || (t.splits || []).some((s) => s[1] === 'Business');
}

/** 文字列が = などで始まると数式になるので、先頭に ' を付けて文字のまま書く。 */
function appText_(v) {
  const s = v === undefined || v === null ? '' : String(v);
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

function appCardName_(id, fcards) {
  if (id === 'cash') return '現金';
  const c = (fcards || {})[id];
  return (c && (c.name || c.label)) || id || '';
}

function buildAppTables_(data, ref) {
  const TX = Array.isArray(data.TX) ? data.TX : [];
  const BACKS = Array.isArray(data.BACKS) ? data.BACKS : [];
  const WISH = Array.isArray(data.WISH) ? data.WISH : [];
  const byId = Object.fromEntries(TX.map((t) => [t.id, t]));

  const tx = [];
  TX.forEach((t) => {
    const base = [appDate_(t.d, ref), appText_(appCardName_(t.card, data.fcards)), appText_(t.m)];
    const tail = [Number(t.amt) || 0, appIsBiz_(t) ? '経費' : '', appText_(t.note), t.st || '', (t.src || []).join(','), t.id || ''];
    const lines = Array.isArray(t.splits) && t.splits.length
      ? t.splits.map((s) => [appText_(s[0]), appText_(s[1]), Number(s[2]) || 0])
      : [['', t.cat || '', Number(t.amt) || 0]];
    lines.forEach((l) => tx.push(base.concat(l, tail)));
  });

  const backs = BACKS.map((b) => [
    appDate_(b.date, ref), appText_(b.who), Number(b.amt) || 0, b.method || '',
    b.status === 'in' ? '受取済' : b.status === 'wait' ? '未受取' : (b.status || ''),
    appText_(byId[b.tx] && byId[b.tx].m), b.via || '', b.id || '',
  ]);

  const wish = WISH.map((w) => [
    appText_(w.name), appText_(w.cat), Number(w.price) || 0, w.prio || '', w.on ? '○' : '',
    appText_([w.note, w.detail].filter(Boolean).join(' / ')), w.id || '',
  ]);

  return { tx, backs, wish, counts: { tx: TX.length, backs: BACKS.length, wish: WISH.length } };
}

/** バックアップ用の JSON。API キーと写真（data: URL）は入れない。 */
function appBackupJson_(data) {
  return JSON.stringify(data, (k, v) => {
    if (k === 'visionKey') return undefined;
    if (typeof v === 'string' && v.startsWith('data:')) return undefined;
    return v;
  });
}

function chunk_(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

// ---- シート書き込み ----

function appSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name, ss.getNumSheets()); // 既存シートの後ろに追加
}

function writeAppTable_(ss, name, headers, rows, fmt) {
  const sheet = appSheet_(ss, name);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#eeeeee');
  sheet.setFrozenRows(1);
  if (!rows.length) return;
  sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  (fmt.dateCols || []).forEach((c) => sheet.getRange(2, c, rows.length, 1).setNumberFormat('yyyy/mm/dd'));
  (fmt.yenCols || []).forEach((c) => sheet.getRange(2, c, rows.length, 1).setNumberFormat('¥#,##0'));
}

function writeAppBackup_(ss, data, updatedAt, tables) {
  const sheet = appSheet_(ss, APP_SYNC.SHEET.BACKUP);
  sheet.clearContents();
  const tz = Session.getScriptTimeZone();
  const fmt = (d) => Utilities.formatDate(d, tz, 'yyyy/MM/dd HH:mm:ss');
  const c = tables.counts;
  sheet.getRange(1, 1, 3, 2).setValues([
    ['書き出し日時', fmt(new Date())],
    ['アプリの更新日時', updatedAt ? fmt(new Date(updatedAt)) : ''],
    ['件数', `明細 ${c.tx} / 割り勘 ${c.backs} / 欲しいもの ${c.wish}`],
  ]);
  sheet.getRange(5, 1, 1, 2).setValues([['番号', 'データ（B列を上から順につなげるとアプリのバックアップ。写真とAPIキーは除く）']])
    .setFontWeight('bold').setBackground('#eeeeee');
  const parts = chunk_(appBackupJson_(data), APP_SYNC.CHUNK);
  sheet.getRange(6, 1, parts.length, 2).setValues(parts.map((p, i) => [i + 1, p]));
}
