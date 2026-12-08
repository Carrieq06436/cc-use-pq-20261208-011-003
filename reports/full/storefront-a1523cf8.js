function money(minor) {
  return '¥' + (minor / 100).toFixed(2);
}

function businessDay(day) {
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai', month:'long', day:'numeric',
  }).format(new Date(Date.UTC(2026, 10, 15 + day)));
}function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}const storageKey = 'harvest-cart-v1';

function restore(storage) {
  try {
    const list = JSON.parse(storage.getItem(storageKey));
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.name === 'string' && typeof row.unit === 'string' &&
      typeof row.sku === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(row.sku) &&
      Number.isInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 300).slice(0,12);
  } catch {
    return [];
  }
}

function createCart(storage) {
  let rows = new Map(restore(storage).map(row => [row.sku,row]));
  const listeners = new Set();
  function write(next) {
    rows = next;
    const result = [...next.values()];
    try {
      storage.setItem(storageKey,JSON.stringify(result));
    } catch {
      // The open tab can still edit the cart when storage is unavailable.
    }
    for (const listener of listeners) listener(result.length);
  }
  return {
    selection() {
      return structuredClone([...rows.values()]);
    },
    count() {
      return rows.size;
    },
    quantity(sku) {
      return rows.get(sku)?.quantity ?? 0;
    },
    add(item) {
      if (rows.size === 12 && !rows.has(item.sku)) return false;
      const {sku,name,unit,min} = item;
      const quantity = Math.min(300,rows.has(sku) ? rows.get(sku).quantity+1 : min);
      write(new Map(rows).set(sku,{sku,name,unit,quantity}));
      return true;
    },
    set(sku,quantity) {
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 300 || !rows.has(sku)) return false;
      const next = new Map(rows);
      if (quantity === 0) next.delete(sku);
      else next.set(sku,{...next.get(sku),quantity});
      write(next);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}function sessionStore() {
  try {
    return sessionStorage;
  } catch {
    return {getItem:() => null,setItem:() => {}};
  }
}

const cart = createCart(sessionStore());
const list = document.querySelector('#products');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const cartCount = document.querySelector('#count');
const cartOpen = document.querySelector('#cart-open');
const form = document.querySelector('#search-form');
let controller;
let panelVersion = 0;
let release = () => {};

function handleAdd(product) {
  const accepted = cart.add(product);
  status.textContent = accepted ? product.name+'已加入采购单' : '采购单最多选择十二种展品';
}

function render(records) {
  const cards = document.createDocumentFragment();
  for (const product of records) {
    const currency = money(product.price) + ' / ' + product.unit;
    const card = element('article','',{'data-sku':product.sku});
    const grade = element('p',product.band==='chilled' ? '冷藏' : '常温',{class:'band'});
    const detail = action('查看批次',event => openPanel('detail',event.currentTarget,product),{'data-detail':product.sku});
    const add = action('加入采购单',() => handleAdd(product),{'data-add':product.sku});
    add.setAttribute('aria-label','加入采购单：'+product.name);
    const controls = element('div','',{class:'row'});
    controls.append(detail,add);
    card.append(grade,element('h2',product.name),element('p',currency,{class:'price'}),controls);
    cards.append(card);
  }
  list.replaceChildren(cards);
  list.dataset.total = records.length;
  status.textContent = records.length ? '找到 '+records.length+' 件展品' : '未找到符合条件的展品';
}

async function browse() {
  controller?.abort();
  const current = controller = new AbortController();
  const args = new URLSearchParams({
    q:document.querySelector('#keyword').value,
    group:document.querySelector('#group').value,
  });
  status.textContent = '正在查询展品';
  try {
    const found = await request('/api/catalog?'+args,{signal:current.signal});
    if (controller !== current) return;
    render(found.records);
    if (document.body.dataset.ready !== 'true') {
      document.body.dataset.ready = 'true';
      performance.mark('list-ready');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    status.textContent = error.message;
    if (!document.body.dataset.ready) document.body.dataset.ready = 'error';
  }
}

function closePanel(origin) {
  panelVersion++;
  release();
  release = () => {};
  panel.hidden = true;
  panel.replaceChildren();
  delete panel.dataset.view;
  if (origin?.isConnected) origin.focus();
  else if (origin) cartOpen.focus();
}

async function openPanel(view,origin,product) {
  closePanel();
  const version = panelVersion;
  const close = action('关闭',() => closePanel(origin),{id:'close-panel'});
  const content = element('div');
  content.replaceChildren(element('p','正在加载',{role:'status'}));
  panel.replaceChildren(close,content);
  panel.hidden = false;
  panel.dataset.view = 'loading';
  close.focus();
  performance.mark(view+'-start');
  try {
    const feature = view === 'detail' ? await Promise.resolve().then(function(){return batches}) : await Promise.resolve().then(function(){return purchase});
    if (version !== panelVersion) return;
    release = feature.mount(content,cart,product,() => handleAdd(product));
    panel.dataset.view = view;
    performance.mark(view+'-ready');
  } catch (error) {
    if (version === panelVersion) {
      content.replaceChildren(element('p',error.message,{role:'alert'}));
      panel.dataset.view = 'error';
    }
  }
}

form.addEventListener('submit',event => {
  event.preventDefault();
  void browse();
});
cartOpen.addEventListener('click',() => openPanel('purchase',cartOpen));
panel.addEventListener('keydown',event => {
  if (event.key === 'Escape') panel.querySelector('#close-panel')?.click();
});
cartCount.textContent = cart.count();
cart.subscribe(count => {cartCount.textContent = count;});
void browse();function mount$1(host,cart,product,add) {
  const controller = new AbortController();
  const heading = element('h2',product.name);
  const status = element('p','正在读取批次',{role:'status'});
  const detail = element('div','',{id:'batch-detail'});
  const button = action('加入采购单',add,{class:'primary'});
  const current = element('p','',{id:'batch-selection'});
  const update = () => {current.textContent = '采购单已选 '+cart.quantity(product.sku)+' '+product.unit;};
  const unsubscribe = cart.subscribe(update);
  update();
  host.replaceChildren(heading,status,detail,button,current);
  request('/api/product/'+product.sku,{signal:controller.signal}).then(result => {
    status.textContent = '';
    detail.append(element('p',result.description),
      element('p','起订 '+result.min+' '+result.unit+'，到货后至少保留 '+result.life+' 天售卖期。'),
      table(['批次','可发货','到期','账面余量'],result.lots.map(lot => [
        lot.id,businessDay(lot.ready),businessDay(lot.expiry),lot.quantity+' '+result.unit,
      ])));
    detail.dataset.ready = 'true';
    performance.mark('batch-data-ready');
  }).catch(error => {
    if (error.name !== 'AbortError') status.textContent = error.message;
  });
  return () => {
    unsubscribe();
    controller.abort();
  };
}var batches=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount$1});const recoveryKey = 'harvest-receipt-v1';
const maxStops = 3;

const issues = {
  MINIMUM:'未到起订数量',DAY_UNAVAILABLE:'所选日无法到货',
  BAND_UNAVAILABLE:'线路无法承运该温层',UNAVAILABLE:'符合发运日及保质期的库存不足',
};

function shipment(item) {
  return [
    item.band === 'chilled' ? '冷藏' : '常温',businessDay(item.dispatch),
    businessDay(item.arrival),item.units,money(item.charge),
  ];
}

function stopTitle(stop, index) {
  return '第'+(index+1)+'收货点 · '+stop.label+' · '+businessDay(stop.day);
}

function unreadyStops(quote) {
  return quote.stops.map((stop,index) => stop.ready ? null :
    '第'+(index+1)+'收货点（'+stop.label+'）').filter(Boolean);
}

function displayQuote(quote) {
  const container = element('div','',{id:'quote-result','data-feasible':String(quote.ready)});
  container.append(element('h3',quote.ready ? '报价明细' : '部分收货点暂无法承诺'));
  quote.stops.forEach((stop,index) => {
    const section = element('section','',{
      'data-stop-result':String(index),'data-stop-ready':String(stop.ready),
    });
    const rows = stop.lines.map(row => {
      let detail;
      if (row.issue) {
        const amount = row.available !== undefined ? ' · 可用 '+row.available+' '+row.unit : '';
        detail = issues[row.issue]+amount;
      } else {
        detail = row.lots.map(lot => lot.id+' × '+lot.quantity+'（'+businessDay(lot.expiry)+'到期）').join('，');
      }
      return [row.name,row.quantity+' '+row.unit,detail,row.issue ? '不可报' : money(row.value)];
    });
    section.append(element('h4',stopTitle(stop,index)),
      table(['展品','采购量','批次或原因','商品金额'],rows),
      table(['温层','发货','到货','数量','运费'],stop.consignments.map(shipment)),
      totals(stop.subtotal,stop.freight,stop.total));
    container.append(section);
  });
  container.append(element('h4','整单合计'),totals(quote.subtotal,quote.freight,quote.total));
  return container;
}

function displayReceipt(receipt) {
  const section = element('section','',{id:'receipt','data-number':receipt.number});
  section.append(element('h3','已确认 · '+receipt.number),
    element('p','确认编号 '+receipt.requestId,{id:'receipt-key'}));
  receipt.stops.forEach((stop,index) => {
    const part = element('section','',{'data-receipt-stop':String(index)});
    part.append(element('h4',stopTitle(stop,index)),
      table(['展品','数量','确认批次'],stop.lines.map(row => [
        row.name,row.quantity+' '+row.unit,row.lots.map(lot => lot.id+' × '+lot.quantity).join('，'),
      ])),
      totals(stop.subtotal,stop.freight,stop.total),
      element('a','下载本收货点供货清单',{
        href:'/api/packing/'+encodeURIComponent(receipt.requestId)+'/'+(index+1),
        id:'packing-stop-'+(index+1),download:'',
      }));
    section.append(part);
  });
  section.append(element('h4','整单合计'),totals(receipt.subtotal,receipt.freight,receipt.total),
    element('a','下载完整供货清单',{
      href:'/api/packing/'+encodeURIComponent(receipt.requestId),id:'packing-all',download:'',
    }));
  return section;
}

function mount(host, cart) {
  const stopsHost = element('div','',{id:'stops'});
  const status = element('p','正在准备配送选项',{id:'quote-status',role:'status'});
  const result = element('div');
  const addStop = action('添加收货点',appendStop,{id:'add-stop'});
  const place = action('确认承诺',confirm,{id:'confirm',class:'primary'});
  const quote = action('核算报价',refresh,{id:'quote',class:'primary'});
  const restore = element('input','',{id:'order-key',placeholder:'确认编号',maxlength:48});
  try {
    restore.value = sessionStorage.getItem(recoveryKey) ?? '';
  } catch {
    restore.value = '';
  }
  const recover = action('找回单据',lookup,{id:'recover'});
  const controller = new AbortController();
  let stops = [{destination:'',day:'1',quantities:new Map()}];
  let destinations = [];
  let dirty = 0;
  let loaded = false;
  let running = false;
  let active = null;
  let disposed = false;
  let recoveryId = 0;

  function syncStops() {
    const rows = cart.selection();
    for (const [index,stop] of stops.entries()) {
      const next = new Map();
      for (const row of rows) {
        next.set(row.sku,stop.quantities.get(row.sku) ?? (index === 0 ? row.quantity : 0));
      }
      stop.quantities = next;
    }
  }

  function stopPlans() {
    const rows = cart.selection();
    return stops.map(stop => ({
      destination:stop.destination,
      day:Number(stop.day),
      lines:rows.map(row => ({sku:row.sku,quantity:stop.quantities.get(row.sku) ?? 0}))
        .filter(line => line.quantity > 0),
    }));
  }

  function sendableStops() {
    return stopPlans().filter(stop => stop.destination && stop.lines.length > 0);
  }

  function blockingReason() {
    const plans = stopPlans();
    for (const [index,stop] of plans.entries()) {
      if (stop.lines.length > 0 && !stop.destination) return '第'+(index+1)+'收货点尚未选择配送地';
    }
    if (!sendableStops().length) return '请填写至少一个收货点的数量';
    return null;
  }

  function controls() {
    if (disposed) return;
    place.disabled = running || !active;
    quote.disabled = running || !loaded || blockingReason() !== null;
    addStop.disabled = running || stops.length >= maxStops || cart.count() === 0;
    for (const control of stopsHost.querySelectorAll('select')) control.disabled = running || !loaded;
    for (const control of stopsHost.querySelectorAll('input,button')) control.disabled = running;
  }

  function change() {
    dirty++;
    active = null;
    result.replaceChildren();
    if (loaded) status.textContent = blockingReason() ?? '请按当前采购条件重新核算';
    controls();
  }

  function stopView(stop,index,rows) {
    const section = element('section','',{class:'stop','data-stop':String(index)});
    const heading = element('h3','第'+(index+1)+'收货点');
    const destination = element('select','',{'data-destination':'','aria-label':'第'+(index+1)+'收货点配送地'});
    destination.append(element('option','请选择收货点',{value:''}));
    for (const site of destinations) destination.append(element('option',site.label,{value:site.id}));
    destination.value = stop.destination;
    destination.addEventListener('change',() => {stop.destination = destination.value; change();});
    const day = element('select','',{'data-day':'','aria-label':'第'+(index+1)+'收货点到货日'});
    for (let i=0;i<=6;i++) day.append(element('option',businessDay(i),{value:String(i)}));
    day.value = stop.day;
    day.addEventListener('change',() => {stop.day = day.value; change();});
    const head = element('div','',{class:'row'});
    head.append(heading,labelled('配送地',destination),labelled('到货日',day));
    if (index > 0) {
      head.append(action('移除此收货点',() => {
        stops.splice(index,1);
        change();
        render();
      },{'data-remove-stop':String(index)}));
    }
    const items = rows.map(row => {
      const current = stop.quantities.get(row.sku) ?? 0;
      const quantity = element('input','',{type:'number',value:current,min:0,
        max:300,'aria-label':row.name+'第'+(index+1)+'收货点数量','data-quantity':row.sku});
      quantity.addEventListener('change',() => {
        const value = quantity.valueAsNumber;
        if (Number.isInteger(value) && value >= 0 && value <= 300) {
          stop.quantities.set(row.sku,value);
          change();
        } else {
          quantity.value = current;
        }
      });
      const count = element('td');
      count.append(quantity);
      if (index === 0) {
        const remove = element('td');
        remove.append(action('移除',() => cart.set(row.sku,0),{'aria-label':'移除'+row.name}));
        return [row.name,row.unit,count,remove];
      }
      return [row.name,row.unit,count];
    });
    const headings = index === 0 ? ['展品','单位','本点数量','操作'] : ['展品','单位','本点数量'];
    section.append(head,table(headings,items));
    return section;
  }

  function render() {
    const rows = cart.selection();
    if (!rows.length) {
      stopsHost.replaceChildren(element('p','请先将展品加入采购单。'));
    } else {
      stopsHost.replaceChildren(...stops.map((stop,index) => stopView(stop,index,rows)));
    }
    controls();
  }

  function appendStop() {
    if (stops.length >= maxStops) return;
    stops.push({destination:'',day:'1',quantities:new Map()});
    syncStops();
    change();
    render();
  }

  async function refresh() {
    const blocked = blockingReason();
    if (!loaded || running || blocked) {
      if (blocked && loaded) status.textContent = blocked;
      return;
    }
    const token = ++dirty;
    active = null;
    running = true;
    controls();
    status.textContent = '正在核算';
    performance.mark('quote-submit');
    try {
      const version = await request('/api/quote',{data:{stops:sendableStops()},signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayQuote(version));
      if (version.ready) {
        active = {requestId:'req-'+crypto.randomUUID(),purchase:version.purchase,proof:version.proof};
      }
      const failed = unreadyStops(version);
      status.textContent = version.ready ? '可提交本次承诺' :
        failed.join('、')+'暂无法承诺，请调整数量或配送条件';
      performance.mark('quote-result');
    } catch (error) {
      if (!disposed) status.textContent = error.message;
    } finally {
      running = false;
      controls();
    }
  }

  async function confirm() {
    if (!active || running) return;
    const pending = active;
    const token = ++dirty;
    running = true;
    controls();
    status.textContent = '正在确认库存承诺';
    performance.mark('confirm-submit');
    restore.value = pending.requestId;
    try {
      sessionStorage.setItem(recoveryKey,pending.requestId);
    } catch {
      // The visible receipt key remains available if storage is restricted.
    }
    try {
      const completed = await request('/api/orders',{data:pending,signal:controller.signal});
      if (disposed || token !== dirty) return;
      result.replaceChildren(displayReceipt(completed));
      active = null;
      status.textContent = completed.repeated ? '已找回原确认单据' : '已取得库存承诺';
      performance.mark('purchase-result');
    } catch (error) {
      if (disposed || token !== dirty) return;
      status.textContent = error.message;
      if (error.code === 'QUOTE_CHANGED') {
        active = null;
        result.replaceChildren(displayQuote(error.detail));
        const failed = unreadyStops(error.detail);
        status.textContent = failed.length ?
          failed.join('、')+'的承诺已失效，请重核后再次确认' :
          '批次承诺已调整，请核算后再次确认';
        performance.mark('quote-changed');
      }
    } finally {
      running = false;
      controls();
    }
  }

  async function lookup() {
    if (!restore.value) {
      status.textContent = '请填写确认编号';
      return;
    }
    const token = ++recoveryId;
    const version = dirty;
    try {
      const receipt = await request('/api/order/'+encodeURIComponent(restore.value.trim()),
        {signal:controller.signal});
      if (disposed || token !== recoveryId || version !== dirty) return;
      result.replaceChildren(displayReceipt(receipt));
      active = null;
      status.textContent = '已找回原确认单据';
      controls();
    } catch (error) {
      if (!disposed && token === recoveryId && version === dirty) status.textContent = error.message;
    }
  }

  const unsubscribe = cart.subscribe(() => {syncStops(); change(); render();});
  host.replaceChildren(element('h2','采购单'),stopsHost,addStop,quote,place,status,result,
    element('h3','查询已确认单据'),labelled('确认编号',restore),recover);
  syncStops();
  render();
  request('/api/delivery',{signal:controller.signal}).then(({destinations:found}) => {
    destinations = found;
    loaded = true;
    if (status.textContent === '正在准备配送选项') {
      status.textContent = blockingReason() ?? '请选择配送条件并核算';
    }
    render();
  }).catch(error => {
    if (!disposed) status.textContent = error.message;
  });
  return () => {
    disposed = true;
    controller.abort();
    unsubscribe();
  };
}var purchase=/*#__PURE__*/Object.freeze({__proto__:null,mount:mount});