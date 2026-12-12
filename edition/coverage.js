import {plots, periods} from '../imagery/region.js';
import {covered, imageTile, missing, pairedStatistics} from '../imagery/pixels.js';
import {demand, item, word} from '../assessment/input.js';
import {judge} from '../assessment/explain.js';

const minimumCoverage = 0.75;

export function blankCoverage() {
  return {nextBatch: 1, batches: {}};
}

// 把工作版状态折算为像素模块使用的覆盖集合。
export function coverageView(state) {
  const view = {};
  for (const batch of Object.values(state.coverage.batches)) {
    if (batch.status !== 'enabled') continue;
    for (const id of batch.plots) {
      const entry = view[id] ??= {periods: new Set()};
      for (const period of batch.periods) entry.periods.add(period);
    }
  }
  return view;
}

// 重算指定历史工作版（启用序列不超过 atSequence 的批次）对应的覆盖集合。
export function coverageAt(state, atSequence) {
  const view = {};
  for (const batch of Object.values(state.coverage.batches)) {
    if (batch.status !== 'enabled' || batch.enabledAt > atSequence) continue;
    for (const id of batch.plots) {
      const entry = view[id] ??= {periods: new Set()};
      for (const period of batch.periods) entry.periods.add(period);
    }
  }
  return view;
}

function normalizedPeriods(input) {
  demand(Array.isArray(input) && input.length && new Set(input).size === input.length &&
    input.every(period => periods.includes(period)),
  'invalid_periods', '须选择不同的、系统支持的观测时期', 400);
  return [...input].sort();
}

function normalizedPlots(input) {
  demand(Array.isArray(input) && input.length && new Set(input).size === input.length,
    'invalid_batch_plots', '补充批次须含不同的图斑', 400);
  return input.map(id => item(plots, id, '图斑'));
}

// 对尚未启用的补充覆盖做试算：细格数、能否形成两期配对及资格变化。
export function preview(shape, periodList, view) {
  const combined = {
    ...Object.fromEntries(Object.entries(view).map(([id, value]) => [id, {periods: new Set(value.periods)}])),
  };
  for (const period of periodList) {
    (combined[shape.id] ??= {periods: new Set()}).periods.add(period);
  }
  const current = pairedStatistics('detail', shape, view);
  const projected = pairedStatistics('detail', shape, combined);
  const tiles = Object.fromEntries(periodList.map(period => {
    const before = imageTile('detail', period, shape.x, shape.y, view);
    const after = imageTile('detail', period, shape.x, shape.y, combined);
    const filled = after.reduce((count, value, index) =>
      count + (value !== missing && before[index] === missing ? 1 : 0), 0);
    return [period, filled];
  }));
  const pairedPeriods = periods.filter(period =>
    periodList.includes(period) || covered(combined, shape.id, period));
  return {
    plot: shape.id, periods: periodList, filled: tiles,
    pairedCoverage: Number((projected.valid / projected.total).toFixed(4)),
    eligible: projected.valid / projected.total >= minimumCoverage,
    pairsAdded: projected.valid - current.valid,
    pairedPeriods,
    twoPeriodPair: periods.every(period => covered(combined, shape.id, period)),
    singlePeriod: periodList.length === 1,
  };
}

export function checkCoverage(state, input, at) {
  const shapes = normalizedPlots(input.plots);
  const periodList = normalizedPeriods(input.periods);
  const source = word(input.source, '资料来源', 72);
  const view = coverageView(state);
  const ids = shapes.map(shape => shape.id);
  const samePeriods = batch => batch.periods.length === periodList.length &&
    batch.periods.every(period => periodList.includes(period));
  const samePlots = batch => batch.plots.length === ids.length &&
    batch.plots.every(id => ids.includes(id));
  // 同图斑、同时期范围的已登记批次不可重复；单期→两期等不同范围可继续办理。
  const conflict = Object.values(state.coverage.batches)
    .find(batch => batch.status !== 'rejected' && samePlots(batch) && samePeriods(batch));
  demand(!conflict, 'overlap_batch', '该图斑同期范围已有补充批次', 409, {batch: conflict?.id});
  const id = 'C-' + String(state.coverage.nextBatch++).padStart(3, '0');
  const rows = shapes.map(shape => preview(shape, periodList, view));
  state.coverage.batches[id] = structuredClone({
    id, status: 'checked', plots: ids, period: periodList.length === 1 ? periodList[0] : null,
    periods: periodList, source, at, rows,
  });
  return {batch: id, rows};
}

export function enableCoverage(state, input, at) {
  const batch = item(state.coverage.batches, input.batch, '补充批次');
  demand(batch.status === 'checked', 'batch_state', '只有核对通过的批次可以启用', 409, {status: batch.status});
  batch.status = 'enabled';
  batch.enabledAt = state.sequence + 1;
  batch.enabledAtIso = at;
  const view = coverageView(state);
  const reopened = [];
  const unaffected = [];
  for (const id of batch.plots) {
    const shape = plots[id];
    const plot = state.plots[id];
    const row = batch.rows.find(item => item.plot === id);
    // 只补一期等情形没有新增两期配对，不改变判读证据，也不抬高覆盖版次。
    if (row && row.pairsAdded === 0) {
      unaffected.push(id);
      plot.history.push({kind: 'coverage', at, batch: batch.id,
        revision: plot.coverRevision ?? 0, noEffect: true});
      continue;
    }
    const before = plot.coverRevision ?? 0;
    plot.coverRevision = before + 1;
    plot.history.push({kind: 'coverage', at, batch: batch.id, revision: plot.coverRevision});
    const observation = plot.visits.at(-1) ?? null;
    const evaluation = judge(shape, observation, view);
    const review = plot.review;
    if (review && review.revision === plot.revision && review.cover === before &&
      (review.result !== evaluation.result || review.reason !== evaluation.reason)) {
      reopened.push(shape.id);
    }
  }
  return {batch: batch.id, enabledAt: batch.enabledAt, reopened, unaffected, rows: batch.rows};
}

export function batchList(state) {
  return Object.values(state.coverage.batches)
    .map(({id, status, plots, periods, source, at, enabledAt, rows}) =>
      ({id, status, plots, periods, source, at, enabledAt: enabledAt ?? null, rows}))
    .reverse();
}
