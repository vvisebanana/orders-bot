import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, DEFAULT_TEMPLATE, formatOrder, formatDate, messageEntities, withBarcodeNote, orderKey, orderQuantity, recoverDelivery, Problem, validDestination } from '../model.js';
import { deliver, telegram } from '../telegram.js';
import { sourceBlob } from '../avito.js';
const config = {...DEFAULTS, token:'123456789:TEST_ONLY_NOT_A_REAL_TOKEN_123456'};
const record = () => ({key:'seller::test', id:'test', status:'new'});
const asset = {blob: new Blob(['fixture'], {type:'image/png'}), name:'code.png'};
const text = 'Заказ №123\n\nНомер отправления: 1234567890';

test('destination defaults and token absent', () => {
 assert.equal(DEFAULTS.token, ''); assert.equal(DEFAULTS.chatId, '-1005742892676'); assert.equal(DEFAULTS.threadId, '7'); assert.equal(DEFAULTS.enabled,false); validDestination(config);
});
test('exact titles, several items, order number, date, and quantity', () => {
 const msg = formatOrder({id:'urlid',orderNumber:'987',date:'2 декабря 2026',time:'13:10',buyer:'Тест',carrier:'Почта России',tracking:'0000000012',url:'https://www.avito.ru/orders/urlid',items:[{title:'Одежда 34 EUR / 40 RU',quantity:3},{title:'Одежда 42 EUR / 48 RU',quantity:1}]},DEFAULTS.sellers[0],DEFAULT_TEMPLATE);
 assert.match(msg,/№987 от 2 декабря 2026\n/); assert.match(msg,/34 EUR \/ 40 RU — 3 шт\./); assert.match(msg,/42 EUR \/ 48 RU — 1 шт\./); assert.match(msg,/Номер отправления: 0000000012$/);
 assert.equal(orderQuantity('3 × 800 ₽'),3); assert.equal(orderQuantity('3 шт.'),3);
 assert.equal(formatDate('2 декабря, 13:10'),'2 декабря'); assert.equal(formatDate('2 декабря'),'2 декабря'); assert.ok(!msg.includes('13:10')); assert.deepEqual(messageEntities(msg).map(e=>msg.slice(e.offset,e.offset+e.length)),['34 EUR / 40 RU — 3 ШТ.','42 EUR / 48 RU — 1 ШТ.','Тест','3 шт.','1 шт.','Номер отправления: 0000000012']);
 assert.notEqual(orderKey(DEFAULTS.sellers[0],'same'),orderKey(DEFAULTS.sellers[1],'same'));
});
test('one original document with caption and persisted delivery, repeated send skipped', async () => {
 const r=record(), calls=[], writes=[];
 const ctx={config,write:async x=>writes.push(structuredClone(x)),request:async(c,m,d)=>{calls.push({m,d});return 77;}};
 await deliver(r,asset,text,ctx); await deliver(r,asset,text,ctx);
 assert.equal(calls.length,1); assert.equal(calls[0].m,'sendDocument'); assert.equal(calls[0].d.document,asset.blob); assert.equal(calls[0].d.caption,text); assert.equal(calls[0].d.caption_entities[0].type,'bold'); assert.equal(writes[0].inFlight,true); assert.equal(r.status,'sent'); assert.equal(r.documentId,77);
});
test('three orders produce three separate requests including QR/PDF original', async () => {
 const calls=[]; const ctx={config,write:async()=>{},request:async(c,m,d)=>{calls.push({m,d});return calls.length;}};
 for (const [i,type] of ['image/png','image/svg+xml','application/pdf'].entries()) await deliver({...record(),id:String(i)}, {blob:new Blob(['fixture'],{type}),name:'code-'+i},text,ctx);
 assert.equal(calls.length,3); assert.ok(calls.every(c=>c.m==='sendDocument'));
});
test('ambiguous error preserved, crash recovery never automatically marks sent', async () => {
 const r=record(); await assert.rejects(deliver(r,asset,text,{config,write:async()=>{},request:async()=>{throw new Problem('telegram','lost',{uncertain:true});}}));
 assert.equal(r.status,'unknown'); assert.equal(recoverDelivery({...r,inFlight:true}).status,'unknown');
});
test('overlong message fails without sending', async () => {
 let count=0; await assert.rejects(deliver(record(),asset,'x'.repeat(1025),{config,write:async()=>{},request:async()=>{count++;return 1;}})); assert.equal(count,0);
});
test('legacy partially delivered document resumes without repeating caption', async () => {
 const calls=[]; const r={...record(),captionId:10,deliveryStyle:'document',frozenMessage:text}; await deliver(r,asset,text,{config,write:async()=>{},request:async(c,m,d)=>{calls.push({m,d});return 11;}}); assert.equal(calls.length,1); assert.equal(calls[0].d.reply_parameters.message_id,10);
});
test('Telegram request passes chat, topic, caption and original bytes, without using network', async () => {
 const id=await telegram(config,'sendDocument',{document:asset.blob,fileName:asset.name,caption:text},async(url,options)=>{
  assert.match(url,/api\.telegram\.org\/bot/); assert.equal(options.body.get('chat_id'),config.chatId); assert.equal(options.body.get('message_thread_id'),'7'); assert.equal(options.body.get('caption'),text); assert.equal(await options.body.get('document').text(),'fixture'); return {ok:true,status:200,json:async()=>({ok:true,result:{message_id:7}})};
 }); assert.equal(id,7);
});
test('original image blob is retained; missing code fails', async () => {
 const blob=await sourceBlob({source:'data:image/png;base64,AAECAw==',kind:'image'},config,'test'); assert.equal(blob.blob.size,4); await assert.rejects(sourceBlob(null,config,'test'));
});

import { barcodeFormat, code128Widths } from '../barcode.js';
test('all carriers generate Code 128 candidates, known formats recognized, unknown formats flagged', () => {
 const cases = [ ['Почта России','805 103 281 70577','80510328170577','C',true], ['Авито','0012345678','0012345678','C',true], ['СДЭК','1234567890','1234567890','C',false], ['5Post','123456789','123456789','B',false], ['DPD','AB12345-9','AB12345-9','B',false], ['Почта России','12345678901234','12345678901234','C',false] ];
 for (const [carrier,number,value,charset,verified] of cases) {
  const result=barcodeFormat(carrier,number); assert.equal(result.value,value); assert.equal(result.charset,charset); assert.equal(result.verified,verified); const widths=code128Widths(value,charset); assert.ok(widths.length>0); assert.equal(widths.slice(-7).join(''),'2331112');
 }
 assert.equal(barcodeFormat('СДЭК',''),null); assert.equal(barcodeFormat('СДЭК','номер неизвестен'),null);
 assert.equal(withBarcodeNote(text,{generated:true,verified:true}),text);
 const flagged=withBarcodeNote(text,{generated:true,verified:false}); assert.match(flagged,/Формат ТК ещё не проверен/); assert.ok(flagged.endsWith('Номер отправления: 1234567890'));
});
test('generated code for unfamiliar carrier can be delivered in one message with warning', async () => {
 const r=record(), calls=[]; const msg=withBarcodeNote('Покупатель: Анна\n• Мешок — 3 шт.\nНомер отправления: 1234567890',{generated:true,verified:false});
 await deliver(r,asset,msg,{config,write:async()=>{},request:async(c,m,d)=>{calls.push({m,d});return 1;}});
 assert.equal(calls.length,1); assert.match(calls[0].d.caption,/Формат ТК ещё не проверен/); assert.deepEqual(calls[0].d.caption_entities.map(e=>msg.slice(e.offset,e.offset+e.length)),['Анна','3 шт.','Номер отправления: 1234567890']);
});

import { resolveSeller } from '../model.js';
test('seller is resolved from actual account, not saved manual selection', () => {
 assert.equal(resolveSeller({...DEFAULTS,sellerId:'default-x'},'Надежда\nНаряжайкина').id,'default-h');
 assert.equal(resolveSeller({...DEFAULTS,sellerId:'default-h'},'XLady').id,'default-x');
 for (const invalid of ['', 'Неизвестный', 'Наряжайкина']) assert.throws(()=>resolveSeller(DEFAULTS,invalid), e=>e.stage==='account'&&e.stop);
 assert.throws(()=>resolveSeller({...DEFAULTS,sellers:[...DEFAULTS.sellers,{id:'new',enabled:true,name:'XLady'}]},'XLady'));
 assert.throws(()=>resolveSeller({...DEFAULTS,sellers:DEFAULTS.sellers.map(s=>({...s,enabled:s.id!=='default-x'}))},'XLady'));
});

import { listingSize, orderHeadline } from '../model.js';
test('headline preserves listing size and covers multiple items, no invented conversions', () => {
 const variants = [
 ['EUR 44 / 50 RU — мешок женской одежды, 10 кг','EUR 44 / 50 RU'],
 ['Мешок 34 EUR / 40 RU','34 EUR / 40 RU'],
 ['Одежда EUR 36 / RU 42','EUR 36 / RU 42'],
 ['Одежда 38 EU / 44 RU','38 EU / 44 RU'],
 ['Одежда размер 46–48','размер 46–48'],
 ['Одежда без размера 10 кг','Одежда без размера 10 кг'],
 ];
 for (const [title, expected] of variants) assert.equal(listingSize(title),expected);
 const items = variants.slice(0,2).map(([title], i)=>({title,quantity:i+1}));
 assert.equal(orderHeadline({items}),'EUR 44 / 50 RU — 1 ШТ.\n34 EUR / 40 RU — 2 ШТ.');
 const msg = formatOrder({id:'123',date:'2 декабря',buyer:'Александра',carrier:'Почта России',tracking:'1234567890',url:'https://www.avito.ru/orders/123',items}, DEFAULTS.sellers[1], DEFAULT_TEMPLATE);
 assert.ok(msg.startsWith(orderHeadline({items})+'\n\n📦 Наряжайкина'));
 assert.deepEqual(messageEntities(msg).slice(0,2).map(e=>msg.slice(e.offset,e.offset+e.length)),orderHeadline({items}).split('\n'));
 assert.match(msg,/Александра/);
 assert.match(msg,/мешок женской одежды, 10 кг — 1 шт\./);
});

test('navigation reads interactive order DOM while browser still loading resources', async () => {
 const {awaitTab} = await import('../avito.js');
 const prev=globalThis.chrome;
 const tab={id:7,status:'loading',url:'https://www.avito.ru/orders/123'};
 globalThis.chrome={tabs:{get:async()=>tab},scripting:{executeScript:async()=>[{result:{origin:'https://www.avito.ru',path:'/orders/123',ready:'interactive',body:true}}]}};
 try { assert.equal(await awaitTab(7,'123',{timeout:50,poll:1}),tab); } finally {globalThis.chrome=prev;}
});
test('navigation waits for committed matching document, not old DOM', async () => {
 const {awaitTab} = await import('../avito.js'); const prev=globalThis.chrome; let calls=0;
 const tab={id:7,status:'loading',url:'https://www.avito.ru/orders'};
 globalThis.chrome={tabs:{get:async()=>tab},scripting:{executeScript:async()=>[{result:{origin:'https://www.avito.ru',path:++calls===1?'/orders/123':'/orders',ready:'interactive',body:true}}]}};
 try { assert.equal(await awaitTab(7,undefined,{timeout:100,poll:1}),tab); assert.equal(calls,2); } finally {globalThis.chrome=prev;}
});
test('navigation distinguishes login and inaccessible document', async () => {
 const {awaitTab} = await import('../avito.js'); const prev=globalThis.chrome;
 globalThis.chrome={tabs:{get:async()=>({status:'complete',url:'https://www.avito.ru/login'})}};
 try {
  await assert.rejects(awaitTab(7,undefined,{timeout:30,poll:1}), e=>e.stage==='login'&&e.stop);
  globalThis.chrome={tabs:{get:async()=>({status:'loading',url:'https://www.avito.ru/orders'})},scripting:{executeScript:async()=>{throw Error('no access')}}};
  await assert.rejects(awaitTab(7,undefined,{timeout:20,poll:1}), e=>e.stage==='loading'&&e.message.includes('браузер пока не разрешил'));
 } finally {globalThis.chrome=prev;}
});

import { resetPublishedOrders } from '../storage.js';
test('reset removes only sent active records of current seller using actual stored keys', async () => {
 const oldChrome = globalThis.chrome;
 const fixture = {
  config:{token:'test-only'},state:{telegramVerified:true,reviewedProfiles:{h:{}}},diagnostic:[],
  'order:actual-key-A':{sellerId:'h',id:'A',status:'sent',documentId:12},
  'order:actual-key-B':{sellerId:'h',id:'B',status:'sent',documentId:13},
  'order:other-profile':{sellerId:'x',id:'A',status:'sent'},
  'order:completed':{sellerId:'h',id:'C',status:'sent'},
  'order:uncertain':{sellerId:'h',id:'D',status:'unknown'},
  'order:partial':{sellerId:'h',id:'E',status:'send_error',documentId:14},
  'order:in-flight':{sellerId:'h',id:'F',status:'sent',inFlight:true}
 };
 const snapshot = structuredClone(fixture);
 globalThis.chrome = {storage:{local:{get:async()=>structuredClone(fixture),remove:async(keys)=>keys.forEach(k=>delete fixture[k])}}};
 try {
  assert.deepEqual(await resetPublishedOrders('h',['A','B','D','E','F']),['A','B']);
  delete snapshot['order:actual-key-A'];delete snapshot['order:actual-key-B'];
  assert.deepEqual(fixture,snapshot);
  assert.deepEqual(await resetPublishedOrders('h',['A','B']),[]);
 } finally { if(oldChrome===undefined) delete globalThis.chrome; else globalThis.chrome=oldChrome; }
});
