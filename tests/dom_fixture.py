from pathlib import Path
from playwright.sync_api import sync_playwright
p=Path(__file__).resolve().parents[1]
source=(p/'avito.js').read_text().split('export async function readPage',1)[1].split('export async function inspectTab',1)[0].strip()
read='(async function readPage'+source+')'
# Fixture only: do not contact Avito; replace the origin/path checks for about:blank.
read=read.replace("location.origin !== 'https://www.avito.ru'", 'false').replace("location.pathname.replace(/\\/$/, '') === '/orders/' + expectedId",'true')
guide='('+ (p/'field-guide.js').read_text().split('// A separate one-click guide')[0].replace('export function','function',1).strip()+')'
fixture='''<div data-marker="rootComponent"><div id="buyer">Анна</div><div id="date">2 декабря 2026</div><div id="time">12:30</div><div id="num">№ 123</div><section id="items"><article><span data-marker="title">Мешок 34 EUR / 40 RU</span><span data-marker="quantity">3 × 800 ₽</span></article><article><span data-marker="title">Мешок 42 EUR / 48 RU</span><span data-marker="quantity">1 шт.</span></article></section><div id="carrier">Почта России</div><div id="tracking">12345678901234</div><button id="open" onclick="document.querySelector('#qr').hidden=false">Показать QR-код</button><svg hidden id="qr" width="100" height="100"><rect x="5" y="5" width="40" height="40" fill="black"/></svg></div>'''
# SVG hidden attr doesn't actually hide SVG unless explicitly styled.
fixture='<style>[hidden]{display:none}</style>'+fixture.replace("document.querySelector('#qr').hidden=false","document.querySelector('#qr').removeAttribute('hidden')")
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 page=browser.new_page()
 page.set_content(fixture)
 page.evaluate("window.chrome = {runtime:{sendMessage:async msg=>{window.savedMapping=msg.mapping;return {value:true}}}}")
 start=page.evaluate(f'({guide})("test", '+repr(r'^(?:(?:[xх×]\s*)?(\d+)(?:\s*шт\.?)?|(\d+)\s*[xх×]\s*\d(?:[\d \u00a0\u202f]*\d)?(?:[.,]\d{1,2})?\s*(?:₽|руб\.?))$')+')')
 assert start['started']
 for selector in ['#buyer','#date','#num','article:first-child [data-marker=title]','article:first-child [data-marker=quantity]','#carrier','#tracking','#open','#qr']:
  page.locator(selector).click(force=True)
 page.wait_for_function('window.savedMapping !== undefined')
 mapping=page.evaluate('window.savedMapping')
 print('Guide saved fields:', sorted(mapping))
 assert len(mapping)==10, mapping
 page.set_content(fixture)
 result=page.evaluate(f'({read})',{'kind':'detail','map':mapping,'orderLink':'a','expectedId':'test','timeout':1000})
 print(result)
 assert len(result['items'])==2 and 'time' not in result and result['barcode']['kind']=='svg'
 # Account selection survives changing seller names and rejects duplicate DOM matches.
 accountGuide='(function startAccountGuide'+(p/'field-guide.js').read_text().split('export function startAccountGuide',1)[1].strip()+')'
 page.set_content('<aside><div data-marker="profile-name"><span>Надежда</span> <span>Наряжайкина</span></div></aside><main><div>Покупатель Анна</div></main>')
 page.evaluate("window.chrome={runtime:{sendMessage:async msg=>{window.savedAccount=msg.selector;return {value:'Наряжайкина'}}}}")
 assert page.evaluate(f'({accountGuide})("test", ["Надежда Наряжайкина", "XLady"])')['started']
 page.get_by_text('Надежда',exact=True).click()
 page.wait_for_function('window.savedAccount !== undefined')
 selector=page.evaluate('window.savedAccount')
 assert selector=='[data-marker="profile-name"]', selector
 page.set_content('<aside><div data-marker="profile-name">Надежда Наряжайкина</div></aside>')
 args={'kind':'account','map':{'account':selector},'orderLink':'a','expectedId':'test','timeout':1000}
 assert page.evaluate(f'({read})',args)['account']=='Надежда Наряжайкина'
 page.locator('[data-marker="profile-name"]').evaluate("el=>el.innerText='XLady'")
 assert page.evaluate(f'({read})',args)['account']=='XLady'
 page.locator('aside').evaluate("el=>el.append(el.firstElementChild.cloneNode(true))")
 assert page.evaluate(f'({read})',args)['account']==''
 print('Account selection and changed / ambiguous profile tested.')
 browser.close()

# Three observed layouts, plus different products and incomplete render. No real account data.
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 page=browser.new_page()
 def observed(items, carrier='Почты России', extra='', buyer='Анна', total=None):
  rows=''.join(f'<div class="row"><img alt=""><div><div>{title}</div><div><span>{count}</span> × <span>800 ₽</span></div></div><button>Чат</button></div>' for title,count in items)
  total=sum(c for _,c in items) if total is None else total
  return f'''<aside><div id="account">Продавец</div></aside><main><div><h1>Отправьте заказ через пункт {carrier}</h1><div>Назовите этот номер: <b>123 456 7890</b></div></div><div>Отправьте заказ</div>{extra}<div class="order"><h2>Заказ</h2>{rows}</div><div><h2>Стоимость</h2><div>{total} товара</div></div><aside><section><h2>Покупатель</h2><div>{buyer}</div><div>5.0 · 11 отзывов</div></section><section><h2>Что-то пошло не так?</h2><div>Заказ №123</div><div>От 2 декабря</div></section></aside></main>'''
 args={'kind':'detail','map':{'account':'#account','items':'#obsolete','title':'#obsolete','quantity':'#obsolete'},'orderLink':'a','expectedId':'123','timeout':1800}
 for positions,carrier,extra in [([('EUR 44 / 50 RU — мешок, 10 кг',3)],'Почты России','<section>Упакуйте товары вместе</section><section>Возьмите паспорт</section>'),([('EUR 44 / 50 RU — мешок, 10 кг',1)],'Почты России','<section>Возьмите паспорт</section>'),([('EUR 40 / 46 RU — мешок, 10 кг',1)],'Авито',''),([('EUR 34 / 40 RU — мешок',1),('EUR 42 / 48 RU — мешок',1),('EUR 44 / 50 RU — мешок',2)],'Авито','<section>Упакуйте товары вместе</section>'),([('Одинаковый товар',1),('Одинаковый товар',1)],'Авито','')]:
  page.set_content(observed(positions,carrier,extra))
  result=page.evaluate(f'({read})',args)
  assert 'error' not in result, result
  assert [i['title'] for i in result['items']]==[i[0] for i in positions], result
  assert [int(i['quantity'].split()[0]) for i in result['items']]==[i[1] for i in positions], result
  assert result['buyer']=='Анна' and result['date']=='2 декабря' and result['carrier']==carrier and result['orderNumber']=='123',result
 page.set_content(observed([('EUR 34 / 40 RU — мешок',1)],total=3))
 result=page.evaluate(f'({read})',args)
 assert 'найдено 1' in result['error'], result
 print('Semantic layouts: 5 valid cases and incomplete order rejection passed.')
 browser.close()
