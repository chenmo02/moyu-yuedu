const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function load(names, context = {}) {
  const functions = names.map(name => {
    const match = source.match(new RegExp('  function ' + name + '\\([\\s\\S]*?\\n  \\}'));
    assert.ok(match, 'Missing function: ' + name);
    return match[0];
  });
  vm.createContext(context);
  vm.runInContext(functions.join('\n'), context);
  return context;
}

test('empty text and leading whitespace do not create empty chapters', () => {
  const { parseBook } = load(['parseBook'], {
    CH_RE: vm.runInNewContext(source.match(/var CH_RE = ([^\r\n]+);/)[1])
  });
  for (const text of ['', '\n\n', '\uFEFF \r\n\t　']) {
    assert.equal(parseBook(text).length, 0);
  }
  const chapters = parseBook('\n　\n第一章 开始\n正文\n第二章 结束\n结尾');
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].title, '第一章 开始');
  assert.equal(chapters[0].paras[0], '正文');
  assert.equal(parseBook('\n没有章节标题的正文')[0].paras[0], '没有章节标题的正文');
});

test('pruning old chapters preserves the visible paragraph including chapter gaps', () => {
  const chatScroll = { scrollTop: 8500, getBoundingClientRect: () => ({ top: 0 }) };
  const children = Array.from({ length: 12 }, () => ({
    get offsetHeight() { return 1000 + (children.indexOf(this) > 0 ? 1 : 0); },
    getBoundingClientRect() { return { top: 46 + children.indexOf(this) * 1031 - chatScroll.scrollTop }; }
  }));
  const thread = {
    children, get firstChild() { return children[0]; },
    removeChild: node => children.splice(children.indexOf(node), 1)
  };
  const context = load(['refreshOffsets', 'pruneTop'], {
    S: { idx: 8, winStart: 0 }, chatScroll, thread
  });
  const visible = context.thread.children[8];
  const before = visible.getBoundingClientRect().top;
  context.pruneTop();
  assert.equal(context.S.winStart, 3);
  assert.equal(context.thread.children.length, 9);
  assert.equal(visible.getBoundingClientRect().top, before);
  assert.equal(context.S.offsets[5] - context.chatScroll.scrollTop, before);
});

function restorationContext() {
  const timers = [];
  const chapter = { title: '第一章', paras: ['正文'] };
  const context = load(['sortOnlineChapters', 'openBookRecord'], {
    S: { books: [], mode: 'read', chapters: [chapter], winStart: 0, idx: 0, offsets: [46, 2200] },
    CURRENT: null, saveTimer: null, ST_BOOKS: 'books', ST_TEXT: 'texts',
    chatScroll: { scrollTop: 0 }, thread: { children: [{}] },
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    indexOfBook: () => -1, buildSidebar() {}, setMode() {}, saveProgress() {}, updateActive() {}, updateProgress() {},
    openChapter(i) { context.S.idx = context.S.winStart = i; context.thread.children = [{}]; },
    refreshOffsets() {}, renderShelf() {},
    localStorage: { setItem() {} },
    clearTimeout() {}, setTimeout: fn => timers.push(fn)
  });
  const meta = { id: 'book', online: true, idx: 0, scroll: 500, chapterCount: 1 };
  context.openBookRecord(meta, { chapters: [chapter] });
  return { context, timers };
}

test('opening an online book keeps its saved directory and chapter intact by default', () => {
  const chapters = [
    { title: '第3章', url: '/3', paras: ['正文三'] }, { title: '序章', url: '/preface', paras: ['序言'] },
    { title: '第1章', url: '/1', paras: ['正文一'] }, { title: '第2章', url: '/2', paras: ['正文二'] }
  ];
  const writes = [];
  let context;
  context = load(['sortOnlineChapters', 'openBookRecord'], {
    S: { books: [], mode: 'read', chapters: [], winStart: 0, idx: 0, offsets: [46, 2200] },
    CURRENT: null, saveTimer: null, ST_BOOKS: 'books', ST_TEXT: 'texts',
    chatScroll: { scrollTop: 0 }, thread: { children: [{}] },
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    indexOfBook: () => -1, buildSidebar() {}, setMode() {}, saveProgress() {}, updateActive() {}, updateProgress() {},
    openChapter(i) { context.S.idx = context.S.winStart = i; context.thread.children = [{}]; },
    refreshOffsets() {}, renderShelf() {}, metaOf: record => ({ id: record.id, idx: record.idx }),
    dbPut: (store, record) => writes.push({ store, record }),
    localStorage: { setItem() {} }, clearTimeout() {}, setTimeout() {}
  });
  const meta = { id: 'book', name: '小说', online: true, idx: 0, scroll: 20, chapterCount: 4 };
  const text = { chapters };
  context.openBookRecord(meta, text);
  assert.equal(context.S.chapters, chapters);
  assert.equal(context.S.idx, 0);
  assert.deepEqual(writes, []);
});

function directoryContext() {
  const { context } = restorationContext();
  const writes = [], messages = [];
  context.CH_RE = vm.runInNewContext(source.match(/var CH_RE = ([^\r\n]+);/)[1]);
  context.dbPut = (store, record) => { writes.push({ store, record }); return Promise.resolve(record.id); };
  context.toast = message => messages.push(message);
  context.offsetInChapter = () => context.CURRENT.scroll;
  context.tocTimer = null;
  context.tocSearch = { value: '' };
  context.tocList = { scrollTop: 400 };
  context.renderToc = query => { context.lastQuery = query; };
  load(['parseBook', 'metaOf', 'sortCurrentBook'], context);
  return { context, writes, messages };
}

const unorderedText = '书名信息\n第 312 章 婚礼\n正文312\n第1章 穿书\n正文1\n第2章 开始\n正文2';

test('TXT books preserve file order and progress before any manual sorting', () => {
  const { context, writes } = directoryContext();
  const meta = { id: 'local', idx: 1, scroll: 20, chapterCount: 4 };
  context.openBookRecord(meta, unorderedText);
  assert.deepEqual(Array.from(context.S.chapters, chapter => chapter.title), ['正文', '第 312 章 婚礼', '第1章 穿书', '第2章 开始']);
  assert.equal(context.S.idx, 1);
  assert.equal(meta.scroll, 20);
  assert.deepEqual(writes, []);
});

test('legacy auto-sorted TXT progress maps back to file order exactly once', () => {
  const { context, writes } = directoryContext();
  const meta = { id: 'local', idx: 2, scroll: 20, chapterCount: 4, chapterSorted: true };
  context.openBookRecord(meta, unorderedText);
  assert.equal(context.S.idx, 1);
  assert.equal(context.S.chapters[0].title, '正文');
  context.openBookRecord(writes.at(-1).record, unorderedText);
  assert.equal(context.S.idx, 1);
  assert.equal(context.CURRENT.scroll, 20);
  assert.equal(context.S.chapters[context.S.idx].title, '第 312 章 婚礼');
  assert.equal(writes.filter(write => write.store === 'texts').length, 0, 'original TXT content remains intact');
});

test('new TXT imports open at the first entry in the file', async () => {
  const { context, writes } = directoryContext();
  context.FileReader = class {
    readAsArrayBuffer() { this.onload(); }
  };
  context.decodeBuffer = () => unorderedText;
  context.newId = () => 'imported';
  context.closeShelf = () => {};
  load(['importBook'], context);
  context.importBook({ name: '下载的小说.txt' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.S.idx, 0);
  assert.equal(context.S.chapters[0].title, '正文');
  assert.equal(context.S.chapters[1].title, '第 312 章 婚礼');
  assert.equal(writes.find(write => write.store === 'texts').record.text, unorderedText);
});

test('directory sort button sorts the entire TXT book, preserves progress and can be clicked twice', () => {
  const { context, messages } = directoryContext();
  let click;
  context.$ = () => ({ addEventListener: (name, handler) => { click = handler; } });
  vm.runInContext(source.match(/  \$\('#tocSort'\)\.addEventListener\('click', .+/)[0], context);
  context.CURRENT = { id: 'local', text: unorderedText, idx: 3, scroll: 75, chapterCount: 4 };
  Object.assign(context.S, { chapters: context.parseBook(unorderedText), idx: 3, total: 4 });
  context.saveProgress = () => { context.CURRENT.idx = context.S.idx; context.CURRENT.scroll = 75; };
  context.tocSearch.value = '第2章';
  click();
  assert.equal(context.S.chapters[0].title, '第1章 穿书');
  assert.equal(context.S.chapters[context.S.idx].title, '第2章 开始');
  assert.equal(context.CURRENT.scroll, 75);
  assert.equal(context.lastQuery, '第2章');
  assert.equal(context.tocList.scrollTop, 0);
  const chapters = context.S.chapters;
  click();
  assert.equal(context.S.chapters, chapters);
  assert.equal(messages.length, 2);
  context.openBookRecord(context.metaOf(context.CURRENT), unorderedText);
  assert.equal(context.S.chapters[0].title, '第1章 穿书');
  assert.equal(context.S.chapters[context.S.idx].title, '第2章 开始');
});

test('original order button restores the same duplicate TXT chapter and persists the choice', () => {
  const { context } = directoryContext();
  const text = '第2章 同名\n甲\n第1章\n乙\n第2章 同名\n丙\n序章\n丁';
  const meta = { id: 'local', idx: 2, scroll: 75, chapterCount: 4, chapterOrder: 'number' };
  context.openBookRecord(meta, text);
  const current = context.S.chapters[2];
  assert.equal(current.paras[0], '丙');
  context.tocSearch.value = '同名';
  context.sortCurrentBook('original');
  assert.equal(context.S.chapters[0].paras[0], '甲');
  assert.equal(context.S.chapters[context.S.idx], current);
  assert.equal(context.lastQuery, '同名');
  assert.equal(context.CURRENT.scroll, 75);
  context.sortCurrentBook('original');
  const saved = context.metaOf(context.CURRENT);
  assert.equal(saved.chapterOrder, 'original');
  context.openBookRecord(saved, text);
  assert.equal(context.S.chapters[0].paras[0], '甲');
  assert.equal(context.S.chapters[context.S.idx].paras[0], '丙');
});

test('directory sort button preserves online chapter URLs and cached content', () => {
  const { context, writes } = directoryContext();
  const chapters = [{ title: '第2章', url: '/2', paras: ['缓存正文'] }, { title: '第1章', url: '/1', paras: null }];
  context.CURRENT = { id: 'online', online: true, text: { chapters }, idx: 0, scroll: 30, chapterCount: 2 };
  Object.assign(context.S, { chapters, idx: 0, total: 2 });
  context.sortCurrentBook('number');
  assert.equal(context.S.idx, 1);
  assert.equal(context.S.chapters[1], chapters[0]);
  assert.deepEqual(context.S.chapters[1].paras, ['缓存正文']);
  assert.equal(context.CURRENT.text.chapters[0].url, '/2');
  assert.equal(writes.some(write => write.store === 'texts'), false);
  context.openBookRecord(context.metaOf(context.CURRENT), { chapters });
  assert.equal(context.S.chapters[0].url, '/1');
  assert.equal(context.S.chapters[context.S.idx].url, '/2');
  context.sortCurrentBook('original');
  assert.equal(context.S.chapters, chapters);
  assert.equal(context.S.idx, 0);
  assert.equal(context.CURRENT.scroll, 30);
  assert.deepEqual(context.S.chapters[0].paras, ['缓存正文']);
  assert.equal(writes.some(write => write.store === 'texts'), false);
});

test('delayed book restoration cannot undo scrolling after opening the book', () => {
  const { context, timers } = restorationContext();
  assert.equal(context.chatScroll.scrollTop, 546);
  context.chatScroll.scrollTop += 700;
  for (const timer of timers) timer();
  assert.equal(context.chatScroll.scrollTop, 1246);
});

test('delayed restoration cannot move a newly opened chapter in the same book', () => {
  const { context, timers } = restorationContext();
  context.openChapter(0);
  context.S.offsets = [90, 2300];
  for (const timer of timers) timer();
  assert.equal(context.chatScroll.scrollTop, 546);
});

test('delayed restoration still corrects layout shifts before the reader scrolls', () => {
  const { context, timers } = restorationContext();
  context.S.offsets = [50, 2204];
  timers[0]();
  assert.equal(context.chatScroll.scrollTop, 550);
  context.S.offsets = [55, 2209];
  timers[1]();
  assert.equal(context.chatScroll.scrollTop, 555);
});

test('progress uses the actual chapter label when a preface shifts its directory index', () => {
  const progress = { textContent: '' };
  const context = load(['updateProgress'], {
    S: { total: 3, idx: 1, chapters: [{ title: '正文' }, { title: '第76章 我不出钱' }, { title: '第77章 下一章' }] },
    $: () => progress,
    percentOf: () => 0.047
  });
  context.updateProgress();
  assert.match(progress.textContent, /^第76章/);
  assert.ok(progress.textContent.includes('共3章'));
  assert.ok(progress.textContent.endsWith('4.7%'));
  context.S.chapters[1].title = '序章';
  context.updateProgress();
  assert.match(progress.textContent, /^序章/);
});

function readingContext() {
  const pending = new Map();
  const writes = [];
  let timerId = 0;
  const node = { textContent: '', classList: { remove() {}, toggle() {} } };
  const context = load(['percentOf', 'offsetInChapter', 'saveProgress', 'setMode'], {
    DEFAULT_TITLE: source.match(/<title>([^<]+)<\/title>/)[1],
    S: {
      total: 3, idx: 0, winStart: 0, winEnd: 1, offsets: [46, 2200],
      mode: 'read', canned: false, savedScroll: 0
    },
    CURRENT: { id: 'current', scroll: 0 },
    chatScroll: { scrollTop: 1046, clientHeight: 574, scrollHeight: 4400 },
    saveTimer: null,
    document: { body: { dataset: {} } },
    $: () => node,
    syncComposer() {}, renderFakeGroups() {}, refreshOffsets() {},
    updateActive() {}, updateProgress() {},
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    metaOf: record => ({ ...record }),
    dbPut: (store, record) => writes.push({ ...record }),
    ST_BOOKS: 'books',
    setTimeout: fn => { pending.set(++timerId, fn); return timerId; },
    clearTimeout: id => pending.delete(id)
  });
  return { context, writes, pending };
}

test('home and reading restore the default tab title', () => {
  const { context } = readingContext();
  for (const mode of ['home', 'read']) {
    context.document.title = '会话 - DeepSeek';
    context.setMode(mode);
    assert.equal(context.document.title, 'DeepSeek - 探索未至之境');
  }
});

test('switching to home preserves progress and cancels a pending save', () => {
  const { context, writes, pending } = readingContext();
  context.saveProgress();
  context.setMode('home');
  assert.equal(context.S.savedScroll, 1046);
  assert.equal(context.chatScroll.scrollTop, 0);
  context.saveProgress(true);
  for (const callback of pending.values()) callback();
  assert.equal(context.CURRENT.scroll, 1000);
  assert.equal(writes.at(-1).scroll, 1000);
});

test('canned conversations cannot overwrite book progress', () => {
  const { context, writes } = readingContext();
  context.CURRENT.scroll = 1000;
  context.S.canned = true;
  context.chatScroll.scrollTop = 0;
  context.saveProgress(true);
  assert.equal(writes.length, 0);
  assert.equal(context.CURRENT.scroll, 1000);
});

test('the last chapter advances and reaches 100% at the bottom', () => {
  const { context } = readingContext();
  Object.assign(context.S, { idx: 2, winStart: 1, winEnd: 2 });
  context.chatScroll.scrollTop = 2800;
  const middle = context.percentOf();
  assert.ok(middle > 2 / 3 && middle < 1);
  context.chatScroll.scrollTop = 3826;
  assert.equal(context.percentOf(), 1);
  context.S.idx = 1;
  assert.equal(context.percentOf(), 1, 'a short final chapter can be fully visible');
  context.S.winEnd = 1;
  assert.ok(context.percentOf() < 1, 'the end of a loaded window is not the end of the book');
});

test('deleting the current book cancels pending saves before opening a replacement', () => {
  const { context, writes, pending } = readingContext();
  const remaining = { id: 'remaining' };
  context.S.books = [context.CURRENT, remaining];
  context.S.bookId = 'current';
  const deleted = [];
  let onClick;
  context.shelfList = { addEventListener: (name, fn) => { onClick = fn; } };
  context.BOOK_DOWNLOAD = null;
  context.ST_TEXT = 'texts';
  context.dbDel = (store, id) => deleted.push([store, id]);
  context.toast = context.renderShelf = () => {};
  context.openBook = id => {
    assert.equal(id, 'remaining');
    assert.equal(context.CURRENT, null);
    assert.equal(pending.size, 0);
  };
  context.saveProgress();
  vm.runInContext(source.match(/  shelfList.addEventListener\('click', function\(e\)\{[\s\S]*?\n  \}\);/)[0], context);
  const button = { dataset: { del: 'current' }, classList: { contains: () => true } };
  onClick({ target: { closest: selector => selector === '[data-del]' ? button : null }, stopPropagation() {} });
  assert.deepEqual(deleted, [['books', 'current'], ['texts', 'current']]);
  assert.equal(context.S.books.length, 1);
  assert.equal(writes.length, 0);
});
