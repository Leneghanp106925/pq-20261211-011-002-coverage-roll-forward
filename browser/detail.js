import {action, e, section, table} from './dom.js';
import {surface, paint, caption} from './draw.js';
import {fetchView, loadTile} from './read.js';
import {inspectPixels} from './pixel-inspection.js';
import {changePanel} from './change-panel.js';

function sensorText(id, item, results) {
  return [id, item.valid + '/' + item.total, item.change ?? '—', results[item.signal] ?? '覆盖不足'];
}

function contrast(board, detail) {
  const {evaluation} = detail;
  return [
    table('图层与现场证据', ['来源', '可对照格', '变化', '信号'], [
      sensorText('区域影像', evaluation.view.overview, board.outcomes),
      sensorText('细看影像', evaluation.view.detail, board.outcomes),
      ['地面', '—', '—', board.outcomes[evaluation.sources.ground] ?? '尚未采录'],
    ]),
    e('p', {class: 'explanation'}, board.guidance[evaluation.reason]),
  ];
}

function coverageNote(board, detail) {
  const {evaluation, shape} = detail;
  const view = evaluation.view.detail;
  const percent = Math.round((view.valid / view.total) * 100);
  const lines = [e('p', {class: 'secondary'},
    '细看两期共同有效格 ' + view.valid + '/' + view.total + '（' + percent + '%），' +
    (view.eligible ? '达到两期比较门槛，可参与判读。' : '不足 75%，不能单独据此作两期比较。'))];
  const batches = (board.coverage?.batches ?? []).filter(batch =>
    batch.plots.includes(shape.id) && batch.status === 'enabled');
  for (const batch of batches) {
    for (const row of batch.rows.filter(item => item.plot === shape.id)) {
      if (row.singlePeriod) {
        lines.push(e('p', {class: 'warning', role: 'status'},
          '补充批次 ' + batch.id + ' 只补了一期（' +
          row.periods.map(period => board.periods.find(item => item.id === period)?.label ?? period).join('、') +
          '），新增细格在另一期没有对应观测，配对数仍为 ' + view.valid +
          '，对应位置不足以作两期比较，需直接地面观察补证。'));
      }
    }
  }
  return e('div', {class: 'coverage-note'}, lines);
}

export async function render({board, selected, signal, go}) {
  const sequence = selected.sequence ?? board.sequence;
  const data = await fetchView('/api/plot/' + selected.id, signal, {sequence});
  const {shape, observation, review, stale, previousReview} = data;
  const frames = await Promise.all(board.periods.map(async item => {
    const image = await loadTile('detail', item.id, shape.x, shape.y, signal, sequence);
    const canvas = surface('细看影像 ' + item.label, image.width, image.height, 'detail-tile');
    paint(canvas, image);
    return {figure: e('figure', {}, canvas, e('figcaption', {}, item.label)), image};
  }));
  const reopen = stale && previousReview ? e('p', {class: 'warning', role: 'alert'},
    '新细看覆盖已启用，原 ' + board.outcomes[previousReview.result] +
    ' 判读已过期，须重审；在重审完成前不能再次签发该图斑。') : null;
  return section(caption(shape),
    reopen,
    e('div', {class: 'pair'}, frames.map(frame => frame.figure)),
    changePanel(...frames.map(frame => frame.image)),
    inspectPixels(...frames.map(frame => frame.image)),
    coverageNote(board, data),
    contrast(board, data),
    review && e('p', {}, '已判读 · ' + board.outcomes[review.result]),
    observation && e('p', {}, '第 ' + observation.day + ' 日地面记录 · ' + observation.note),
    e('div', {class: 'actions'},
      action('填写地面记录及判读', () => go({view: 'survey', id: shape.id})),
      action('返回区域图斑', () => go({view: 'map'}))));
}
