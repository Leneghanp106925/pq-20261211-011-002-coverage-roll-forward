import {action, e, form, section, select, table, text} from './dom.js';
import {fetchView} from './read.js';

function reviewForm(board, data, send) {
  const {shape, observation, review} = data;
  const options = Object.entries(board.outcomes).map(([id, label]) => ({id, label}));
  return observation && !review && form('确认判读', input =>
    send('interpret', {...input, plot: shape.id}), [
    select('判读结果', 'result', options),
    text('判读人', 'author', {maxlength: 40}),
    text('判读说明', 'explanation', {maxlength: 180}),
  ]);
}

function visitForm(board, data, send) {
  const {shape, observation} = data;
  const options = Object.entries(board.outcomes).map(([id, label]) => ({id, label}));
  return form('保存地面观察', input => send('visit', {...input, day: Number(input.day), plot: shape.id}), [
    text('观测日', 'day', {type: 'number', min: 1, max: 31, value: Math.min(31, (observation?.day ?? 0) + 1)}),
    select('地面信号', 'result', options.filter(item => item.id !== 'unresolved')),
    select('观察方式', 'confidence', [{id: 'direct', label: '直接观察'}, {id: 'inferred', label: '间接观察'}]),
    text('记录人', 'staff', {maxlength: 40}),
    text('地面说明', 'note', {maxlength: 150}),
  ]);
}

function periodLabel(board, id) {
  return board.periods.find(item => item.id === id)?.label ?? id;
}

function coverageDesk(board, data, send) {
  const batches = (board.coverage?.batches ?? []).filter(batch => batch.plots.includes(data.shape.id));
  let checkFormNode;
  const checkForm = form('核对补充覆盖', input => {
    const periods = new FormData(checkFormNode).getAll('periods');
    if (!periods.length) {
      const error = checkFormNode.querySelector('.coverage-period-error');
      error.hidden = false;
      error.textContent = '请至少勾选一个观测时期';
      return;
    }
    send('cover_check', {plots: [data.shape.id], periods, source: input.source});
  }, [
    e('fieldset', {}, e('legend', {}, '资料覆盖的观测时期'),
      board.periods.map(item => e('label', {}, e('input', {
        type: 'checkbox', name: 'periods', value: item.id,
      }), item.label)),
      e('span', {class: 'warning coverage-period-error', role: 'alert', hidden: true})),
    text('资料来源', 'source', {maxlength: 72}),
  ]);
  checkFormNode = checkForm;
  const rows = batches.map(batch => {
    const row = batch.rows.find(item => item.plot === data.shape.id);
    const filled = Object.entries(row.filled)
      .map(([period, count]) => periodLabel(board, period) + ' 新增 ' + count + ' 格').join('，');
    const compare = row.singlePeriod
      ? '仅一期：无新增两期配对，覆盖 ' + Math.round(row.pairedCoverage * 100) + '%，不足以作两期比较'
      : '两期：配对覆盖 ' + Math.round(row.pairedCoverage * 100) + '%，' +
        (row.eligible ? '达到两期比较门槛' : '仍不足以作两期比较');
    const status = batch.status === 'enabled' ? '已启用' : '已核对待启用';
    const enable = batch.status === 'checked'
      ? action('启用 ' + batch.id, () => send('cover_enable', {batch: batch.id}))
      : e('span', {class: 'secondary'}, '已生效');
    return [batch.id, status, filled, compare, enable];
  });
  return e('div', {class: 'coverage-desk'},
    e('h3', {}, '补充细看覆盖'),
    checkForm,
    rows.length > 0 && table('补充批次', ['批次', '状态', '补入细格', '两期比较', '办理'], rows));
}

export async function render({board, selected, signal, send, go}) {
  const view = await fetchView('/api/plot/' + selected.id, signal, {sequence: board.sequence});
  const {shape, status, review, stale, previousReview, visits, evaluation} = view;
  const reopen = stale && previousReview ? e('p', {class: 'warning', role: 'alert'},
    '补充覆盖使原 ' + board.outcomes[previousReview.result] + ' 判读过期，重审完成前该图斑不能再次签发。') : null;
  return section(shape.label + ' · 地面核验', e('p', {}, status),
    reopen,
    e('p', {}, '证据指向 ' + board.outcomes[evaluation.result] + ' · ' + board.guidance[evaluation.reason]),
    review && e('p', {class: 'confirmed'}, '本版判读已登记 · ' + review.explanation),
    visitForm(board, view, send),
    reviewForm(board, view, send),
    coverageDesk(board, view, send),
    visits.length > 0 && table('地面记录', ['日期', '判读信号', '方式', '说明'], visits.map(item =>
      [item.day, board.outcomes[item.result], item.confidence === 'direct' ? '直接' : '间接', item.note])),
    action('返回影像对照', () => go({view: 'detail', id: shape.id})));
}
