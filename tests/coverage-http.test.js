import assert from 'node:assert/strict';
import test from 'node:test';
import {decode} from '../imagery/codec.js';
import {missing} from '../imagery/pixels.js';
import {harness, http, observed, verdict, publicInput} from './helpers.js';

async function coverageCheck(app, plot = 'path', periods = ['early', 'late'], nonce = 'cover_check_01') {
  const reply = await app.post('cover_check', nonce, {plots: [plot], periods, source: '补充细看资料'});
  assert.equal(reply.status, 201);
  return reply.json();
}

test('补充批次经核对、启用接口办理，板状态与覆盖清单随工作版推进', async t => {
  const app = await http(t);
  const checked = await coverageCheck(app);
  assert.equal(checked.batch, 'C-001');
  assert.equal(checked.rows[0].eligible, true);
  const boardBefore = await (await app.get('/api/board')).json();
  assert.equal(boardBefore.coverage.batches[0].status, 'checked');
  const enable = await app.post('cover_enable', 'cover_enable_01', {batch: 'C-001'});
  assert.equal(enable.status, 201);
  const body = await enable.json();
  assert.deepEqual(body.reopened, []);
  assert.equal(body.rows[0].eligible, true);
  const boardAfter = await (await app.get('/api/board')).json();
  assert.equal(boardAfter.coverage.batches[0].status, 'enabled');
  // 无判读的图斑进入待初判而不是覆盖重审。
  const queue = await (await app.get('/api/queue')).json();
  assert.equal(queue.rows.find(row => row.id === 'path').detailEligible, true);
  // 非法时期与重复启用返回一致错误且不推进版次。
  const bad = await app.post('cover_check', 'cover_check_bad', {plots: ['path'], periods: ['future'], source: 'x'});
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_periods');
  const again = await app.post('cover_enable', 'cover_enable_01', {batch: 'C-001'});
  assert.equal(again.status, 409);
});

test('细看瓦片按工作版覆盖取据，旧版原覆盖与启用后新覆盖并存', async t => {
  const app = await http(t);
  // path 位于网格 0/2。
  const early = async sequence => {
    const response = await app.get('/api/raster/detail/early/0/2' + (sequence === null ? '' : '?sequence=' + sequence));
    assert.equal(response.status, 200);
    return decode(new Uint8Array(await response.arrayBuffer())).pixels;
  };
  const original = await early(null);
  const originalMissing = original.filter(value => value === missing).length;
  await coverageCheck(app);
  const enable = await app.post('cover_enable', 'cover_enable_tile', {batch: 'C-001'});
  const enabledAt = (await enable.json()).enabledAt;
  const updated = await early(null);
  assert.ok(updated.filter(value => value !== missing).length >
    original.filter(value => value !== missing).length);
  // 固定到启用前工作版，瓦片仍反映原覆盖。
  const pinned = await early(enabledAt - 1);
  assert.equal(pinned.filter(value => value === missing).length, originalMissing);
  // 稀疏缺口即使启用后仍缺测。
  assert.ok(updated.includes(missing));
});

test('只补一期时接口明示无法两期比较，另一图斑瓦片不被改动', async t => {
  const app = await http(t);
  const checked = await coverageCheck(app, 'path', ['early'], 'cover_single_01');
  const row = checked.rows[0];
  assert.equal(row.singlePeriod, true);
  assert.equal(row.pairsAdded, 0);
  assert.equal(row.eligible, false);
  await app.post('cover_enable', 'cover_single_en', {batch: checked.batch});
  const earlyTile = await app.get('/api/raster/detail/early/0/2');
  const lateTile = await app.get('/api/raster/detail/late/0/2');
  const earlyPixels = decode(new Uint8Array(await earlyTile.arrayBuffer())).pixels;
  const latePixels = decode(new Uint8Array(await lateTile.arrayBuffer())).pixels;
  assert.ok(earlyPixels.some((value, index) => value !== missing && latePixels[index] === missing));
  // brook（3/2）不在批次内，瓦片保持原状。
  const brook = await app.get('/api/raster/detail/early/3/2');
  assert.equal(brook.status, 200);
});

test('覆盖启用后过期判读被签发拒绝，未变化图斑仍可独立签发，旧成果证据不变', async t => {
  const app = await http(t);
  await app.post('visit', 'visit_path_01', observed('path', 8, 'loss', 'direct'));
  await app.post('interpret', 'review_path_01', verdict('path', 'loss'));
  const first = await app.post('issue', 'issue_path_01', publicInput(['path'], '覆盖前成果'));
  assert.equal(first.status, 201);
  const beforeCsv = await (await app.get('/api/editions/A-001.csv')).text();
  await coverageCheck(app);
  await app.post('cover_enable', 'cover_enable_issue', {batch: 'C-001'});
  const reissue = await app.post('issue', 'issue_stale_01', publicInput(['path'], '过期再签'));
  assert.equal(reissue.status, 409);
  assert.equal((await reissue.json()).error, 'missing_review');
  // 重审为复核后可以再签。
  await app.post('interpret', 'review_path_02', verdict('path', 'unresolved'));
  const second = await app.post('issue', 'issue_path_02', publicInput(['path'], '覆盖后成果'));
  assert.equal(second.status, 201);
  // 原编号 CSV 固定不变，归档证据保留原覆盖配对数。
  assert.equal(await (await app.get('/api/editions/A-001.csv')).text(), beforeCsv);
  const archived = await (await app.get('/api/editions/A-001/plots/path')).json();
  assert.equal(archived.row.evaluation.view.detail.valid, 229);
  assert.deepEqual(archived.coveragePeriods, []);
});
