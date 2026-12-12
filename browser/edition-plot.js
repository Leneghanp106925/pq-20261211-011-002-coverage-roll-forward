import {action, e, section, table} from './dom.js';

export function evidence(data, board, go, frames) {
  const {row, observationsAfter, basedOn, coveragePeriods} = data;
  const statistics = row.evaluation.view;
  const periodsText = coveragePeriods.length
    ? coveragePeriods.map(id => board.periods.find(item => item.id === id)?.label ?? id).join('、')
    : '原始覆盖（无补充批次）';
  return section(data.id + ' · ' + row.label,
    e('p', {}, '签发工作版 ' + data.basedOn + ' · 当时的地面记录日 ' + row.observation.day),
    e('p', {class: 'secondary'}, '两期细看按签发时覆盖取据：' + periodsText +
      '；后续补充覆盖不会改写此处影像与证据。'),
    e('p', {}, board.outcomes[row.review.result] + ' · ' + row.review.explanation),
    frames && e('div', {class: 'pair'}, frames.map(frame => frame.figure)),
    e('p', {class: 'secondary'}, '本页细看瓦片固定到工作版 ' + basedOn + '，反映签发时原覆盖。'),
    table('签发时使用的影像', ['图层', '配对细格', '平均变化', '观测信号'], [
      ['区域', statistics.overview.valid, statistics.overview.change, board.outcomes[statistics.overview.signal]],
      ['细看', statistics.detail.valid, statistics.detail.change ?? '—', board.outcomes[statistics.detail.signal] ?? '覆盖不足'],
    ]),
    e('h3', {}, '签发之后的地面记录'),
    observationsAfter.length > 0 ? table('后续观测', ['日期', '地面信号', '观察方式'],
      observationsAfter.map(item => [item.day, board.outcomes[item.result], item.confidence === 'direct' ? '直接' : '间接']))
      : e('p', {}, '暂无新地面记录'),
    action('返回成果', () => go({view: 'atlas', edition: data.id})));
}
