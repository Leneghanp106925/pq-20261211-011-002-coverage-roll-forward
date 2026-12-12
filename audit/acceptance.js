import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {ledger} from '../station/ledger.js';
import {server} from '../station/server.js';
import {readProfile, destination} from './compile.js';
import {inspectWatershed, openAffectedPlot} from './path.js';
import {checkIdentity} from "./packet-audit.js";

import {compareBuilds, startMeasure, device, network, rate} from './observe.js';

const supplementBudget = 11500;

export async function evaluate(browser, mode, files) {
  let tick = 0;
  const store = ledger(':memory:', () => new Date(Date.UTC(2026, 11, 11, 8, 0, tick++)));
  const http = server(store, join(destination, mode));
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  let context;
  try {
    context = await browser.newContext({...device, baseURL: 'http://127.0.0.1:' + http.address().port});
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const probe = await startMeasure(context, page, files);
    const business = await inspectWatershed(page, probe.measure);

    // 全新会话：从区域图首次打开受影响图斑到能判断两期覆盖，只取新增脚本与两期瓦片。
    const coldContext = await browser.newContext({...device, baseURL: 'http://127.0.0.1:' + http.address().port});
    const coldPage = await coldContext.newPage();
    coldPage.setDefaultTimeout(7500);
    const coldProbe = await startMeasure(coldContext, coldPage, files);
    await openAffectedPlot(coldPage, coldProbe.measure);
    const cold = await coldProbe.done();
    await coldContext.close();
    const affected = cold.stages.find(stage => stage.name === 'affected_detail');
    const bytes = affected.jsTransfer + affected.rasterTransfer;
    assert.ok(bytes <= supplementBudget, '补充覆盖打开成本 ' + bytes + ' 超过预算 ' + supplementBudget);
    assert.equal(affected.rasters.length, 2, '只应请求受影响图斑的两期细看瓦片');
    assert.deepEqual(affected.rasters.map(item => item.path).sort(),
      ['/api/raster/detail/early/0/2', '/api/raster/detail/late/0/2']);

    return {mode, business, supplementBytes: bytes, ...await probe.done()};
  } finally {
    await context?.close();
    const closed = once(http, 'close');
    http.close();
    http.closeAllConnections();
    await closed;
    store.close();
  }
}

const files = await readProfile();
const executablePath = process.env.WATERSHED_CHROMIUM ?? chromium.executablePath();
assert.ok(existsSync(executablePath), '未发现预装 Chromium');
const browser = await chromium.launch({executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const single = await evaluate(browser, 'single', files.single);
  const split = await evaluate(browser, 'split', files.split);
  compareBuilds(single, split);
  checkIdentity(single, split);

  console.log(JSON.stringify({
    browser: browser.version(), viewport: device.viewport, network, rate,
    supplementBudget, supplementBytes: {single: single.supplementBytes, split: split.supplementBytes},
    modes: [single, split].map(({mode, stages, coverage}) => ({mode, stages, coverage})),
    business: {diff: split.business.diff, first: split.business.first, last: split.business.last,
      recordedVisits: split.business.observation.visits.length,
      singlePeriodEligible: split.business.singleRow.eligible,
      reopened: split.business.reopened.stale,
      reReview: split.business.reReviewed.review.result,
      archivedDetailValid: split.business.archivedPath.row.evaluation.view.detail.valid},
  }, null, 2));
} finally {
  await browser.close();
}
