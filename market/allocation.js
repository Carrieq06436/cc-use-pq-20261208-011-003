import {createHash} from 'node:crypto';
import {cleanStops} from './contract.js';
import {endpoint, evaluateDelivery, summarizeDelivery} from './delivery.js';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function eligible(lots, slot, life, inventory) {
  const available = [];
  const excluded = {notReady:0, shelfLife:0, depleted:0};
  for (const lot of lots) {
    const quantity = inventory.get(lot.id) ?? 0;
    if (quantity === 0) {
      excluded.depleted++;
    } else if (lot.ready > slot.dispatch) {
      excluded.notReady += quantity;
    } else if (lot.expiry - slot.day < life) {
      excluded.shelfLife += quantity;
    } else {
      available.push({...lot,quantity});
    }
  }
  available.sort((a,b) => a.expiry-b.expiry || a.ready-b.ready || a.id.localeCompare(b.id));
  return {available,excluded};
}

function allocateLots(available,wanted) {
  const picked = [];
  let outstanding = wanted;
  for (const lot of available) {
    const take = Math.min(outstanding,lot.quantity);
    picked.push({id:lot.id,quantity:take,expiry:lot.expiry});
    outstanding -= take;
    if (!outstanding) break;
  }
  return picked;
}

function quoteLine(catalog, inventory, stop, request) {
  const product = catalog.get(request.sku);
  const {sku,name,band,unit,price,min,life} = product;
  const row = {sku,name,band,unit,price,min,life,quantity:request.quantity};
  if (request.quantity < min) return {...row,issue:'MINIMUM'};
  const slot = evaluateDelivery(stop.destination,stop.day,band);
  if (slot.reason) return {...row,issue:slot.reason};
  const {available,excluded} = eligible(catalog.lots(sku),slot,life,inventory);
  const amount = available.reduce((sum,lot) => sum + lot.quantity,0);
  if (amount < request.quantity) {
    return {...row,issue:'UNAVAILABLE',available:amount,excluded,dispatch:slot.dispatch,arrival:slot.day};
  }
  return {...row,available:amount,dispatch:slot.dispatch,arrival:slot.day,
    lots:allocateLots(available,request.quantity),value:price * request.quantity};
}

function quoteStop(catalog, remaining, stop) {
  const site = endpoint(stop.destination);
  const lines = stop.lines.map(row => quoteLine(catalog,remaining,stop,row));
  // Lots promised to this stop are withheld from later stops, so one batch
  // can never be promised beyond its stock across receiving points.
  for (const row of lines) {
    if (row.issue) continue;
    for (const lot of row.lots) remaining.set(lot.id,remaining.get(lot.id)-lot.quantity);
  }
  const ready = lines.every(row => !row.issue);
  const viable = lines.filter(row => !row.issue);
  const consignments = summarizeDelivery(stop.destination,viable);
  const subtotal = viable.reduce((sum,row) => sum+row.value,0);
  const freight = consignments.reduce((sum,item) => sum+item.charge,0);
  return {
    destination:stop.destination, label:site.label, day:stop.day, ready,
    lines, consignments, subtotal, freight, total:subtotal+freight,
  };
}

export function priceOrder(catalog, inventory, input) {
  const purchase = cleanStops(input);
  const remaining = new Map(inventory);
  const stops = purchase.stops.map(stop => quoteStop(catalog,remaining,stop));
  const ready = stops.every(stop => stop.ready);
  const subtotal = stops.reduce((sum,stop) => sum+stop.subtotal,0);
  const freight = stops.reduce((sum,stop) => sum+stop.freight,0);
  const quote = {purchase, stops, subtotal, freight, total:subtotal+freight, ready};
  if (!ready) return {...quote,proof:null};
  // Remaining stock may change without changing any promise made by this quote.
  const promised = stops.map(stop => ({
    lines:stop.lines.map(({available,...line}) => line),
    consignments:stop.consignments, subtotal:stop.subtotal, freight:stop.freight,
  }));
  return {...quote,proof:fingerprint({purchase,promised})};
}
