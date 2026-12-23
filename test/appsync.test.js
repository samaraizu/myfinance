const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'AppSync.js'), 'utf8'), ctx, { filename: 'AppSync.js' });
const g = (expr) => vm.runInContext(expr, ctx);
const appDate = g('appDate_');
const build = g('buildAppTables_');
const backupJson = g('appBackupJson_');
const chunk = g('chunk_');
// vm の中で作った配列は別レルムなので、比べる前にふつうの値に直す
const plain = (v) => JSON.parse(JSON.stringify(v));

const DEC = new Date('2026-12-23T06:00:00Z');

test('月/日に年を補う：基準月より後の月は前年', () => {
  assert.equal(appDate('12/3', DEC), '2026/12/03');
  assert.equal(appDate('1/15', new Date('2027-01-20T00:00:00Z')), '2027/01/15');
  assert.equal(appDate('12/30', new Date('2027-01-20T00:00:00Z')), '2026/12/30');
  assert.equal(appDate('', DEC), '');
  // 日本時間では1月1日になっている時刻
  assert.equal(appDate('1/1', new Date('2026-12-31T16:00:00Z')), '2027/01/01');
});

test('明細：内訳があれば1行ずつ、カード名はfreeeの名前、経費判定はアプリと同じ', () => {
  const data = {
    fcards: { fc1: { name: 'Amex', label: 'Amex ••1005' } },
    TX: [
      { id: 't1', d: '12/20', card: 'fc1', m: 'AMAZON.CO.JP', amt: 5000, src: ['amz'], st: 'fill', splits: [['ケーブル', 'Business', 3000], ['洗剤', 'Daily', 2000]] },
      { id: 't2', d: '12/21', card: 'cash', m: '=HYPERLINK("x")', amt: 680, src: [], st: 'ok', cat: 'Cafe', note: 'メモ' },
    ],
    BACKS: [{ id: 'b1', tx: 't1', who: '田中', amt: 1000, method: 'paypay', status: 'wait', date: '', via: 'app' }],
    WISH: [{ id: 'w1', name: 'Mac mini', cat: 'Gadget', price: 94800, prio: 'high', on: true, note: '', img: 'data:image/webp;base64,AAA' }],
  };
  const t = build(data, DEC);
  assert.equal(t.tx.length, 3);
  assert.deepEqual(plain(t.tx[0]), ['2026/12/20', 'Amex', 'AMAZON.CO.JP', 'ケーブル', 'Business', 3000, 5000, '経費', '', 'fill', 'amz', 't1']);
  assert.equal(t.tx[1][3], '洗剤');
  assert.deepEqual(plain(t.tx[2]), ['2026/12/21', '現金', '\'=HYPERLINK("x")', '', 'Cafe', 680, 680, '', 'メモ', 'ok', '', 't2']);
  assert.deepEqual(plain(t.backs[0]), ['', '田中', 1000, 'paypay', '未受取', 'AMAZON.CO.JP', 'app', 'b1']);
  assert.deepEqual(plain(t.wish[0]), ['Mac mini', 'Gadget', 94800, 'high', '○', '', 'w1']);
  assert.deepEqual(plain(t.counts), { tx: 2, backs: 1, wish: 1 });
});

test('バックアップにAPIキーと写真を入れない', () => {
  const json = backupJson({ visionKey: 'SECRET', WISH: [{ name: 'a', img: 'data:image/png;base64,xx' }], TX: [] });
  assert.ok(!json.includes('SECRET'));
  assert.ok(!json.includes('data:image'));
  assert.deepEqual(plain(JSON.parse(json)), { WISH: [{ name: 'a' }], TX: [] });
});

test('長いJSONはセルの上限に収まるよう分割し、つなげると元に戻る', () => {
  const s = 'x'.repeat(95000);
  const parts = chunk(s, 40000);
  assert.deepEqual(plain(parts.map((p) => p.length)), [40000, 40000, 15000]);
  assert.equal(parts.join(''), s);
});
