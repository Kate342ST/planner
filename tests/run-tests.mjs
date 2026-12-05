#!/usr/bin/env node
// Тесты приложения. Запуск:  node tests/run-tests.mjs
// Каждый тест открывает app/index.html в headless Chrome и проверяет
// поведение как пользователь: клики, ввод, отрисовка, сохранение.
// Другой браузер:  CHROME=/путь/к/chrome node tests/run-tests.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(here, '..', 'app', 'index.html');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BUDGET = 1500; // мс виртуального времени на шаг

if (!existsSync(CHROME)) {
  console.error('Chrome не найден: ' + CHROME);
  console.error('Укажите путь: CHROME=/путь/к/chrome node tests/run-tests.mjs');
  process.exit(2);
}
if (!existsSync(APP)) {
  console.error('Не найден app/index.html: ' + APP);
  process.exit(2);
}

// обёртка: helpers + тело теста; результат — в document.title (RESULT:<urlencoded json>)
function wrap(body) {
  return `<script>
window.addEventListener('load', function(){
  setTimeout(function(){
    try{
      var finish = function(info){ document.title = 'RESULT:' + encodeURIComponent(JSON.stringify({pass:true, info:String(info||'')})); };
      var assert = function(c,msg){ if(!c) throw new Error(msg||'проверка не прошла'); };
      var eq = function(a,b,msg){ if(a!==b) throw new Error((msg||'eq')+': '+JSON.stringify(a)+' != '+JSON.stringify(b)); };
      var q = function(s){ return document.querySelector(s); };
      var qa = function(s){ return Array.from(document.querySelectorAll(s)); };
      var isoOf = function(d){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
      var rowByTitle = function(t){ return qa('#dayList .task').find(function(r){ return r.querySelector('.title').textContent === t; }); };
      var rowIn = function(sel, t){ return qa(sel + ' .task').find(function(r){ return r.querySelector('.title').textContent === t; }); };
      var later = function(fn, ms){ setTimeout(function(){ try{ fn(); }catch(e){ document.title = 'RESULT:' + encodeURIComponent(JSON.stringify({pass:false, info:String(e && e.message || e)})); } }, ms || 200); };
      ${body}
    }catch(e){
      document.title = 'RESULT:' + encodeURIComponent(JSON.stringify({pass:false, info:String(e && e.message || e)}));
    }
  }, 400);
});
</script>
</body>`;
}

const seed = `q('#menuBtn').click(); q('#seedDemo').click();`;
const tomorrow = `isoOf(new Date(Date.now()+86400000))`;

const tests = [
  {
    name: 'экран дня рендерится',
    js: `
      eq(qa('#dayStrip .d').length, 7, 'в ленте 7 дней');
      eq(qa('#dayList .group-head .name').map(function(n){return n.textContent;}).join(','), 'Работа,Быт,Здоровье,Просрочено', 'группы');
      eq(q('#title').textContent, 'Сегодня', 'заголовок');
      finish('7 дней, 3 группы + просрочено');`
  },
  {
    name: 'демо-данные загружаются',
    js: `
      ${seed}
      eq(qa('#dayList .group').map(function(g){return g.querySelectorAll('.task').length;}).join(','), '4,3,2', 'задачи по трекам');
      eq(qa('#dayList .overdue .task').length, 3, 'просрочено');
      eq(qa('#dayList .task.done').length, 3, 'выполнено');
      finish('4/3/2 + 3 просроченных + 3 выполненных');`
  },
  {
    name: 'добавление задачи через +',
    js: `
      qa('#dayList .group')[0].querySelector('.plus').click();
      assert(!q('#taskSheet').hidden, 'шторка открылась');
      q('#fTitle').value = 'Новая задача';
      q('#saveTask').click();
      var t = qa('#dayList .group')[0].querySelectorAll('.title');
      eq(t.length, 1, 'одна задача в Работе');
      eq(t[0].textContent, 'Новая задача', 'название совпадает');
      finish('задача добавлена в Работу');`
  },
  {
    name: 'отмена новой задачи не создаёт её',
    js: `
      qa('#dayList .group')[1].querySelector('.plus').click();
      q('#fTitle').value = 'Не должна сохраниться';
      q('#cancelTask').click();
      eq(qa('#dayList .group')[1].querySelectorAll('.task').length, 0, 'задача не создана');
      finish('отмена не создаёт пустую задачу');`
  },
  {
    name: 'переключение «выполнено»',
    js: `
      ${seed}
      var first = qa('#dayList .group')[0].querySelector('.task');
      var id = first.dataset.id;
      first.querySelector('[data-act="toggle"]').click();
      var row = q('#dayList .task[data-id="'+id+'"]');
      assert(row.classList.contains('done'), 'задача стала выполненной');
      row.querySelector('[data-act="toggle"]').click();
      row = q('#dayList .task[data-id="'+id+'"]');
      assert(!row.classList.contains('done'), 'задача снова активна');
      finish('чекбокс работает в обе стороны');`
  },
  {
    name: 'просрочено: перенос кнопкой →',
    js: `
      ${seed}
      eq(qa('#dayList .overdue .task').length, 3, 'три просроченных');
      var firstOverdue = q('#dayList .overdue .task');
      var title = firstOverdue.querySelector('.title').textContent;
      firstOverdue.querySelector('[data-jump]').click();
      eq(qa('#dayList .overdue .task').length, 2, 'осталось два');
      var titles = qa('#dayList .group .task .title').map(function(t){return t.textContent;});
      assert(titles.indexOf(title) >= 0, 'задача перенесена на сегодня');
      finish('перенос из просрочки работает');`
  },
  {
    name: 'переход на завтра показывает задачи завтра',
    js: `
      ${seed}
      var tm = ${tomorrow};
      var cell = q('#dayStrip .d[data-day="'+tm+'"]');
      if(!cell){ q('#nextWeek').click(); cell = q('#dayStrip .d[data-day="'+tm+'"]'); }
      assert(cell, 'ячейка завтра найдена');
      cell.click();
      var titles = qa('#dayList .group .task .title').map(function(t){return t.textContent;});
      assert(titles.indexOf('Подготовить план на декабрь') >= 0, 'задача на завтра видна');
      assert(titles.indexOf('Сходить в спортзал') >= 0, 'спортзал виден');
      finish('переход на завтра работает');`
  },
  {
    name: 'повтор: выполнено хранится по датам',
    js: `
      ${seed}
      var r = rowByTitle('Принять витамины');
      assert(r, 'витамины видны сегодня');
      assert(!r.classList.contains('done'), 'сегодня не выполнено');
      r.querySelector('[data-act="toggle"]').click();
      var tm = ${tomorrow};
      var cell = q('#dayStrip .d[data-day="'+tm+'"]');
      if(!cell){ q('#nextWeek').click(); cell = q('#dayStrip .d[data-day="'+tm+'"]'); }
      cell.click();
      var r2 = rowByTitle('Принять витамины');
      assert(r2, 'витамины видны завтра');
      assert(!r2.classList.contains('done'), 'завтра снова не выполнено');
      finish('повтор: выполнено отдельно по датам');`
  },
  {
    name: 'карточка: смена трека и важности',
    js: `
      ${seed}
      var r = rowByTitle('Проверить пул задач');
      r.querySelector('.t').click();
      assert(!q('#taskSheet').hidden, 'карточка открылась');
      qa('#fTrack button[data-t="health"]')[0].click();
      qa('#fImportance button[data-i="urgent"]')[0].click();
      q('#saveTask').click();
      var r2 = rowByTitle('Проверить пул задач');
      assert(r2, 'задача на месте');
      assert(r2.classList.contains('p-urgent'), 'важность = срочно');
      assert(qa('#dayList .group')[2].querySelector('.task[data-id="'+r2.dataset.id+'"]'), 'в группе Здоровье');
      finish('смена трека и важности работает');`
  },
  {
    name: 'отмена откатывает изменения карточки',
    js: `
      ${seed}
      var r = rowByTitle('Купить продукты');
      r.querySelector('.t').click();
      qa('#fTrack button[data-t="work"]')[0].click();
      q('#cancelTask').click();
      var r2 = rowByTitle('Купить продукты');
      assert(r2, 'задача на месте');
      assert(qa('#dayList .group')[1].querySelector('.task[data-id="'+r2.dataset.id+'"]'), 'осталась в Быт');
      finish('отмена откатывает изменения');`
  },
  {
    name: 'пустое название не удаляет задачу',
    js: `
      ${seed}
      var r = rowByTitle('Созвон с подрядчиком');
      r.querySelector('.t').click();
      q('#fTitle').value = '';
      q('#saveTask').click();
      assert(rowByTitle('Созвон с подрядчиком'), 'задача не удалена');
      finish('пустое название не удаляет задачу');`
  },
  {
    name: 'XSS: html в названии выводится как текст',
    js: `
      ${seed}
      var payload = '<img src=x onerror="window.__xss=1">';
      qa('#dayList .group')[0].querySelector('.plus').click();
      q('#fTitle').value = payload;
      q('#saveTask').click();
      assert(!window.__xss, 'скрипт не выполнился');
      assert(rowByTitle(payload), 'заголовок отобразился текстом');
      finish('XSS-защита работает');`
  },
  {
    name: 'повтор без дня получает сегодняшний якорь',
    js: `
      ${seed}
      qa('#dayList .group')[0].querySelector('.plus').click();
      q('#fTitle').value = 'Ежедневная привычка';
      qa('#fRepeat button[data-r="day"]')[0].click();
      q('#fDay').value = '';
      q('#saveTask').click();
      assert(rowByTitle('Ежедневная привычка'), 'повторяющаяся задача видна сегодня');
      finish('повтор без дня получил сегодняшний якорь');`
  },
  {
    name: 'общие: задачи без даты сгруппированы',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="general"]').click();
      eq(qa('#generalList .group-head .name').map(function(n){return n.textContent;}).join(','), 'Работа,Быт,Здоровье', 'три группы');
      assert(rowIn('#generalList', 'Обновить резюме'), 'резюме в Общих');
      assert(rowIn('#generalList', 'Купить витамин D'), 'витамин D в Общих');
      finish('группы и задачи без даты видны');`
  },
  {
    name: 'общие: «→ сегодня» переносит на сегодня',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="general"]').click();
      var t = rowIn('#generalList', 'Разобрать почту');
      t.querySelector('[data-jumpw]').click();
      assert(!rowIn('#generalList', 'Разобрать почту'), 'исчезла из Общих');
      q('#tabs .tab[data-tab="day"]').click();
      assert(rowByTitle('Разобрать почту'), 'появилась на сегодня');
      finish('перенос на сегодня работает');`
  },
  {
    name: 'общие: + создаёт задачу без даты',
    js: `
      q('#tabs .tab[data-tab="general"]').click();
      qa('#generalList .group')[0].querySelector('.plus').click();
      q('#fTitle').value = 'Задача на потом';
      q('#saveTask').click();
      assert(rowIn('#generalList', 'Задача на потом'), 'осталась в Общих');
      q('#tabs .tab[data-tab="day"]').click();
      assert(!rowByTitle('Задача на потом'), 'на сегодня не появилась');
      finish('задача без даты создаётся в Общих');`
  },
  {
    name: 'карточка: чип «В общие» переносит задачу',
    js: `
      ${seed}
      var r = rowByTitle('Проверить пул задач');
      r.querySelector('.t').click();
      qa('#fDayChips .chip[data-d="general"]')[0].click();
      q('#saveTask').click();
      assert(!rowByTitle('Проверить пул задач'), 'исчезла с сегодня');
      q('#tabs .tab[data-tab="general"]').click();
      assert(rowIn('#generalList', 'Проверить пул задач'), 'появилась в Общих');
      finish('чип «В общие» работает');`
  },
  {
    name: 'календарь: сетка, точки и флажок дедлайна',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      assert(q('#monthLabel').textContent.length > 0, 'месяц подписан');
      assert(q('#calGrid .cell.today'), 'ячейка сегодня есть');
      var cell = q('#calGrid .cell.today');
      assert(cell.querySelector('.tdots i.work'), 'синяя точка (работа)');
      assert(cell.querySelector('.tdots i.home'), 'зелёная точка (быт)');
      assert(cell.querySelector('.tdots i.health'), 'бирюзовая точка (здоровье)');
      assert(cell.querySelector('.cflag'), 'флажок дедлайна');
      finish('сетка, точки и флажок дедлайна видны');`
  },
  {
    name: 'календарь: фильтры по трекам',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      q('#calFilters .chip[data-f="work"]').click();
      var cell = q('#calGrid .cell.today');
      assert(cell.querySelector('.tdots i.work'), 'точка работы осталась');
      assert(!cell.querySelector('.tdots i.home'), 'точка быта скрыта');
      assert(!cell.querySelector('.tdots i.health'), 'точка здоровья скрыта');
      q('#calFilters .chip[data-f="health"]').click();
      cell = q('#calGrid .cell.today');
      assert(cell.querySelector('.tdots i.health'), 'точка здоровья видна');
      assert(!cell.querySelector('.tdots i.work'), 'точка работы скрыта');
      finish('фильтры работают');`
  },
  {
    name: 'календарь: событие создаётся и удаляется',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      var before = qa('#calGrid .cev').length;
      q('#addEvent').click();
      assert(!q('#eventSheet').hidden, 'шторка события открылась');
      q('#evTitle').value = 'Стоматолог';
      q('#evTime').value = '12:30';
      qa('#evTrack button[data-t="health"]')[0].click();
      q('#saveEvent').click();
      eq(qa('#calGrid .cev').length, before + 1, 'событие появилось в сетке');
      var cell = q('#calGrid .cell.today');
      var cev = Array.from(cell.querySelectorAll('.cev')).find(function(c){ return c.textContent.indexOf('Стоматолог') >= 0; });
      assert(cev, 'плашка в ячейке сегодня');
      cev.click();
      assert(!q('#eventSheet').hidden, 'карточка события открылась');
      q('#deleteEvent').click();
      eq(qa('#calGrid .cev').length, before, 'событие удалено');
      finish('создание и удаление события работает');`
  },
  {
    name: 'событие: отмена не создаёт его',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      var before = qa('#calGrid .cev').length;
      q('#addEvent').click();
      q('#evTitle').value = 'Не должно создаться';
      q('#cancelEvent').click();
      eq(qa('#calGrid .cev').length, before, 'событие не создано');
      finish('отмена события работает');`
  },
  {
    name: 'календарь: тап по дню открывает события и задачи',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      q('#calGrid .cell.today').click();
      assert(!q('#daySheet').hidden, 'шторка дня открылась');
      assert(q('#dayDetail .dd-sec'), 'раздел «События» есть');
      var titles = qa('#dayDetail .task .title').map(function(t){return t.textContent;});
      assert(titles.indexOf('Сдать отчёт по кварталу') >= 0, 'задачи дня видны');
      q('#closeDay').click();
      assert(q('#daySheet').hidden, 'шторка закрывается');
      finish('тап по дню работает');`
  },
  {
    name: 'событие: редактирование сохраняется',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="calendar"]').click();
      q('#addEvent').click();
      q('#evTitle').value = 'Утренняя пробежка';
      q('#saveEvent').click();
      var cell = q('#calGrid .cell.today');
      var cev = Array.from(cell.querySelectorAll('.cev')).find(function(c){ return c.textContent.indexOf('Утренняя пробежка') >= 0; });
      assert(cev, 'событие создано');
      cev.click();
      q('#evTitle').value = 'Вечерняя пробежка';
      qa('#evTrack button[data-t="health"]')[0].click();
      q('#saveEvent').click();
      var cell2 = q('#calGrid .cell.today');
      var renamed = Array.from(cell2.querySelectorAll('.cev')).find(function(c){ return c.textContent.indexOf('Вечерняя пробежка') >= 0; });
      assert(renamed, 'название изменилось');
      assert(renamed.classList.contains('health'), 'цвет по треку здоровье');
      finish('редактирование события работает');`
  },
  {
    name: 'заметки: создание появляется в списке',
    js: `
      q('#tabs .tab[data-tab="notes"]').click();
      q('#addNote').click();
      q('#noteTitle').value = 'Моя заметка';
      q('#noteText').value = 'Текст заметки';
      q('#saveNote').click();
      var items = qa('#noteList .note-item');
      eq(items.length, 1, 'заметка в списке');
      eq(items[0].querySelector('.nt').textContent, 'Моя заметка', 'заголовок виден');
      finish('заметка создана');`
  },
  {
    name: 'заметки: отмена не создаёт',
    js: `
      q('#tabs .tab[data-tab="notes"]').click();
      q('#addNote').click();
      q('#noteTitle').value = 'Не сохранится';
      q('#cancelNote').click();
      eq(qa('#noteList .note-item').length, 0, 'заметка не создана');
      finish('отмена работает');`
  },
  {
    name: 'заметки: поиск фильтрует',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="notes"]').click();
      eq(qa('#noteList .note-item').length, 2, 'две заметки');
      q('#noteSearch').value = 'выходные';
      q('#noteSearch').dispatchEvent(new Event('input'));
      eq(qa('#noteList .note-item').length, 1, 'найдена одна');
      q('#noteSearch').value = 'zzzz';
      q('#noteSearch').dispatchEvent(new Event('input'));
      eq(qa('#noteList .note-item').length, 0, 'ничего не найдено');
      finish('поиск работает');`
  },
  {
    name: 'заметки: форматирование рендерится',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="notes"]').click();
      q('#addNote').click();
      q('#noteTitle').value = 'Формат';
      q('#noteText').value = '[ ] Купить продукты\\n[x] Позвонить маме\\n- Забронировать\\n**Жирный** текст';
      q('#saveNote').click();
      var item = qa('#noteList .note-item').find(function(i){ return i.querySelector('.nt').textContent === 'Формат'; });
      assert(item, 'заметка «Формат» в списке');
      item.click();
      eq(q('#noteTitle').value, 'Формат', 'открылась нужная заметка');
      var p = q('#notePreview');
      assert(p.querySelector('.nb-line.chk'), 'чекбокс есть');
      assert(p.querySelector('.nb-line.chk.on'), 'выполненный чекбокс есть');
      assert(p.querySelector('.nb-line.bullet'), 'пункт есть');
      assert(p.querySelector('.nb-line b'), 'жирный есть');
      finish('форматирование рендерится');`
  },
  {
    name: 'заметки: чекбокс в предпросмотре переключается',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="notes"]').click();
      q('#addNote').click();
      q('#noteTitle').value = 'Чеклист';
      q('#noteText').value = '[ ] Сделать зарядку';
      q('#saveNote').click();
      var item = qa('#noteList .note-item').find(function(i){ return i.querySelector('.nt').textContent === 'Чеклист'; });
      assert(item, 'заметка «Чеклист» в списке');
      item.click();
      eq(q('#noteText').value, '[ ] Сделать зарядку', 'открылась нужная заметка');
      var chk = q('#notePreview .nb-line.chk');
      assert(chk && !chk.classList.contains('on'), 'сначала не отмечен');
      chk.click();
      var chk2 = q('#notePreview .nb-line.chk');
      assert(chk2.classList.contains('on'), 'стал отмечен');
      eq(q('#noteText').value, '[x] Сделать зарядку', 'текст обновился');
      finish('чекбокс переключается');`
  },
  {
    name: 'заметки: удаление',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="notes"]').click();
      eq(qa('#noteList .note-item').length, 2, 'две заметки');
      q('#noteList .note-item').click();
      q('#deleteNote').click();
      eq(qa('#noteList .note-item').length, 1, 'осталась одна');
      finish('удаление работает');`
  },
  {
    name: 'покупки: список из демо-данных',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="shopping"]').click();
      eq(qa('#shopList .shop-item').length, 5, 'пять товаров');
      eq(qa('#shopList .shop-item.done').length, 2, 'два куплено');
      finish('список загружен');`
  },
  {
    name: 'покупки: быстрое добавление',
    js: `
      q('#tabs .tab[data-tab="shopping"]').click();
      q('#shopName').value = 'Молоко';
      q('#shopForm .compose').click();
      eq(qa('#shopList .shop-item').length, 1, 'товар добавлен');
      eq(qa('#shopList .shop-item .n')[0].textContent, 'Молоко', 'название верное');
      eq(q('#shopName').value, '', 'поле очищено');
      finish('добавление работает');`
  },
  {
    name: 'покупки: чекбокс «куплено»',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="shopping"]').click();
      var eggs = qa('#shopList .shop-item').find(function(r){ return r.querySelector('.n').textContent === 'Яйца'; });
      eggs.querySelector('[data-act="toggle"]').click();
      var eggs2 = qa('#shopList .shop-item').find(function(r){ return r.querySelector('.n').textContent === 'Яйца'; });
      assert(eggs2.classList.contains('done'), 'отмечен купленным');
      assert(!q('#clearBought').hidden, 'кнопка очистки видна');
      eggs2.querySelector('[data-act="toggle"]').click();
      var eggs3 = qa('#shopList .shop-item').find(function(r){ return r.querySelector('.n').textContent === 'Яйца'; });
      assert(!eggs3.classList.contains('done'), 'отметка снята');
      finish('чекбокс работает');`
  },
  {
    name: 'покупки: очистить купленное',
    js: `
      ${seed}
      q('#tabs .tab[data-tab="shopping"]').click();
      q('#clearBought').click();
      eq(qa('#shopList .shop-item').length, 3, 'осталось три товара');
      eq(qa('#shopList .shop-item.done').length, 0, 'купленных нет');
      finish('очистка работает');`
  },
  {
    name: 'покупки: пустое не добавляется',
    js: `
      q('#tabs .tab[data-tab="shopping"]').click();
      q('#shopName').value = '   ';
      q('#shopForm .compose').click();
      eq(qa('#shopList .shop-item').length, 0, 'ничего не добавлено');
      finish('пустое игнорируется');`
  },
  {
    name: 'бэкап: баннер появляется, если копии не было',
    js: `
      ${seed}
      assert(!q('#backupBanner').hidden, 'баннер появился');
      q('#backupBannerClose').click();
      assert(q('#backupBanner').hidden, 'баннер закрывается');
      finish('баннер работает');`
  },
  {
    name: 'бэкап: сохранение гасит баннер надолго',
    steps: [
      `
      ${seed}
      assert(!q('#backupBanner').hidden, 'баннер виден');
      q('#backupBannerSave').click();
      assert(q('#backupBanner').hidden, 'баннер скрылся после сохранения');
      finish('копия сохранена');`,
      `
      assert(q('#backupBanner').hidden, 'после перезагрузки баннер не показывается');
      finish('последняя копия запомнилась');`
    ]
  },
  {
    name: 'бэкап: импорт восстанавливает данные',
    js: `
      ${seed}
      q('#menuBtn').click(); q('#clearAll').click();
      assert(!rowByTitle('Сдать отчёт по кварталу'), 'данные очищены');
      var json = JSON.stringify({tasks:[{id:'b1',title:'Из бэкапа',track:'work',importance:'urgent',day:isoOf(new Date()),time:'',deadline:'',note:'',repeat:'none',inCalendar:false,done:false,order:0}],events:[],notes:[],purchases:[]});
      var dt = new DataTransfer();
      dt.items.add(new File([json], 'backup.json', {type:'application/json'}));
      var input = q('#importFile');
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      later(function(){
        assert(rowByTitle('Из бэкапа'), 'задача из бэкапа появилась');
        finish('импорт работает');
      }, 400);`
  },
  {
    name: 'ics: экспорт содержит события и напоминания',
    js: `
      ${seed}
      URL.createObjectURL = function(blob){ window.__ics = blob; return 'blob:mock'; };
      q('#menuBtn').click();
      q('#toCalendar').click();
      later(function(){
        window.__ics.text().then(function(t){
          assert(t.indexOf('BEGIN:VCALENDAR') === 0, 'VCALENDAR есть');
          assert(t.indexOf('Стоматолог') >= 0, 'событие экспортировано');
          assert(t.indexOf('Критические дни') >= 0, 'критические дни экспортированы');
          assert(t.indexOf('RRULE:FREQ=MONTHLY') >= 0, 'повтор месяца в RRULE');
          assert(t.indexOf('TRIGGER:-PT15M') >= 0, 'напоминание за 15 минут');
          finish('ics корректен');
        }).catch(function(e){ document.title = 'RESULT:' + encodeURIComponent(JSON.stringify({pass:false, info:String(e && e.message || e)})); });
      }, 300);`
  },
  {
    name: 'ics: без данных файл не создаётся',
    js: `
      URL.createObjectURL = function(blob){ window.__ics = blob; return 'blob:mock'; };
      q('#menuBtn').click();
      q('#toCalendar').click();
      assert(!window.__ics, 'файл не создан без данных');
      finish('без данных ничего не скачивается');`
  },
  {
    name: 'бэкап: напоминает, если прошло 4 дня',
    pre: `
      localStorage.setItem('planer.v3', JSON.stringify({tasks:[{id:'t1',title:'Старая задача',track:'work',importance:'normal',day:new Date().toISOString().slice(0,10),time:'',deadline:'',note:'',repeat:'none',inCalendar:false,done:false,order:0}],events:[],notes:[],purchases:[],meta:{lastBackup: Date.now() - 4*86400000}}));
    `,
    js: `
      assert(!q('#backupBanner').hidden, 'баннер появился');
      assert(q('#backupBannerText').textContent.indexOf('4 дн') >= 0, 'текст показывает 4 дня');
      finish('напоминание после 3 дней работает');`
  },
  {
    name: 'бэкап: не напоминает, если прошёл 1 день',
    pre: `
      localStorage.setItem('planer.v3', JSON.stringify({tasks:[{id:'t2',title:'Свежая задача',track:'work',importance:'normal',day:new Date().toISOString().slice(0,10),time:'',deadline:'',note:'',repeat:'none',inCalendar:false,done:false,order:0}],events:[],notes:[],purchases:[],meta:{lastBackup: Date.now() - 1*86400000}}));
    `,
    js: `
      assert(q('#backupBanner').hidden, 'баннер не показывается');
      finish('свежая копия не напоминает');`
  },
  {
    name: 'данные переживают перезагрузку',
    steps: [
      `
      qa('#dayList .group')[0].querySelector('.plus').click();
      q('#fTitle').value = 'Переживёт перезагрузку';
      q('#saveTask').click();
      finish('добавлено');`,
      `
      assert(rowByTitle('Переживёт перезагрузку'), 'задача осталась после перезагрузки');
      finish('данные сохраняются между загрузками');`
    ]
  }
];

function runStep(dir, js, pre) {
  let html = readFileSync(APP, 'utf-8');
  if (pre) html = html.replace('<body>', '<body><script>' + pre + '<\/script>');
  html = html.replace('</body>', wrap(js));
  writeFileSync(path.join(dir, 'index.html'), html);
  const args = [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--user-data-dir=' + path.join(dir, 'profile'),
    '--virtual-time-budget=' + BUDGET,
    '--dump-dom', 'file://' + path.join(dir, 'index.html')
  ];
  let out;
  try {
    out = execFileSync(CHROME, args, { encoding: 'utf-8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return { pass: false, info: 'chrome не запустился: ' + (e.message || e) };
  }
  const m = out.match(/<title>RESULT:(.*?)<\/title>/);
  if (!m) return { pass: false, info: 'страница не вернула результат' };
  try {
    return JSON.parse(decodeURIComponent(m[1]));
  } catch (e) {
    return { pass: false, info: 'не разобрать результат' };
  }
}

let passCount = 0;
for (const test of tests) {
  const dir = mkdtempSync(path.join(tmpdir(), 'planer-t-'));
  const steps = test.steps || [test.js];
  let result = { pass: true, info: '' };
  for (const js of steps) {
    result = runStep(dir, js, test.pre);
    if (!result.pass) break;
  }
  rmSync(dir, { recursive: true, force: true });
  if (result.pass) passCount++;
  console.log((result.pass ? '✅' : '❌') + ' ' + test.name + (result.info ? ' — ' + result.info : ''));
}
console.log('\nИтог: ' + passCount + '/' + tests.length + ' прошло');
process.exit(passCount === tests.length ? 0 : 1);
