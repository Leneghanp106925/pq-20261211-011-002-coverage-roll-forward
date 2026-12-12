import {plots} from '../imagery/region.js';
import {judge, outcomes} from '../assessment/explain.js';
import {demand, item, word} from '../assessment/input.js';
import {currentReview, currentVisit, stage} from '../survey/records.js';
import {coverageView} from './coverage.js';

export function selectedPlot(state, id) {
  const shape = item(plots, id, '图斑');
  const plot = state.plots[id];
  const status = stage(plot);
  const observation = currentVisit(plot);
  const evaluation = judge(shape, observation, coverageView(state));
  const stale = Boolean(plot.review && !currentReview(plot) &&
    plot.review.revision === plot.revision && plot.review.cover !== (plot.coverRevision ?? 0));
  return {
    shape, status, revision: plot.revision, coverRevision: plot.coverRevision ?? 0,
    observation, evaluation,
    review: currentReview(plot), previousReview: plot.review, stale,
    history: plot.history, visits: plot.visits,
  };
}

export function summary(state) {
  return Object.keys(plots).map(id => {
    const plot = state.plots[id];
    const review = currentReview(plot);
    const stale = Boolean(plot.review && !review &&
      plot.review.revision === plot.revision && plot.review.cover !== (plot.coverRevision ?? 0));
    return {id, stage: stage(plot), result: review?.result ?? null, revision: plot.revision,
      coverRevision: plot.coverRevision ?? 0, stale};
  });
}

function freeze(state, ids) {
  const coverage = coverageView(state);
  return ids.map(id => {
    const {review, shape, observation} = selectedPlot(state, id);
    demand(review, 'missing_review', '存在尚未完成判读的图斑', 409, {plot: id});
    // 签发凭证固定签发当时的覆盖集合与据此得到的影像证据，后续补覆盖不改变旧成果。
    const evaluation = judge(shape, observation, coverage);
    return {id, label: shape.label, x: shape.x, y: shape.y, review, observation, evaluation,
      coverage: structuredClone(coverage)};
  });
}

export function issue(state, input, at) {
  const heading = word(input.heading, '成果标题', 72);
  const author = word(input.author, '发布岗位', 40);
  const ids = input.plots;
  demand(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length,
    'invalid_selection', '须选择不同的、已判读的图斑');
  const rows = freeze(state, [...ids].sort());
  const signature = rows.map(row => row.id + ':' + row.review.revision + ':' + row.review.cover).join('|');
  demand(!Object.values(state.editions).some(row => row.signature === signature),
    'already_issued', '这批图斑的这些判读记录已签发', 409);
  const id = 'A-' + String(state.nextEdition++).padStart(3, '0');
  state.editions[id] = structuredClone({id, author, heading, at, rows, signature, basedOn: state.sequence});
  return {edition: id};
}

export function recently(state) {
  return Object.values(state.editions).map(({id, heading, basedOn, rows, at}) => ({
    id, heading, basedOn, count: rows.length, at,
  })).reverse();
}

export function edition(state, id) {
  const {signature, ...data} = item(state.editions, id, '成果');
  return data;
}

export function report(data) {
  const quote = value => {
    const cell = String(value);
    const escaped = /^[=+@\-]/u.test(cell) ? "'" + cell : cell;
    return '"' + escaped.replaceAll('"', '""') + '"';
  };
  return [
    ['成果编号', '图斑', '判读结果', '观测日', '判读记录', '说明'],
    ...data.rows.map(row => [data.id, row.label, outcomes[row.review.result],
      row.observation.day, row.review.revision, row.review.explanation]),
  ].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

export function difference(left, right) {
  const before = new Map(left.rows.map(row => [row.id, row]));
  const after = new Map(right.rows.map(row => [row.id, row]));
  const added = right.rows.filter(row => !before.has(row.id)).map(row => row.id);
  const removed = left.rows.filter(row => !after.has(row.id)).map(row => row.id);
  const updated = right.rows.flatMap(row => {
    const previous = before.get(row.id);
    if (!previous || previous.review.revision === row.review.revision) return [];
    return [{id: row.id, label: row.label, old: previous.review.result, current: row.review.result,
      first: previous.observation.day, last: row.observation.day}];
  });
  return {from: left.id, to: right.id, added, removed, updated};
}
