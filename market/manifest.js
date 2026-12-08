import {businessDay,money} from './contract.js';

function csv(value) {
  let text = String(value);
  if (/^[=+@\-\t\r]/.test(text)) text = "'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

function separators(sheet) {
  return '\ufeff'+sheet.map(row => row.map(csv).join(',')).join('\r\n')+'\r\n';
}

function bandName(band) {
  return band === 'chilled' ? '冷藏' : '常温';
}

export function packingGroups(stop) {
  const groups = new Map(stop.consignments.map(consignment => [consignment.band,{
    ...consignment,
    parcels:[],
  }]));
  for (const row of stop.lines) {
    const target = groups.get(row.band);
    for (const lot of row.lots) {
      target.parcels.push({
        batch:lot.id,expiry:lot.expiry,quantity:lot.quantity,sku:row.sku,
        name:row.name,unit:row.unit,
      });
    }
  }
  return [...groups.values()];
}

function stopSection(sheet, receipt, stop, index) {
  sheet.push(
    ['收货点',index+1],
    ['配送地',stop.label],
    ['到货日',businessDay(stop.day)],
    ['商品小计',money(stop.subtotal)],
    ['发运费用',money(stop.freight)],
    ['收货点合计',money(stop.total)],
    [],
    ['温层','发货','到货','数量','运费'],
  );
  const groups = packingGroups(stop);
  for (const group of groups) {
    sheet.push([bandName(group.band),businessDay(group.dispatch),businessDay(group.arrival),
      group.units,money(group.charge)]);
  }
  sheet.push([],['温层','商品编号','展品','计量单位','批次','批次数量','到期']);
  for (const group of groups) {
    for (const row of group.parcels) {
      sheet.push([bandName(group.band),row.sku,row.name,row.unit,row.batch,row.quantity,businessDay(row.expiry)]);
    }
  }
}

export function dispatchSheet(receipt, stopIndex=null) {
  const sheet = [
    ['供货确认',receipt.number],
    ['确认编号',receipt.requestId],
  ];
  const wanted = stopIndex === null ? receipt.stops.map((_,index) => index) : [stopIndex];
  for (const [position,index] of wanted.entries()) {
    if (position > 0) sheet.push([]);
    stopSection(sheet,receipt,receipt.stops[index],index);
  }
  if (stopIndex === null) {
    sheet.push([],
      ['整单商品小计',money(receipt.subtotal)],
      ['整单发运费用',money(receipt.freight)],
      ['整单合计',money(receipt.total)]);
  }
  return separators(sheet);
}
