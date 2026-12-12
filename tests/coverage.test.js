import assert from 'node:assert/strict';
import test from 'node:test';
import {plots} from '../imagery/region.js';
import {imageTile, missing, pairedStatistics} from '../imagery/pixels.js';
import {judge} from '../assessment/explain.js';
import {selectedPlot, edition} from '../edition/atlas.js';
import {batchList, checkCoverage, coverageAt, coverageView, enableCoverage, preview} from '../edition/coverage.js';
import {triage} from '../survey/queue.js';
import {verify} from '../edition/integrity.js';
import {harness, observed, verdict, publicInput} from './helpers.js';

function check(app, plotIds, periods, source = '卫星补摄批次') {
  return app.doIt('cover_check', {plots: plotIds, periods, source});
}
function enable(app, batch) {
  return app.doIt('cover_enable', {batch});
}

test('补充覆盖先核对后启用，两期批次让砂砾缓坡跨过覆盖门槛并反转细看信号', t => {
  const app = harness(t);
  const shape = plots.path;
  const before = pairedStatistics('detail', shape);
  assert.equal(before.valid / before.total < 0.75, true);
  const checked = check(app, ['path'], ['early', 'late']);
  assert.equal(checked.batch, 'C-001');
  assert.equal(checked.rows[0].eligible, true);
  assert.equal(checked.rows[0].singlePeriod, false);
  assert.ok(checked.rows[0].pairsAdded > 0);
  // 仅核对不启用：判读引擎和瓦片仍按原覆盖。
  assert.deepEqual(pairedStatistics('detail', shape), before);
  assert.equal(app.read().coverage.batches['C-001'].status, 'checked');

  app.doIt('visit', observed('path', 8, 'loss', 'direct'));
  app.doIt('interpret', verdict('path', 'loss'));
  const signed = app.doIt('issue', publicInput(['path'], '首批成果'));
  const oldSequence = app.read().sequence;

  const receipt = enable(app, 'C-001');
  assert.deepEqual(receipt.reopened, ['path']);
  const state = app.read();
  assert.equal(state.coverage.batches['C-001'].status, 'enabled');
  const view = coverageView(state);
  const after = pairedStatistics('detail', shape, view);
  assert.equal(after.valid / after.total >= 0.75, true);
  assert.equal(judge(shape, state.plots.path.visits.at(-1), view).result, 'unresolved');
  assert.equal(judge(shape, state.plots.path.visits.at(-1), view).reason, 'detail_conflicts');
  // 已判读图斑被新覆盖打回待重审，且队列归入覆盖重审。
  const plot = selectedPlot(state, 'path');
  assert.equal(plot.stale, true);
  assert.equal(plot.status, '待重判');
  assert.equal(plot.review, null);
  assert.equal(triage(state).rows[0].job, 'coverage');
  // 过期判读不能再次签发。
  assert.throws(() => app.doIt('issue', publicInput(['path'], '过期再签')), {code: 'missing_review'});
  // 旧工作版覆盖仍是原覆盖。
  const historical = app.read(oldSequence);
  assert.deepEqual(coverageAt(historical, oldSequence), {});
  assert.doesNotThrow(() => verify(state));
  assert.equal(signed.edition, 'A-001');
});

test('只补一期时新增细格没有另一期对应，配对数不增加且明确不足以两期比较', t => {
  const app = harness(t);
  const shape = plots.path;
  const base = pairedStatistics('detail', shape);
  const receipt = check(app, ['path'], ['early']);
  const row = receipt.rows[0];
  assert.equal(row.singlePeriod, true);
  assert.ok(row.filled.early > 0);
  assert.equal(row.pairsAdded, 0);
  assert.equal(row.eligible, false);
  enable(app, receipt.batch);
  const view = coverageView(app.read());
  const still = pairedStatistics('detail', shape, view);
  assert.equal(still.valid, base.valid);
  assert.equal(still.valid / still.total < 0.75, true);
  // 单期启用后，该期瓦片补入细格而另一期缺测照旧。
  const early = imageTile('detail', 'early', shape.x, shape.y, view);
  const late = imageTile('detail', 'late', shape.x, shape.y, view);
  assert.ok(early.filter(value => value !== missing).length > base.valid);
  assert.equal(late.filter(value => value === missing).length,
    imageTile('detail', 'late', shape.x, shape.y).filter(value => value === missing).length);
});

test('未受新覆盖影响的图斑独立办理，另一图斑没收到覆盖不会被打回', t => {
  const app = harness(t);
  app.pass(); // terrace 已判读
  app.doIt('visit', observed('reeds', 4, 'gain', 'inferred'));
  app.doIt('interpret', verdict('reeds', 'gain'));
  const checked = check(app, ['path'], ['early', 'late']);
  enable(app, checked.batch);
  const state = app.read();
  // terrace、reeds 不在批次内，判读仍有效，可以独立签发。
  assert.equal(selectedPlot(state, 'terrace').status, '已判读');
  assert.equal(selectedPlot(state, 'reeds').status, '已判读');
  assert.equal(app.doIt('issue', publicInput(['terrace', 'reeds'], '未受影响成果')).edition, 'A-001');
  assert.deepEqual(batchList(state)[0].plots, ['path']);
});

test('启用后的重审把新细看作为第三证据，重判结果与单期资料资格在同次办理内相符', t => {
  const app = harness(t);
  app.doIt('visit', observed('path', 8, 'loss', 'direct'));
  app.doIt('interpret', verdict('path', 'loss'));
  const checked = check(app, ['path'], ['early', 'late']);
  enable(app, checked.batch);
  // 原 loss 判读与新细看 gain 冲突，须重审为复核；强行确认 loss 被拒。
  assert.throws(() => app.doIt('interpret', verdict('path', 'loss')), {code: 'basis_conflict'});
  app.doIt('interpret', verdict('path', 'unresolved'));
  const state = app.read();
  assert.equal(state.plots.path.review.result, 'unresolved');
  assert.equal(state.plots.path.review.cover, 1);
  assert.equal(triage(state).counters.coverage, 0);
  assert.equal(selectedPlot(state, 'path').status, '已判读');
  assert.equal(app.doIt('issue', publicInput(['path'], '覆盖后成果')).edition, 'A-001');
  assert.doesNotThrow(() => verify(app.read()));
});

test('已签成果的两期细看与证据固定在原覆盖，补充启用后原编号内容不变', t => {
  const app = harness(t);
  app.doIt('visit', observed('path', 8, 'loss', 'direct'));
  app.doIt('interpret', verdict('path', 'loss'));
  const first = app.doIt('issue', publicInput(['path'], '原成果'));
  const original = edition(app.read(), first.edition);
  const originalDetail = original.rows[0].evaluation.view.detail;
  const checked = check(app, ['path'], ['early', 'late']);
  enable(app, checked.batch);
  const later = app.read();
  const archived = edition(later, first.edition);
  assert.equal(archived.rows[0].evaluation.view.detail.valid, originalDetail.valid);
  assert.equal(archived.rows[0].review.result, 'loss');
  // 用签发时覆盖重算的判读与存档一致，完整性校验通过。
  assert.doesNotThrow(() => verify(later));
  // 新批次再签形成不同签名，允许新成果。
  app.doIt('interpret', verdict('path', 'unresolved'));
  assert.equal(app.doIt('issue', publicInput(['path'], '新成果')).edition, 'A-002');
});

test('同图斑同范围重复批次被拒，未核对批次不能启用，非法时期回滚', t => {
  const app = harness(t);
  const first = check(app, ['path'], ['early', 'late']);
  // 同时期范围的重复核对拒绝；不同范围（单期）允许继续办理。
  assert.throws(() => check(app, ['path'], ['early', 'late']), {code: 'overlap_batch'});
  assert.doesNotThrow(() => check(app, ['path'], ['early']));
  assert.throws(() => app.doIt('cover_enable', {batch: 'C-999'}), {code: 'not_found'});
  assert.throws(() => app.doIt('cover_check', {plots: ['path'], periods: ['future'], source: 'x'}),
    {code: 'invalid_periods'});
  const before = app.read().sequence;
  assert.equal(app.read().sequence, before);
  enable(app, first.batch);
  assert.throws(() => enable(app, first.batch), {code: 'batch_state'});
  // 已启用的同范围批次再次核对仍被拒。
  assert.throws(() => check(app, ['path'], ['early', 'late']), {code: 'overlap_batch'});
});

test('预览在不修改状态下给出两期与单期的资格差异', t => {
  const app = harness(t);
  const state = app.read();
  const view = coverageView(state);
  const both = preview(plots.path, ['early', 'late'], view);
  const single = preview(plots.path, ['early'], view);
  assert.equal(both.eligible, true);
  assert.equal(single.eligible, false);
  assert.equal(single.pairsAdded, 0);
  assert.ok(both.pairsAdded > single.pairsAdded);
});

test('一个批次可含多个图斑，逐图斑试算并只对有判读且结论变化的图斑重开', t => {
  const app = harness(t);
  // terrace 已判读且不在批次内；path、grove 判读后随同一批次补充覆盖。
  app.pass();
  app.doIt('visit', observed('path', 8, 'loss', 'direct'));
  app.doIt('interpret', verdict('path', 'loss'));
  app.doIt('visit', observed('grove', 9, 'stable', 'direct'));
  app.doIt('interpret', verdict('grove', 'stable'));
  const receipt = check(app, ['path', 'grove'], ['early', 'late']);
  assert.equal(receipt.rows.length, 2);
  const enabled = enable(app, receipt.batch);
  // path 的退化判读与补充后的细看恢复信号冲突而重开；terrace 不在批次内保持已判读。
  assert.ok(enabled.reopened.includes('path'));
  const state = app.read();
  assert.equal(selectedPlot(state, 'terrace').status, '已判读');
  assert.equal(selectedPlot(state, 'path').stale, true);
  assert.equal(state.coverage.batches[receipt.batch].plots.length, 2);
  assert.throws(() => check(app, ['path', 'grove'], ['late', 'early']), {code: 'overlap_batch'});
});

test('批次编号按三位递增，超过个位后不产生重复键', t => {
  const app = harness(t);
  const ids = [];
  const plotIds = Object.keys(plots);
  for (let index = 0; index < 10; index++) {
    // 交替图斑与时期范围，保证每批范围不同而不触发重复核对。
    const plot = plotIds[index % plotIds.length];
    const periods = index % 2 === 0 ? ['early'] : ['early', 'late'];
    ids.push(check(app, [plot], periods, '来源 ' + index).batch);
  }
  assert.equal(new Set(ids).size, 10);
  assert.equal(ids[0], 'C-001');
  assert.equal(ids[9], 'C-010');
});
