import {chromium} from 'playwright-core';
import {access,readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
import {boundStage,collectPage,interactiveEvidence,observePage} from './trace.js';
import {startMarket} from '../market/http.js';

export async function openChromium() {
  const executablePath = process.env.HARVEST_CHROMIUM ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';
  await access(executablePath);
  return chromium.launch({headless:true,executablePath,timeout:15000,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
}

export async function view(browser, url, performanceClass, errors = []) {
  const narrow = performanceClass === 'slow-mobile';
  const context = await browser.newContext({
    viewport:narrow ? {width:390,height:844} : {width:1280,height:900},
    serviceWorkers:'block',acceptDownloads:true,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(observePage);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled',{cacheDisabled:true});
    await session.send('Network.emulateNetworkConditions',{
      offline:false,latency:narrow ? 120 : 20,
      downloadThroughput:narrow ? 100000 : 625000,uploadThroughput:narrow ? 45000 : 400000,
    });
    await session.send('Emulation.setCPUThrottlingRate',{rate:narrow ? 4 : 1});
    const navigation = await page.goto(url);
    assert.equal(navigation.status(),200);
    await page.locator('body[data-ready="true"] [data-sku="corn"]').waitFor();
    return {page,context,release:await navigation.headerValue('x-release')};
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function detail(page) {
  await page.locator('[data-detail="corn"]').click();
  await page.locator('#batch-detail[data-ready="true"]').waitFor();
  assert.match(await page.locator('#batch-detail').textContent(),/corn-early.*corn-late/);
  await page.locator('#close-panel').click();
}

async function fillStop(page,index,plan) {
  const stop = page.locator('[data-stop="'+index+'"]');
  await stop.locator('[data-destination]').selectOption(plan.destination);
  await stop.locator('[data-day]').selectOption(String(plan.day));
  for (const [sku,quantity] of Object.entries(plan.quantities)) {
    const input = stop.locator('[data-quantity="'+sku+'"]');
    await input.fill(String(quantity));
    await input.press('Tab');
  }
}

async function fill(page,qty,location) {
  await page.locator('[data-add="corn"]').click();
  await page.locator('#cart-open').click();
  await page.locator('[data-stop="0"]').waitFor();
  await fillStop(page,0,{destination:location,day:1,quantities:{corn:qty}});
  await page.locator('#quote').click();
}

async function waitProposal(page, ready) {
  const item = page.locator('#quote-result[data-feasible="'+ready+'"]');
  await item.waitFor();
  return item.textContent();
}

async function confirmOrder(page, number) {
  await page.locator('#confirm:not([disabled])').waitFor();
  await page.locator('#confirm').click();
  await page.locator('#receipt[data-number="'+number+'"]').waitFor();
}

export async function exercise(browser,directory,workload) {
  const extra = workload === 'slow-mobile' ? 100 : 0;
  const server = await startMarket(directory,{extra});
  const contexts = [];
  const errors = [];
  try {
    const buyer = await view(browser,server.url,workload,errors);
    contexts.push(buyer.context);
    assert.equal(buyer.release,server.manifest.id);
    const {page} = buyer;
    const cards = await page.locator('[data-sku]').count();
    assert.equal(cards,extra+6);
    await page.locator('#group').selectOption('fresh');
    await page.locator('#search-form button').click();
    await page.locator('[data-sku="oat"]').waitFor({state:'hidden'});
    await detail(page);
    await page.locator('#group').selectOption('');
    await page.locator('#search-form button').click();
    await page.locator('[data-sku="oat"]').waitFor();
    // 供货充足：一张采购单分送三个收货点，一次成交。
    for (const sku of ['oat','buckwheat','millet','potato','white-corn']) {
      await page.locator('[data-add="'+sku+'"]').click();
    }
    await page.locator('#cart-open').click();
    await page.locator('[data-stop="0"] [data-quantity="oat"]').waitFor();
    await fillStop(page,0,{destination:'hangzhou',day:3,
      quantities:{oat:7,buckwheat:3,millet:0,potato:0,'white-corn':0}});
    await page.locator('#add-stop').click();
    await fillStop(page,1,{destination:'expo',day:2,quantities:{millet:3,'white-corn':4}});
    await page.locator('#add-stop').click();
    await fillStop(page,2,{destination:'datong',day:3,quantities:{potato:3}});
    await page.locator('#quote:not([disabled])').waitFor();
    await page.locator('#quote').click();
    const plenty = await waitProposal(page,true);
    assert.match(plenty,/oat-early × 5/);
    assert.match(plenty,/oat-late × 2/);
    assert.match(plenty,/millet-new × 3/);
    assert.match(plenty,/white-new × 4/);
    assert.match(plenty,/potato-new × 3/);
    assert.equal(await page.locator('[data-stop-result]').count(),3);
    await confirmOrder(page,'order-1');
    assert.equal(await page.locator('[data-receipt-stop]').count(),3);
    // 两个收货点争用同一批次：先核算，暂不确认。
    await page.locator('#close-panel').click();
    await page.locator('[data-add="corn"]').click();
    await page.locator('#cart-open').click();
    await page.locator('[data-stop="0"] [data-quantity="corn"]').waitFor();
    await fillStop(page,0,{destination:'expo',day:1,
      quantities:{corn:6,oat:0,buckwheat:0,millet:0,potato:0,'white-corn':0}});
    await page.locator('#add-stop').click();
    await fillStop(page,1,{destination:'hangzhou',day:3,quantities:{corn:8}});
    await page.locator('#quote:not([disabled])').waitFor();
    await page.locator('#quote').click();
    const contested = await waitProposal(page,true);
    assert.match(contested,/corn-early × 6/);
    assert.match(contested,/corn-late × 8/);
    // 另一位买手插单，提走同一批次的余量。
    const second = await view(browser,server.url,workload,errors);
    contexts.push(second.context);
    await detail(second.page);
    await fill(second.page,6,'expo');
    assert.match(await waitProposal(second.page,true),/corn-early × 6/);
    await confirmOrder(second.page,'order-2');
    // 原采购单整单回到待确认，并指明需要重核的收货点。
    const started = performance.now();
    await page.locator('#confirm').click();
    await page.getByText('第2收货点（杭州城区）的承诺已失效，请重核后再次确认').waitFor();
    const reviewMs = await page.evaluate(() => {
      const marks = performance.getEntriesByType('mark');
      const last = name => marks.filter(entry => entry.name === name).at(-1)?.startTime;
      return last('quote-changed')-last('confirm-submit');
    });
    assert.ok(reviewMs >= 0,'应记录从提交到解释出现的等待');
    const changed = page.locator('#quote-result[data-feasible="false"]');
    await changed.waitFor();
    assert.match(await page.locator('[data-stop-result="0"]').textContent(),/corn-late × 6/);
    assert.match(await page.locator('[data-stop-result="1"]').textContent(),/库存不足 · 可用 2 盒/);
    assert.equal(await page.locator('#confirm').isDisabled(),true);
    // 重核失效收货点的数量后，整单一次确认成功。
    const adjust = page.locator('[data-stop="1"] [data-quantity="corn"]');
    await adjust.fill('2');
    await adjust.press('Tab');
    await page.locator('#quote').click();
    const revised = await waitProposal(page,true);
    assert.match(revised,/corn-late × 6/);
    assert.match(revised,/corn-late × 2/);
    await confirmOrder(page,'order-3');
    const commitMs = performance.now()-started;
    const receiptStops = page.locator('[data-receipt-stop]');
    assert.equal(await receiptStops.count(),2);
    assert.match(await receiptStops.nth(0).textContent(),/展馆自提/);
    assert.match(await receiptStops.nth(1).textContent(),/杭州城区/);
    const original = await page.locator('#receipt').textContent();
    const key = await page.locator('#order-key').inputValue();
    const activeTrace = await page.evaluate(collectPage);
    const metrics = boundStage(activeTrace,server.manifest);
    const phases = interactiveEvidence(activeTrace,server.manifest);
    // 重新打开页面后仍能凭确认编号找回同一份多点确认结果。
    await page.locator('#close-panel').click();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    await page.locator('#cart-open').click();
    await page.locator('#order-key').fill(key);
    await page.locator('#recover').click();
    await page.locator('#receipt[data-number="order-3"]').waitFor();
    const recovered = await page.locator('#receipt').textContent();
    assert.equal(recovered,original);
    const previewMetrics = await page.evaluate(collectPage);
    const sheets = [];
    for (const [trigger,filename] of [['#packing-stop-1','order-3-stop-1.csv'],
      ['#packing-stop-2','order-3-stop-2.csv'],['#packing-all','order-3.csv']]) {
      const attachment = page.waitForEvent('download');
      await page.locator(trigger).click();
      const file = await attachment;
      assert.equal(file.suggestedFilename(),filename);
      sheets.push(await readFile(await file.path(),'utf8'));
    }
    assert.match(sheets[0],/展馆自提/);
    assert.match(sheets[0],/corn-late/);
    assert.doesNotMatch(sheets[0],/杭州城区/);
    assert.match(sheets[1],/杭州城区/);
    assert.match(sheets[1],/corn-late/);
    assert.doesNotMatch(sheets[1],/展馆自提/);
    assert.match(sheets[2],/展馆自提/);
    assert.match(sheets[2],/杭州城区/);
    const api = server.requests.filter(item => item.path.startsWith('/api/'));
    const orders = api.filter(item => item.path === '/api/orders');
    assert.deepEqual(orders.map(item => item.status),[201,201,409,201]);
    const quotes = api.filter(item => item.path === '/api/quote');
    assert.equal(quotes.length,4);
    const recovery = api.find(item => item.path.startsWith('/api/order/'));
    assert.equal(recovery?.status,200);
    const packing = api.filter(item => item.path.startsWith('/api/packing/'));
    assert.equal(packing.length,3);
    assert.ok(packing.every(item => item.status === 200));
    assert.deepEqual(errors,[]);
    return {workload,cards,mode:server.manifest.mode,browser:browser.version(),commitMs,reviewMs,metrics,phases,
      recovery:{path:recovery.path,modal:previewMetrics.marks['purchase-ready'],original,recovered},
      signals:{
        quotes:quotes.map(item => item.status),
        orders:orders.map(item => item.status),
        packing:packing.map(item => item.path),
      },
      api,observed:'公开目录、供货充足时多点一次成交、插单后整单回到待确认并指明重核收货点、按收货点出具供货清单'};
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
}
