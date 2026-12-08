import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogueWithExtra,createCatalogue,featured,startingLots} from '../market/catalog.js';
import {businessDay,cleanStop,cleanStops,cleanPurchase,integer} from '../market/contract.js';
import {endpoint,evaluateDelivery,options,summarizeDelivery} from '../market/delivery.js';
import {priceOrder} from '../market/allocation.js';

const stops = (...list) => ({stops:list});
const stop = (lines, destination='expo', day=1) => ({lines,destination,day});
const line = (sku,quantity) => ({sku,quantity});

test('目录先按分类与规范化关键词过滤，返回查品所需字段',() => {
  const catalog = catalogueWithExtra(18);
  const all = catalog.browse();
  assert.equal(all.length,24);
  assert.equal(new Set(all.map(row => row.sku)).size,24);
  assert.deepEqual(catalog.browse({group:'fresh',query:' ＣＯＲＮ '}).map(item => item.sku),
    ['corn','white-corn']);
  assert.ok(catalog.browse({query:'杂粮'}).length === 0);
  assert.ok(catalog.browse({query:'莜麦'}).every(row => row.group === 'grain'));
  for (const product of all) {
    assert.deepEqual(Object.keys(product).sort(),['band','group','min','name','price','sku','unit']);
    assert.equal(typeof product.price,'number');
  }
});

test('目录与扩展批次不允许越界或身份冲突',() => {
  assert.throws(() => catalogueWithExtra(301),{code:'INVALID_INPUT'});
  assert.throws(() => catalogueWithExtra(-1),{code:'INVALID_INPUT'});
  assert.throws(() => createCatalogue([...featured,featured[0]],startingLots),{code:'CATALOGUE'});
  const orphan = {...startingLots[0],sku:'not-known'};
  assert.throws(() => createCatalogue(featured,[orphan]),{code:'CATALOGUE'});
  const inverted = {...startingLots[0],expiry:1,ready:2};
  assert.throws(() => createCatalogue(featured,[inverted]),{code:'INVALID_INPUT'});
  const unknown = {...featured[0],band:'frozen'};
  assert.throws(() => createCatalogue([unknown],[]),{code:'CATALOGUE'});
  const catalog = catalogueWithExtra(0);
  assert.throws(() => catalog.get('missing'),{code:'UNKNOWN_PRODUCT'});
  assert.throws(() => catalog.browse({group:'other'}),{code:'INVALID_QUERY'});
  assert.throws(() => catalog.browse({query:'粮'.repeat(101)}),{code:'INVALID_QUERY'});
});

test('产品构造和库存查询隔离调用者变更',() => {
  const products = structuredClone(featured);
  const lots = structuredClone(startingLots);
  const catalog = createCatalogue(products,lots);
  const stock = catalog.inventory();
  stock.set('corn-early',0);
  products[0].sku = 'modified';
  lots[0].expiry = 99;
  assert.equal(catalog.get('oat').name,'石磨莜麦面');
  assert.equal(catalog.lot('oat-early').expiry,5);
  assert.equal(catalog.inventory().get('corn-early'),6);
  assert.throws(() => {catalog.lots('oat').pop();},TypeError);
  assert.throws(() => {catalog.get('oat').price = 5;},TypeError);
});

test('收货点输入标准化顺序并拒绝重复商品和额外字段',() => {
  const initial = stop([line('potato',1),line('corn',3)]);
  const value = cleanStop(initial);
  assert.deepEqual(value.lines,[line('corn',3),line('potato',1)]);
  assert.equal(initial.lines[0].sku,'potato');
  const invalid = [
    stop([]),stop([line('corn',0)]),stop([line('corn',301)]),
    stop([line('Corn',3)]),stop([line('corn',3),line('corn',4)]),
    stop([line('corn',3)],'expo',7),stop([line('corn',3)],'expo',1.5),
    stop([line('corn','3')]),{...initial,total:0},null,
  ];
  for (const attempt of invalid) {
    assert.throws(() => cleanStop(attempt),{code:'INVALID_INPUT'});
  }
  assert.throws(() => cleanPurchase({requestId:'ok',proof:'x',purchase:stops(initial)}),{code:'INVALID_INPUT'});
  assert.throws(() => integer(Infinity,1,3,'金额'),{code:'INVALID_INPUT'});
  assert.equal(businessDay(0),'11月15日');
});

test('采购单需一至三个收货点，同一商品可出现在不同收货点',() => {
  const one = stop([line('corn',3)]);
  assert.deepEqual(cleanStops(stops(one)).stops.length,1);
  const pair = cleanStops(stops(one,stop([line('corn',4)],'hangzhou',3),stop([line('oat',2)],'datong',3)));
  assert.equal(pair.stops.length,3);
  assert.equal(pair.stops[1].lines[0].sku,'corn');
  assert.throws(() => cleanStops({stops:[]}),{code:'INVALID_INPUT'});
  assert.throws(() => cleanStops(stops(one,one,one,one)),{code:'INVALID_INPUT'});
  assert.throws(() => cleanStops({stops:[one],total:0}),{code:'INVALID_INPUT'});
  assert.throws(() => cleanStops(null),{code:'INVALID_INPUT'});
  assert.throws(() => cleanStops(stops({...one,extra:1})),{code:'INVALID_INPUT'});
});

test('不同线路确定发货日、温层和禁运日',() => {
  assert.deepEqual(evaluateDelivery('expo',0,'chilled'),
    {band:'chilled',day:0,destination:'expo',dispatch:0,label:'展馆自提'});
  assert.equal(evaluateDelivery('hangzhou',0,'ambient').reason,'DAY_UNAVAILABLE');
  assert.equal(evaluateDelivery('hangzhou',5,'chilled').reason,'DAY_UNAVAILABLE');
  assert.equal(evaluateDelivery('hangzhou',1,'chilled').dispatch,0);
  assert.equal(evaluateDelivery('datong',1,'ambient').reason,'DAY_UNAVAILABLE');
  assert.equal(evaluateDelivery('datong',3,'chilled').reason,'BAND_UNAVAILABLE');
  assert.equal(evaluateDelivery('datong',3,'ambient').dispatch,1);
  assert.throws(() => endpoint('uncovered'),{code:'UNKNOWN_DESTINATION'});
  const list = options();
  list[0].bands.pop();
  assert.equal(options()[0].bands.length,2);
  assert.ok(list.every(site => !('base' in site)));
});

test('同温层合单计费，冷藏附加费用只收一次',() => {
  const freight = summarizeDelivery('hangzhou',[
    {band:'chilled',quantity:2,dispatch:2,arrival:3},
    {band:'chilled',quantity:4,dispatch:2,arrival:3},
    {band:'ambient',quantity:2,dispatch:2,arrival:3},
  ]);
  assert.deepEqual(freight,[
    {band:'ambient',units:2,dispatch:2,arrival:3,charge:1370},
    {band:'chilled',units:6,dispatch:2,arrival:3,charge:2560},
  ]);
  const pickupFreight = summarizeDelivery('expo',freight.map(group => ({
    band:group.band,quantity:group.units,dispatch:group.dispatch,arrival:group.arrival,
  })));
  assert.equal(pickupFreight.reduce((sum,row) => sum+row.charge,0),0);
});

test('跨批按到期先后承诺，报价过程不扣库存',() => {
  const catalog = catalogueWithExtra(0);
  const inventory = catalog.inventory();
  const request = stops(stop([line('corn',8),line('oat',7)]));
  const quote = priceOrder(catalog,inventory,request);
  assert.equal(quote.ready,true);
  assert.equal(quote.freight,0);
  assert.equal(quote.subtotal,8*2600+7*1950);
  assert.equal(quote.total,quote.subtotal);
  assert.deepEqual(quote.stops[0].lines[0].lots.map(({id,quantity}) => [id,quantity]),[
    ['corn-early',6],['corn-late',2],
  ]);
  assert.deepEqual(quote.stops[0].lines[1].lots.map(({id,quantity}) => [id,quantity]),[
    ['oat-early',5],['oat-late',2],
  ]);
  assert.equal(inventory.get('corn-early'),6);
  assert.equal(inventory.get('oat-late'),30);
});

test('同一批次跨收货点按顺序分配，合计不超过库存',() => {
  const catalog = catalogueWithExtra(0);
  const inventory = catalog.inventory();
  const both = stops(
    stop([line('corn',6)],'expo',1),
    stop([line('corn',6)],'expo',1),
  );
  const quote = priceOrder(catalog,inventory,both);
  assert.equal(quote.ready,true);
  assert.deepEqual(quote.stops[0].lines[0].lots.map(lot => [lot.id,lot.quantity]),[['corn-early',6]]);
  assert.deepEqual(quote.stops[1].lines[0].lots.map(lot => [lot.id,lot.quantity]),[['corn-late',6]]);
  const promised = quote.stops.flatMap(item => item.lines[0].lots);
  const perLot = new Map();
  for (const lot of promised) perLot.set(lot.id,(perLot.get(lot.id) ?? 0)+lot.quantity);
  assert.ok(perLot.get('corn-early') <= 6 && perLot.get('corn-late') <= 8);
  const tooMuch = priceOrder(catalog,inventory,stops(
    stop([line('corn',10)],'expo',1),
    stop([line('corn',10)],'expo',1),
  ));
  assert.equal(tooMuch.ready,false);
  assert.equal(tooMuch.proof,null);
  assert.equal(tooMuch.stops[0].ready,true);
  assert.equal(tooMuch.stops[1].lines[0].issue,'UNAVAILABLE');
  assert.equal(tooMuch.stops[1].lines[0].available,4);
  const failedFirst = priceOrder(catalog,inventory,stops(
    stop([line('corn',20)],'expo',1),
    stop([line('corn',14)],'expo',1),
  ));
  assert.equal(failedFirst.stops[0].lines[0].issue,'UNAVAILABLE');
  assert.equal(failedFirst.stops[1].ready,true);
  assert.deepEqual(failedFirst.stops[1].lines[0].lots.map(lot => [lot.id,lot.quantity]),
    [['corn-early',6],['corn-late',8]]);
});

test('每个收货点分别核算运费、到货日与温层限制',() => {
  const catalog = catalogueWithExtra(0);
  const quote = priceOrder(catalog,catalog.inventory(),stops(
    stop([line('corn',5)],'hangzhou',3),
    stop([line('potato',2)],'datong',3),
  ));
  assert.equal(quote.ready,true);
  const [hangzhou,datong] = quote.stops;
  assert.equal(hangzhou.label,'杭州城区');
  assert.deepEqual(hangzhou.consignments,[{band:'chilled',units:5,dispatch:2,arrival:3,charge:1200+85*5+850}]);
  assert.equal(hangzhou.freight,2475);
  assert.equal(datong.label,'大同集散点');
  assert.deepEqual(datong.consignments,[{band:'ambient',units:2,dispatch:1,arrival:3,charge:2100+105*2}]);
  assert.equal(quote.freight,2475+2310);
  assert.equal(quote.total,quote.subtotal+quote.freight);
  const cold = priceOrder(catalog,catalog.inventory(),stops(stop([line('corn',2)],'datong',3)));
  assert.equal(cold.stops[0].lines[0].issue,'BAND_UNAVAILABLE');
  assert.equal(cold.ready,false);
});

test('未到发货日、晚到影响保质期和库存耗尽各有证据',() => {
  const catalog = catalogueWithExtra(0);
  const inventory = catalog.inventory();
  const tooEarly = priceOrder(catalog,inventory,stops(stop([line('corn',7)],'hangzhou',1)));
  assert.equal(tooEarly.ready,false);
  assert.equal(tooEarly.proof,null);
  assert.equal(tooEarly.stops[0].lines[0].available,6);
  assert.deepEqual(tooEarly.stops[0].lines[0].excluded,{notReady:8,shelfLife:0,depleted:0});
  const tooLate = priceOrder(catalog,inventory,stops(stop([line('corn',9)],'expo',2)));
  assert.equal(tooLate.stops[0].lines[0].available,8);
  assert.deepEqual(tooLate.stops[0].lines[0].excluded,{notReady:0,shelfLife:6,depleted:0});
  inventory.set('corn-late',0);
  const none = priceOrder(catalog,inventory,stops(stop([line('corn',2)],'expo',2)));
  assert.equal(none.stops[0].lines[0].available,0);
  assert.deepEqual(none.stops[0].lines[0].excluded,{notReady:0,shelfLife:6,depleted:1});
});

test('报价指纹只跟踪承诺，重排输入或变动无承诺余量不致失效',() => {
  const catalog = catalogueWithExtra(0);
  const inv = catalog.inventory();
  const input = stops(stop([line('potato',1),line('corn',3)]));
  const original = priceOrder(catalog,inv,input);
  inv.set('corn-late',1);
  const other = priceOrder(catalog,inv,stops(stop([...input.stops[0].lines].reverse())));
  assert.notEqual(original.stops[0].lines[0].available,other.stops[0].lines[0].available);
  assert.equal(original.proof,other.proof);
  inv.set('corn-early',2);
  const changed = priceOrder(catalog,inv,input);
  assert.notEqual(original.proof,changed.proof);
  assert.equal(changed.ready,true);
  assert.deepEqual(changed.stops[0].lines[0].lots,[{id:'corn-early',quantity:2,expiry:4},
    {id:'corn-late',quantity:1,expiry:9}]);
});

test('多个错误同现，仍能展示合格行和按实际货物计算的运费',() => {
  const catalog = catalogueWithExtra(0);
  const quote = priceOrder(catalog,catalog.inventory(),stops(stop([
    line('corn',2),line('potato',2),line('oat',1),
  ],'datong',3)));
  assert.equal(quote.ready,false);
  assert.equal(quote.proof,null);
  assert.equal(quote.stops[0].lines.find(row => row.sku === 'corn').issue,'BAND_UNAVAILABLE');
  assert.equal(quote.stops[0].lines.find(row => row.sku === 'oat').issue,'MINIMUM');
  assert.equal(quote.stops[0].lines.find(row => row.sku === 'potato').lots[0].id,'potato-new');
  assert.equal(quote.stops[0].consignments.length,1);
  assert.equal(quote.stops[0].consignments[0].units,2);
  assert.equal(quote.total,2*3400+2100+2*105);
});
