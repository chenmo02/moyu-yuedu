const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function load(names, context) {
  vm.createContext(context);
  vm.runInContext(names.map(name => {
    const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}'));
    assert.ok(match, name);
    return match[0];
  }).join('\n'), context);
  return context;
}

function searchContext(count, request) {
  const nodes = {
    sourceKeyword: { value: '夜车' }, sourceSelect: { value: '' },
    sourceSearchButton: { disabled: false, textContent: '搜索小说' },
    sourceMore: { hidden: true }, sourceResults: { innerHTML: '' }
  };
  const statuses = [];
  const context = load(['sourceRequest', 'searchSources', 'stopSourceSearch', 'clearSourceSearch'], {
    SOURCES: Array.from({ length: count }, (_, i) => ({ id: String(i), bookSourceName: '书源' + i, enabled: true })),
    SOURCE_RUN: null, SOURCE_QUERY: null, SOURCE_RESULTS: [],
    $: selector => nodes[selector.slice(1)],
    sourceStatus: (...args) => statuses.push(args),
    renderSourceResults: () => { nodes.sourceResults.innerHTML = context.SOURCE_RESULTS.map(book => book.name).join(','); },
    AbortController, setTimeout, clearTimeout
  });
  if (request) context.sourceRequest = request;
  context.prepareOnlineBook = async book => ({ source: book.source, chapters: [{ title: '第一章', url: '/1', paras: ['正文'] }] });
  return { context, nodes, statuses };
}

const nextTurn = () => new Promise(done => setImmediate(done));
const searchResult = name => ({ books: [{ name, bookUrl: 'https://novels.example/' + name }] });

test('chapter titles sort by numeric order with unnumbered titles at the end', () => {
  const context = load(['sortOnlineChapters'], {});
  const chapters = [
    { title: '第10章', url: '/10' }, { title: '序章', url: '/preface' },
    { title: '第2章', url: '/2' }, { title: '第1章', url: '/1' }
  ];
  assert.deepEqual(context.sortOnlineChapters(chapters).map(chapter => chapter.url), ['/1', '/2', '/10', '/preface']);
  assert.deepEqual(context.sortOnlineChapters([
    { title: '正文' }, { title: '第 312 章 婚礼' }, { title: '第 311 章 日常' }, { title: '第1章 穿书' }, { title: '后记' }
  ]).map(chapter => chapter.title), ['第1章 穿书', '第 311 章 日常', '第 312 章 婚礼', '正文', '后记']);
  assert.deepEqual(context.sortOnlineChapters([
    { title: '第两千零一章' }, { title: '第九十九章' }, { title: '第100章' }
  ]).map(chapter => chapter.title), ['第九十九章', '第100章', '第两千零一章']);
  assert.deepEqual(context.sortOnlineChapters([
    { title: '第〇〇三章' }, { title: '第〇〇一章' }, { title: '第〇〇二章' }
  ]).map(chapter => chapter.title), ['第〇〇一章', '第〇〇二章', '第〇〇三章']);
  assert.deepEqual(context.sortOnlineChapters([
    { title: '第3卷第2章' }, { title: '第3卷第1章' }
  ]).map(chapter => chapter.title), ['第3卷第1章', '第3卷第2章']);
});

test('online book validation fetches the first entry in source order', async () => {
  const calls = [];
  const context = load(['sortOnlineChapters', 'prepareOnlineBook'], {
    sourceRequest: async (action, body) => {
      calls.push({ action, url: body.url });
      return action === 'toc'
        ? { chapters: [{ title: '正文', url: '/intro' }, { title: '第3章', url: '/3' }, { title: '第1章', url: '/1' }, { title: '第2章', url: '/2' }] }
        : { paras: ['第一章正文'] };
    }
  });
  const result = await context.prepareOnlineBook({ source: {}, bookUrl: '/book' });
  assert.deepEqual(calls, [{ action: 'toc', url: undefined }, { action: 'chapter', url: '/intro' }]);
  assert.deepEqual(result.chapters.map(chapter => chapter.title), ['正文', '第3章', '第1章', '第2章']);
  assert.deepEqual(result.chapters[0].paras, ['第一章正文']);
});

test('search only displays results after directory and first chapter checks succeed', async () => {
  const { context, statuses } = searchContext(1, async () => ({ books: [
    { name: '可阅读', bookUrl: '/good' }, { name: '目录失效', bookUrl: '/bad-toc' }, { name: '正文失效', bookUrl: '/bad-content' }
  ] }));
  const prepared = { source: {}, chapters: [{ title: '第一章', url: '/chapter', paras: ['正文'] }] };
  context.prepareOnlineBook = async book => {
    if (book.bookUrl !== '/good') throw new Error('无法解析目录或正文');
    return prepared;
  };
  await context.searchSources(false);
  assert.equal(context.SOURCE_RESULTS.length, 1);
  assert.equal(context.SOURCE_RESULTS[0].name, '可阅读');
  assert.equal(context.SOURCE_RESULTS[0].preview, prepared);
  assert.ok(statuses.some(status => /已过滤 2/.test(status[1])));
});

test('unverified results stay hidden and stopping validation cannot append a late result', async () => {
  const { context, nodes, statuses } = searchContext(1, async () => searchResult('候选小说'));
  let resolve, signal;
  context.prepareOnlineBook = (book, cancelSignal) => { signal = cancelSignal; return new Promise(done => { resolve = done; }); };
  const search = context.searchSources(false);
  await nextTurn();
  assert.equal(context.SOURCE_RESULTS.length, 0);
  assert.equal(nodes.sourceResults.innerHTML, '');
  context.stopSourceSearch();
  assert.equal(signal.aborted, true);
  const stopped = statuses.at(-1);
  resolve({ source: {}, chapters: [{ paras: ['迟到的正文'] }] });
  await search;
  assert.equal(context.SOURCE_RESULTS.length, 0);
  assert.equal(statuses.at(-1), stopped);
});

test('adding a verified search result reuses its directory and first chapter without remote requests', async () => {
  let opened;
  const online = { source: { id: 'source' }, chapters: [{ title: '第一章', url: '/1', paras: ['已验证正文'] }] };
  const context = load(['sortOnlineChapters', 'addOnlineBook', 'prepareOnlineBook', 'metaOf'], {
    DB: {}, S: { books: [] }, ST_TEXT: 'texts', ST_BOOKS: 'books', newId: () => 'book',
    sourceRequest: () => { throw new Error('Verified content must not be fetched again'); },
    dbPut: async () => true,
    openBookRecord: (meta, value) => { opened = value; return true; }
  });
  assert.equal(await context.addOnlineBook({ name: '小说', bookUrl: '/book', source: online.source, preview: online }), true);
  assert.equal(opened, online);
});

test('a page containing only unreadable books can continue to the next page', async () => {
  const { context, nodes, statuses } = searchContext(1, async (action, body) => searchResult('第' + body.page + '页小说'));
  context.prepareOnlineBook = async book => {
    if (book.name === '第1页小说') throw new Error('正文失效');
    return { source: book.source, chapters: [{ paras: ['正文'] }] };
  };
  await context.searchSources(false);
  assert.equal(context.SOURCE_RESULTS.length, 0);
  assert.equal(nodes.sourceMore.hidden, false);
  assert.match(statuses.at(-1)[1], /均未通过目录或首章检查/);
  await context.searchSources(true);
  assert.equal(context.SOURCE_RESULTS[0].name, '第2页小说');
});

test('stopping after directory validation never starts a first-chapter request', async () => {
  const controller = new AbortController(), actions = [];
  const context = load(['prepareOnlineBook'], {
    sourceRequest: async (action, body, signal) => {
      assert.equal(signal, controller.signal);
      actions.push(action);
      controller.abort();
      return { chapters: [{ url: '/chapter' }] };
    }
  });
  await assert.rejects(context.prepareOnlineBook({ source: {}, bookUrl: '/book' }, controller.signal), /已停止搜索/);
  assert.deepEqual(actions, ['toc']);
});

test('the search result download button invokes a download without adding the book', async () => {
  const book = { name: '搜索结果', preview: { chapters: [] } };
  let click, downloaded;
  const context = vm.createContext({
    SOURCE_RESULTS: [book],
    $: () => ({ addEventListener: (event, handler) => { click = handler; } }),
    downloadOnlineBook: (id, candidate) => { downloaded = { id, candidate }; },
    addOnlineBook: () => { throw new Error('Direct downloads must not add the book'); }
  });
  vm.runInContext(source.match(/  \$\('#sourceResults'\)\.addEventListener\('click', async function\(e\)\{[\s\S]*?\n  \}\);/)[0], context);
  await click({ target: { closest: selector => selector === '[data-online-download]' ? { dataset: { onlineDownload: '0' } } : null } });
  assert.equal(downloaded.id, null);
  assert.equal(downloaded.candidate, book);
});

function cleanupContext(options = {}) {
  const entries = [
    { id: 'usable', enabled: true },
    { id: 'disabled', enabled: false },
    { id: 'incompatible', enabled: false, unsupportedReason: '核心规则依赖脚本' },
    { id: 'inconsistent', enabled: true, unsupportedReason: '缺少规则' }
  ];
  const manager = { disabled: false }, confirmations = [], statuses = [], transactions = [];
  const persisted = new Map(entries.map(item => [item.id, item]));
  let stops = 0, clears = 0, renders = 0;
  const context = load(['removeSourceBatch'], {
    SOURCES: entries, ST_SOURCES: 'sources', $: () => manager,
    confirm: message => { confirmations.push(message); return options.confirm !== false; },
    sourceStatus: (...args) => statuses.push(args),
    stopSourceSearch: () => stops++, clearSourceSearch: () => clears++, renderSources: () => renders++,
    dbTx: async (store, mode, update) => {
      const removed = [];
      update({ delete: id => removed.push(id) });
      transactions.push({ store, mode, removed });
      if (options.failure) return null;
      removed.forEach(id => persisted.delete(id));
      return true;
    }
  });
  return { context, manager, confirmations, statuses, transactions, persisted,
    changes: () => ({ stops, clears, renders }) };
}

test('cleanup deletes disabled or incompatible sources together while retaining usable sources', async () => {
  const ui = cleanupContext();
  await ui.context.removeSourceBatch(false);
  assert.equal(ui.confirmations.length, 1);
  assert.match(ui.confirmations[0], /3 个/);
  assert.match(ui.confirmations[0], /已停用或规则不兼容/);
  assert.deepEqual(ui.transactions, [{ store: 'sources', mode: 'readwrite', removed: ['disabled', 'incompatible', 'inconsistent'] }]);
  assert.deepEqual(Array.from(ui.context.SOURCES, item => item.id), ['usable']);
  assert.deepEqual([...ui.persisted.keys()], ['usable']);
  assert.deepEqual(ui.changes(), { stops: 1, clears: 1, renders: 1 });
  assert.match(ui.statuses.at(-1)[1], /已清理 3 个/);
  assert.equal(ui.manager.disabled, false);
});

test('clear all removes every source without touching book or chapter stores', async () => {
  const ui = cleanupContext();
  await ui.context.removeSourceBatch(true);
  assert.match(ui.confirmations[0], /全部 4 个/);
  assert.match(ui.confirmations[0], /书架中的小说和阅读进度会保留/);
  assert.equal(ui.context.SOURCES.length, 0);
  assert.equal(ui.persisted.size, 0);
  assert.equal(ui.transactions.length, 1);
  assert.equal(ui.transactions[0].store, 'sources');
  assert.equal(ui.transactions[0].removed.length, 4);
});

test('cancelling batch cleanup leaves sources and the active search unchanged', async () => {
  const ui = cleanupContext({ confirm: false });
  await ui.context.removeSourceBatch(true);
  assert.equal(ui.transactions.length, 0);
  assert.equal(ui.context.SOURCES.length, 4);
  assert.deepEqual(ui.changes(), { stops: 0, clears: 0, renders: 0 });
});

test('failed batch transaction keeps the source list and permits retry', async () => {
  const ui = cleanupContext({ failure: true });
  await ui.context.removeSourceBatch(false);
  assert.equal(ui.context.SOURCES.length, 4);
  assert.equal(ui.persisted.size, 4);
  assert.equal(ui.manager.disabled, false);
  assert.equal(ui.statuses.at(-1)[2], true);
  assert.match(ui.statuses.at(-1)[1], /失败/);
  assert.equal(ui.changes().renders, 0);
});

test('cleanup skips empty candidates and cannot run during another source change', async () => {
  const ui = cleanupContext();
  ui.context.SOURCES = [{ id: 'usable', enabled: true }];
  await ui.context.removeSourceBatch(false);
  assert.equal(ui.confirmations.length, 0);
  assert.equal(ui.transactions.length, 0);
  assert.match(ui.statuses.at(-1)[1], /没有需要清理/);
  ui.manager.disabled = true;
  await ui.context.removeSourceBatch(true);
  assert.equal(ui.confirmations.length, 0);
  assert.equal(ui.transactions.length, 0);
});

test('stopping search aborts active requests, keeps results, and stops queued sources', async () => {
  const { context, nodes, statuses } = searchContext(8);
  const requests = [];
  let aborted = 0;
  context.fetch = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      aborted++;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    }, { once: true });
    requests.push({ signal: options.signal, resolve: name => resolve({
      ok: true, headers: { get: () => 'application/json' }, json: async () => searchResult(name)
    }) });
  });
  const search = context.searchSources(false);
  assert.equal(requests.length, 4);
  assert.equal(nodes.sourceSearchButton.textContent, '停止搜索');
  assert.equal(nodes.sourceSearchButton.disabled, false);
  requests[0].resolve('已找到');
  await nextTurn();
  assert.equal(requests.length, 5);
  assert.equal(context.SOURCE_RESULTS.length, 1);
  context.stopSourceSearch();
  const stoppedStatus = statuses.at(-1);
  await search;
  assert.equal(aborted, 4);
  assert.ok(requests.slice(1).every(request => request.signal.aborted));
  assert.equal(requests.length, 5, 'remaining sources must never start');
  assert.equal(context.SOURCE_RUN, null);
  assert.equal(context.SOURCE_RESULTS[0].name, '已找到');
  assert.equal(nodes.sourceResults.innerHTML, '已找到');
  assert.match(stoppedStatus[1], /已停止搜索，保留 1 条结果/);
  assert.equal(statuses.at(-1), stoppedStatus);
  assert.equal(nodes.sourceSearchButton.textContent, '搜索小说');
  assert.equal(nodes.sourceMore.hidden, true);
});

test('a stopped search cannot overwrite a restarted search with late successes or failures', async () => {
  const requests = [];
  const { context, nodes, statuses } = searchContext(2, () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const oldSearch = context.searchSources(false);
  context.stopSourceSearch();
  nodes.sourceKeyword.value = '远山';
  const newSearch = context.searchSources(false);
  const newRun = context.SOURCE_RUN, newStatus = statuses.at(-1);
  requests[0].resolve(searchResult('旧结果'));
  requests[1].reject(new Error('旧错误'));
  await oldSearch;
  assert.equal(context.SOURCE_RUN, newRun);
  assert.equal(context.SOURCE_RESULTS.length, 0);
  assert.equal(statuses.at(-1), newStatus);
  assert.equal(nodes.sourceSearchButton.textContent, '停止搜索');
  requests[2].resolve(searchResult('远山'));
  requests[3].resolve({ books: [] });
  await newSearch;
  assert.equal(context.SOURCE_RUN, null);
  assert.equal(context.SOURCE_RESULTS.length, 1);
  assert.equal(context.SOURCE_RESULTS[0].name, '远山');
  assert.equal(nodes.sourceSearchButton.textContent, '搜索小说');
  assert.equal(nodes.sourceMore.hidden, false);
});

test('clicking stop bypasses form validation even when the keyword has been cleared', () => {
  let click, prevented = false, stopped = false;
  const context = vm.createContext({
    SOURCE_RUN: {}, $: () => ({ addEventListener: (event, handler) => { click = handler; } }),
    stopSourceSearch: () => { stopped = true; }
  });
  const handler = source.match(/  \$\('#sourceSearchButton'\)\.addEventListener\('click',[^\n]+/);
  assert.ok(handler);
  vm.runInContext(handler[0], context);
  click({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
});

test('reading progress retains the online book identity and source', () => {
  const { metaOf } = load(['metaOf'], {});
  const record = { id: 'book', name: '夜车', online: true, sourceId: 'https://source.example', sourceName: '测试书源', bookUrl: 'https://source.example/book', idx: 4, scroll: 120 };
  const saved = metaOf(record);
  for (const key of Object.keys(record)) assert.equal(saved[key], record[key]);
  assert.equal(metaOf({ id: 'txt', name: 'TXT' }).online, false);
});

test('online import saves directory and first chapter before opening the reader', async () => {
  const writes = [];
  const requests = [];
  const book = { name: '夜车', bookUrl: 'https://source.example/book', source: { id: 'source', bookSourceName: '测试书源' } };
  const context = load(['sortOnlineChapters', 'addOnlineBook', 'prepareOnlineBook', 'metaOf'], {
    DB: {}, S: { books: [] }, ST_TEXT: 'texts', ST_BOOKS: 'books',
    newId: () => 'new-book',
    sourceRequest: async (action, body) => {
      requests.push(action);
      return action === 'toc' ? { chapters: [{ title: '第一章', url: 'https://source.example/1', paras: null }] } : { paras: ['正文'] };
    },
    dbPut: async (store, record) => { writes.push([store, record]); return record.id; },
    openBookRecord: (record, online) => {
      assert.equal(writes.length, 2);
      assert.equal(record.online, true);
      assert.equal(online.chapters[0].paras[0], '正文');
      return true;
    }
  });
  assert.equal(await context.addOnlineBook(book), true);
  assert.deepEqual(requests, ['toc', 'chapter']);
  assert.deepEqual(writes.map(write => write[0]), ['texts', 'books']);
  context.S.books.push(writes[1][1]);
  context.openBook = id => { assert.equal(id, 'new-book'); return true; };
  assert.equal(await context.addOnlineBook(book), true);
  assert.equal(writes.length, 2, 'opening an existing result cannot duplicate a book');
});

test('failed first chapter never creates an empty shelf entry', async () => {
  let writes = 0;
  const context = load(['sortOnlineChapters', 'addOnlineBook', 'prepareOnlineBook'], {
    DB: {}, S: { books: [] },
    sourceRequest: async action => {
      if (action === 'toc') return { chapters: [{ url: 'https://source.example/1' }] };
      throw new Error('正文失效');
    },
    dbPut: () => writes++
  });
  await assert.rejects(context.addOnlineBook({ source: { id: 'source' } }), /正文失效/);
  assert.equal(writes, 0);
});

function addResultContext(addOnlineBook) {
  const alerts = [], statuses = [];
  const button = { dataset: { onlineBook: '0' }, disabled: false, textContent: '加入书架并阅读' };
  let click, renders = 0, closes = 0;
  const context = vm.createContext({
    SOURCE_RESULTS: [{ name: '庆余年', source: { bookSourceName: '笔趣阁biqige' } }],
    $: () => ({
      addEventListener: (event, handler) => { click = handler; },
      querySelectorAll: () => [button]
    }),
    addOnlineBook,
    sourceStatus: (...args) => statuses.push(args),
    alert: message => alerts.push(message),
    renderSourceResults: () => { renders++; button.disabled = false; },
    closeSourceDialog: () => closes++, closeShelf() {}, toast() {}
  });
  const handler = source.match(/  \$\('#sourceResults'\)\.addEventListener\('click', async function\(e\)\{[\s\S]*?\n  \}\);/);
  assert.ok(handler);
  vm.runInContext(handler[0], context);
  return { alerts, statuses, button, click: () => click({ target: { closest: selector => selector === '[data-online-book]' ? button : null } }), renders: () => renders, closes: () => closes };
}

test('failed add opens an error popup with the book, source, and original error', async () => {
  const error = '无法解析此书源规则，请换用 CSS、XPath 或 JSON 规则的书源';
  const ui = addResultContext(async () => { throw new Error(error); });
  await ui.click();
  assert.equal(ui.alerts.length, 1);
  assert.ok(ui.alerts[0].includes('庆余年'));
  assert.ok(ui.alerts[0].includes('笔趣阁biqige'));
  assert.ok(ui.alerts[0].includes(error));
  assert.equal(ui.statuses.at(-1)[2], true);
  assert.equal(ui.renders(), 1);
  assert.equal(ui.button.disabled, false);
  assert.equal(ui.closes(), 0);
});

test('an existing book that cannot open also reports failure in a popup', async () => {
  const ui = addResultContext(async () => false);
  await ui.click();
  assert.equal(ui.alerts.length, 1);
  assert.match(ui.alerts[0], /打开书籍失败/);
  assert.equal(ui.button.disabled, false);
  assert.equal(ui.closes(), 0);
});

test('successful add opens the book without an error popup', async () => {
  const ui = addResultContext(async () => true);
  await ui.click();
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.closes(), 1);
  assert.equal(ui.renders(), 1);
});

test('reopening an online book uses cached content and preserves chapter progress', async () => {
  const meta = { id: 'book', online: true, idx: 1, scroll: 230 };
  const online = { source: { id: 'source' }, chapters: [{ paras: null }, { paras: ['已缓存正文'] }] };
  const context = load(['openBook'], {
    ST_BOOKS: 'books', ST_TEXT: 'texts',
    dbGet: async store => store === 'books' ? meta : { online },
    clamp: (n, min, max) => Math.max(min, Math.min(max, n)),
    sourceRequest: () => { throw new Error('cached book must work offline'); },
    openBookRecord: (record, body) => {
      assert.equal(record.idx, 1);
      assert.equal(record.scroll, 230);
      assert.equal(body, online);
      return true;
    }
  });
  assert.equal(await context.openBook('book'), true);
});

test('reopening a manually sorted online book loads the saved chapter in reading order', async () => {
  const meta = { id: 'book', online: true, idx: 1, chapterOrder: 'number' };
  const online = { source: {}, chapters: [{ title: '第2章', url: '/2' }, { title: '第1章', url: '/1' }] };
  const context = load(['openBook', 'sortOnlineChapters'], {
    ST_BOOKS: 'books', ST_TEXT: 'texts',
    dbGet: async store => store === 'books' ? meta : { online },
    clamp: value => value,
    sourceRequest: async (action, body) => {
      assert.equal(body.url, '/2');
      return { paras: ['缓存正文'] };
    },
    cacheOnlineChapter: async () => true,
    openBookRecord: (record, body, chapters) => {
      assert.equal(body.chapters[0].url, '/2');
      assert.equal(chapters[record.idx].paras[0], '缓存正文');
      return true;
    }
  });
  assert.equal(await context.openBook('book'), true);
});

test('pending online chapter blocks unbounded loading while TXT navigation is unchanged', () => {
  let rendered = 0;
  const context = load(['appendNext'], {
    CURRENT: { online: true }, S: { total: 3, winStart: 0, winEnd: 0, chapters: [{ paras: null }, { paras: null }, { paras: null }] },
    thread: { appendChild() { rendered++; } }, chapterEl: () => ({}), refreshOffsets() {}
  });
  assert.equal(context.appendNext(), false);
  context.S.chapters[0].paras = ['已加载'];
  assert.equal(context.appendNext(), true);
  assert.equal(context.appendNext(), false);
  context.CURRENT.online = false;
  assert.equal(context.appendNext(), true);
  assert.equal(rendered, 2);
});

test('opening an uncached chapter merges its cache without overwriting other downloads', async () => {
  const meta = { id: 'book', online: true, idx: 0 };
  const online = { source: {}, chapters: [{ url: '/1', paras: null }] };
  let merged = false;
  const context = load(['openBook'], {
    ST_BOOKS: 'books', ST_TEXT: 'texts',
    dbGet: async store => store === 'books' ? meta : { online },
    clamp: value => value, sourceRequest: async () => ({ paras: ['第一章正文'] }),
    cacheOnlineChapter: async (id, chapter) => {
      assert.equal(id, 'book');
      assert.equal(chapter.paras[0], '第一章正文');
      merged = true;
    },
    dbPut: () => { throw new Error('Cannot overwrite the full cache with an older snapshot'); },
    openBookRecord: () => { assert.equal(merged, true); return true; }
  });
  assert.equal(await context.openBook('book'), true);
});

function pendingChapterContext(insideLoading = false) {
  let resolve, reject, height = 40;
  const pending = new Promise((done, fail) => { resolve = done; reject = fail; });
  const meta = { id: 'book', text: { source: {} } }, ch = { url: 'https://novels.example/1' };
  const area = { scrollTop: 2000, getBoundingClientRect: () => ({ top: 0, bottom: 600 }) };
  const footer = { getBoundingClientRect: () => ({ top: height - 20 - (area.scrollTop - 2000), bottom: height - (area.scrollTop - 2000) }) };
  const loading = { getBoundingClientRect: () => ({ top: insideLoading ? 20 : -50, bottom: insideLoading ? 60 : 7 }) };
  const body = {
    contains: node => node === loading,
    set innerHTML(html) { height = html.includes('正在加载') ? 40 : html.includes('重新加载本章') ? 80 : 1840; },
    querySelector: () => ({ addEventListener() {} })
  };
  const el = {
    querySelector: () => body, isConnected: true, get offsetHeight() { return height + 200; },
    getBoundingClientRect: () => ({ top: -100, bottom: 100 })
  };
  const context = load(['loadOnlineChapter', 'setOnlineContent'], {
    CURRENT: meta, S: { mode: 'read', canned: false }, ONLINE_PENDING: new Map(),
    sourceRequest: () => pending, cacheOnlineChapter: async () => true,
    chatScroll: area, thread: { querySelectorAll: () => [loading, footer] },
    indexOfBook: () => 0, dbPut() {}, ST_TEXT: 'texts',
    esc: text => text, refreshOffsets() {}, updateProgress() {}
  });
  context.loadOnlineChapter(meta, ch, el);
  return { context, ch, area, footer, resolve, reject };
}

function downloadContext(options = {}) {
  const book = { id: 'online', name: '测试小说', online: true, idx: 1, scroll: 750 };
  const chapters = Array.from({ length: 4 }, (_, i) => ({ title: '第' + (i + 1) + '章', url: '/chapter/' + i, paras: i ? null : ['已缓存正文'] }));
  const files = [], alerts = [], statuses = [], cached = [], requests = [], selections = [], releases = [];
  const context = load(['downloadOnlineBook', 'onlineDownloadId', 'renderDownloadState', 'sortOnlineChapters'], {
    S: { books: [book] }, BOOK_DOWNLOAD: null, CURRENT: null, ST_TEXT: 'texts', AbortController,
    dbGet: async () => { assert.equal(selections.length, 1); return { online: { source: { id: 'source' }, chapters } }; },
    sourceRequest: async (action, body) => { requests.push(body.url); return { paras: ['正文' + body.url] }; },
    cacheOnlineChapter: async (id, ch) => { cached.push(ch.url); return true; },
    indexOfBook: id => context.S.books.findIndex(item => item.id === id),
    renderShelf() {}, renderSourceResults() {}, toast: message => statuses.push(message), alert: message => alerts.push(message),
    txtRequest: async (action, body) => {
      if (action === 'select-save') {
        selections.push(body.name);
        return options.cancelled ? { cancelled: true } : { token: 'selected-file', path: 'C:\\小说\\自选文件名.txt' };
      }
      assert.equal(body.token, 'selected-file');
      if (action === 'release') { releases.push(body.token); return { ok: true }; }
      assert.equal(action, 'save');
      if (options.saveError) throw new Error('无法写入所选位置');
      files.push({ name: selections.at(-1), text: body.text });
      return { ok: true };
    }
  });
  return { context, book, chapters, files, alerts, statuses, cached, requests, selections, releases };
}

test('online TXT download fetches missing chapters and exports all chapters in directory order', async () => {
  const ui = downloadContext();
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.files.length, 1);
  assert.equal(ui.files[0].name, '测试小说.txt');
  const text = ui.files[0].text;
  assert.match(text, /测试小说\n\n第1章\n\n已缓存正文/);
  assert.ok(text.indexOf('第2章') < text.indexOf('第3章'));
  assert.ok(text.indexOf('第3章') < text.indexOf('第4章'));
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.cached.length, 3);
  assert.equal(ui.book.idx, 1);
  assert.equal(ui.book.scroll, 750);
  assert.equal(ui.context.BOOK_DOWNLOAD, null);
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.releases.length, 1);
  assert.match(ui.statuses.at(-1), /已保存到：C:\\小说\\自选文件名.txt/);
  ui.requests.length = 0;
  ui.selections.length = 0;
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.files.length, 2);
  assert.equal(ui.requests.length, 0, 'fully cached books can be exported offline');
});

test('TXT export follows source order until manual sorting is selected for the book', async () => {
  const ui = downloadContext();
  ui.chapters.splice(0, ui.chapters.length, ui.chapters[3], ui.chapters[1], ui.chapters[2], ui.chapters[0]);
  ui.chapters.forEach(chapter => { chapter.paras = ['正文']; });
  await ui.context.downloadOnlineBook('online');
  assert.deepEqual(ui.files[0].text.match(/第\d+章/g), ['第4章', '第2章', '第3章', '第1章']);
  ui.book.chapterOrder = 'number';
  ui.selections.length = 0;
  await ui.context.downloadOnlineBook('online');
  assert.deepEqual(ui.files[1].text.match(/第\d+章/g), ['第1章', '第2章', '第3章', '第4章']);
  assert.equal(ui.requests.length, 0);
});

test('search results download directly to the selected file without creating shelf entries', async () => {
  const ui = downloadContext();
  ui.context.S.books = [];
  const candidate = { name: '搜索结果小说', bookUrl: '/search-book', source: { id: 'source' }, preview: { source: { id: 'source' }, chapters: ui.chapters } };
  await ui.context.downloadOnlineBook(null, candidate);
  assert.equal(ui.files.length, 1);
  assert.equal(ui.files[0].name, '搜索结果小说.txt');
  assert.match(ui.files[0].text, /搜索结果小说\n\n第1章/);
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.cached.length, 0);
  assert.equal(ui.context.S.books.length, 0);
  assert.equal(ui.alerts.length, 0);
});

test('a direct search result download can be stopped from the same result', async () => {
  const ui = downloadContext();
  ui.context.S.books = [];
  const candidate = { name: '搜索结果', bookUrl: '/book', source: { id: 'source' }, preview: { source: {}, chapters: ui.chapters } };
  let aborted = 0;
  ui.context.sourceRequest = (action, body, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(new Error('取消')); }, { once: true });
  });
  const download = ui.context.downloadOnlineBook(null, candidate);
  await nextTurn();
  await ui.context.downloadOnlineBook(null, candidate);
  await download;
  assert.equal(aborted, 3);
  assert.equal(ui.files.length, 0);
  assert.equal(ui.alerts.length, 0);
});

test('cancelling the save picker never starts chapter downloads or writes a file', async () => {
  const ui = downloadContext({ cancelled: true });
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.files.length, 0);
  assert.equal(ui.cached.length, 0);
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.context.BOOK_DOWNLOAD, null);
});

test('a failed write reports the selected destination error and releases the file token', async () => {
  const ui = downloadContext({ saveError: true });
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.files.length, 0);
  assert.match(ui.alerts[0], /无法写入所选位置/);
  assert.equal(ui.releases.length, 1);
  assert.equal(ui.context.BOOK_DOWNLOAD, null);
});

test('failed downloads never export an incomplete TXT and retry reuses saved chapters', async () => {
  const ui = downloadContext();
  const request = ui.context.sourceRequest;
  ui.context.sourceRequest = async (action, body) => {
    if (body.url === '/chapter/3') throw new Error('连接失败');
    return request(action, body);
  };
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.files.length, 0);
  assert.match(ui.alerts[0], /第4章.*连接失败/);
  ui.context.sourceRequest = request;
  ui.selections.length = 0;
  await ui.context.downloadOnlineBook('online');
  assert.equal(ui.files.length, 1);
  assert.ok(ui.chapters.every(ch => ch.paras && ch.paras.length));
});

test('stopping a download aborts all active requests and does not produce a partial file', async () => {
  const ui = downloadContext();
  let aborted = 0;
  ui.context.sourceRequest = (action, body, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(new Error('已取消')); }, { once: true });
  });
  const download = ui.context.downloadOnlineBook('online');
  await nextTurn();
  await ui.context.downloadOnlineBook('online');
  await download;
  assert.equal(aborted, 3);
  assert.equal(ui.files.length, 0);
  assert.equal(ui.alerts.length, 0);
  assert.match(ui.statuses.at(-1), /已停止下载/);
  assert.equal(ui.context.BOOK_DOWNLOAD, null);
});

test('deleting a book during download cannot recreate its cache or export it', async () => {
  const ui = downloadContext();
  const pending = [];
  ui.context.sourceRequest = () => new Promise(resolve => pending.push(resolve));
  const download = ui.context.downloadOnlineBook('online');
  await nextTurn();
  ui.context.S.books = [];
  pending.forEach(resolve => resolve({ paras: ['正文'] }));
  await download;
  assert.equal(ui.files.length, 0);
  assert.equal(ui.cached.length, 0);
});

test('chapter caching merges into the latest saved book and never recreates a deleted record', async () => {
  let saved = { id: 'book', online: { chapters: [{ url: '/1', paras: ['已保存'] }, { url: '/2', paras: null }] } };
  const context = load(['cacheOnlineChapter'], {
    CURRENT: null, ST_TEXT: 'texts',
    dbTx: async (store, mode, fn) => {
      assert.equal(store, 'texts');
      assert.equal(mode, 'readwrite');
      const request = { result: saved && structuredClone(saved) };
      fn({ get: () => request, put: value => { saved = structuredClone(value); } });
      request.onsuccess();
      return request.result;
    }
  });
  await context.cacheOnlineChapter('book', { url: '/2', paras: ['新正文'] });
  assert.deepEqual(saved.online.chapters.map(ch => ch.paras), [['已保存'], ['新正文']]);
  saved = null;
  await context.cacheOnlineChapter('book', { url: '/1', paras: ['迟到的正文'] });
  assert.equal(saved, null);
});

test('late online content preserves visible text even when the loading chapter footer overlaps the viewport', async () => {
  const ui = pendingChapterContext();
  const before = ui.footer.getBoundingClientRect().top;
  ui.resolve({ paras: ['很长的章节正文'] });
  await nextTurn();
  assert.equal(ui.footer.getBoundingClientRect().top, before);
  assert.equal(ui.ch.paras[0], '很长的章节正文');
});

test('an online chapter error also preserves the currently visible text', async () => {
  const ui = pendingChapterContext();
  const before = ui.footer.getBoundingClientRect().top;
  ui.reject(new Error('书源请求超时'));
  await nextTurn();
  assert.equal(ui.footer.getBoundingClientRect().top, before);
});

test('content arriving in the visible loading paragraph does not jump to the end of the new chapter', async () => {
  const ui = pendingChapterContext(true);
  ui.resolve({ paras: ['很长的章节正文'] });
  await nextTurn();
  assert.equal(ui.area.scrollTop, 2000);
});

test('late chapter responses cannot resurrect a deleted book or replace another book', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  let writes = 0;
  const meta = { id: 'deleted', text: { source: {} } }, chapter = { url: 'https://source.example/1' };
  const body = { innerHTML: '' }, element = { querySelector: () => body, isConnected: false };
  const context = load(['loadOnlineChapter'], {
    CURRENT: null, ONLINE_PENDING: new Map(), sourceRequest: () => pending,
    setOnlineContent: (body, html) => { body.innerHTML = html; },
    indexOfBook: () => -1, dbPut: () => writes++, ST_TEXT: 'texts'
  });
  context.loadOnlineChapter(meta, chapter, element);
  resolve({ paras: ['正文'] });
  await new Promise(done => setImmediate(done));
  assert.equal(writes, 0);
  assert.equal(body.innerHTML, '<p class="online-loading">正在加载章节…</p>');
  assert.equal(context.ONLINE_PENDING.size, 0);
});
