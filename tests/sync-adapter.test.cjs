const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../src/static');
const adapter = fs.readFileSync(path.join(root, 'js/sync-adapter.js'), 'utf8');
const history = { bookIndex: 1, chapter: 1, time: 100 };
const favorite = { ...history, bookName: '创世记', section: 1, sectionFlag: 0, verseText: '起初' };
const mark = { id: '123', start: 0, end: 2, text: '起初', prefix: '', suffix: '神',
    color: null, underline: true, note: '笔记', timestamp: 123 };
const at = '2026-01-01T12:30:00.000Z';
const plan = { id: 'my-plan', type: 'one', planIds: ['one'], startDate: '2026-01-01', year: 2026, createdAt: at };
const records = values => Object.assign(Object.create(null), values);

function device() {
    const ls = new Map(), pages = new Map(), writes = [];
    const localStorage = {
        getItem(key) { return ls.get(key) ?? null; },
        setItem(key, value) { writes.push(key); ls.set(key, value); },
        removeItem(key) { writes.push(key); ls.delete(key); }
    };
    const store = {
        async iterate(fn) { for (const [key, value] of pages) fn(structuredClone(value), key); },
        async keys() { return Array.from(pages.keys()); },
        async setItem(key, value) { writes.push(key); pages.set(key, structuredClone(value)); },
        async removeItem(key) { writes.push(key); pages.delete(key); }
    };
    const localforage = { createInstance(options) {
        assert.equal(options.name, 'cx');
        assert.equal(options.storeName, 'highlights');
        return store;
    } };
    const window = { localStorage, localforage };
    vm.runInNewContext(adapter, { window });
    return { config: window.CX.syncConfig, ls, pages, writes, window, store };
}

test('Bible reads one record per chapter, favorite, mark, plan and day, never caches or credentials', async () => {
    const { config, ls, pages, writes } = device();
    ls.set('bible_history', JSON.stringify([history]));
    ls.set('bible_favorites', JSON.stringify([favorite, { ...favorite, sectionFlag: 1 }, history]));
    ls.set('cx_reading_plans', JSON.stringify([{ ...plan, completed: { 1: { at }, 3: { at } } }]));
    ls.set('cx_reading_plan_active', plan.id);
    ls.set('cx_webdav', 'private');
    ls.set('cx_pwa_bucket', 'cache');
    ls.set('bible_search_history', '[]');
    pages.set('/bible/1_1.htm', [mark, { ...mark, id: '124' }]);
    pages.set('/android_asset/public/bible/1_1.html', [{ ...mark, note: '旧副本' }]);
    pages.set('/reading-plan/my-plan_1.htm', [mark]);
    pages.set('/foreign/page.htm', [mark]);
    const all = await config.read();
    assert.equal(config.appId, 'bible');
    assert.equal(Object.getPrototypeOf(all), null);
    assert.deepEqual(Object.keys(all).sort(), ['history:1:1', 'favorite:1:1:1:0', 'favorite:1:1:1:1', 'favorite:1:1:0:0',
        'plan:my-plan', 'progress:my-plan:1', 'progress:my-plan:3', 'activePlan', 'highlight:/bible/1_1.htm:123',
        'highlight:/bible/1_1.htm:124', 'highlight:/reading-plan/my-plan_1.htm:123'].sort());
    assert.deepEqual(structuredClone(all['plan:my-plan']), plan);
    assert.equal(all['highlight:/bible/1_1.htm:123'].note, mark.note);
    assert.ok(Object.entries(all).every(([k, v]) => config.valid(k, v)));
    assert.equal(config.timestamp('history:1:1', history), history.time);
    assert.equal(config.timestamp('highlight:/bible/1_1.htm:123', mark), mark.timestamp);
    assert.equal(config.timestamp('progress:my-plan:1', { at }), Date.parse(at));
    assert.equal(config.timestamp('activePlan', plan.id), 0);
    await config.write(records(structuredClone(all)), all);
    assert.deepEqual(writes, []);
});

test('merging one day and editing one note only rewrite their own collections; page deletion removes aliases', async () => {
    const { config, ls, pages, writes } = device();
    ls.set('cx_reading_plans', JSON.stringify([{ ...plan, completed: { 1: { at } } }]));
    ls.set('cx_reading_plan_active', plan.id);
    ls.set('bible_favorites', JSON.stringify([favorite]));
    pages.set('/public/bible/1_1.htm', [mark]);
    pages.set('/bible/1_2.htm', [mark]);
    const before = await config.read();
    const next = records({ ...before, 'progress:my-plan:2': { at },
        'highlight:/bible/1_1.htm:123': { ...mark, note: '改' },
        'highlight:/bible/1_1.htm:456': { ...mark, id: '456', color: 'green', timestamp: 456 } });
    await config.write(next, before);
    assert.deepEqual(writes.sort(), ['cx_reading_plans', '/bible/1_1.htm'].sort());
    assert.deepEqual(JSON.parse(ls.get('cx_reading_plans'))[0].completed, { 1: { at }, 2: { at } });
    assert.deepEqual(pages.get('/bible/1_1.htm').map(m => m.note), ['改', mark.note]);
    assert.deepEqual(structuredClone(await config.read()), structuredClone(next));
    const reduced = records(next);
    delete reduced['plan:my-plan'];
    delete reduced['highlight:/bible/1_1.htm:123'];
    delete reduced['highlight:/bible/1_1.htm:456'];
    delete reduced['favorite:1:1:1:0'];
    const removed = config.normalize(reduced);
    assert.equal(reduced.activePlan, plan.id);
    assert.deepEqual(Object.keys(removed), ['highlight:/bible/1_2.htm:123']);
    await config.write(removed, next);
    assert.equal(ls.size, 0);
    assert.deepEqual(Array.from(pages.keys()), ['/bible/1_2.htm']);
    // A failed shared sync can apply the original records to roll back the local write.
    await config.write(before, removed);
    assert.deepEqual(structuredClone(await config.read()), structuredClone(before));
});

test('normalization retains the newest 50 chapters, not the first 50 inserted', async () => {
    const { config, ls } = device();
    const next = records();
    for (let i = 1; i <= 60; i++) next['history:' + i + ':1'] = { bookIndex: i, chapter: 1, time: i };
    const trimmed = config.normalize(next);
    assert.equal(Object.getPrototypeOf(trimmed), null);
    assert.equal(Object.keys(trimmed).length, 50);
    assert.equal(trimmed['history:10:1'], undefined);
    assert.equal(Object.keys(next).length, 60);
    await config.write(trimmed, records());
    assert.deepEqual(JSON.parse(ls.get('bible_history')).map(x => x.time), Array.from({ length: 50 }, (_, i) => 60 - i));
});

test('unexpected keys, invalid fields, forged IDs and invalid paths cannot reach storage', async () => {
    const { config, writes } = device();
    for (const [key, value] of [
        ['cx_webdav', 'private'], ['__proto__', {}], ['activePlan', 'constructor'], ['activePlan', '../foo'],
        ['history:1:1', { ...history, credentials: 'bad' }], ['history:1:2', history],
        ['history:1:51', { ...history, chapter: 51 }], ['favorite:1:1:1:3', { ...favorite, sectionFlag: 3 }],
        ['favorite:1:1:1:0', { ...favorite, verseText: {} }], ['plan:my-plan', { ...plan, planIds: ['foreign'] }],
        ['plan:my-plan', { ...plan, startDate: '2026-02-30' }], ['plan:my-plan', { ...plan, completed: {} }],
        ['progress:my-plan:__proto__', { at }], ['progress:my-plan:01', { at }], ['progress:my-plan:729', { at }],
        ['progress:my-plan:1', { at: 'bad' }], ['highlight:/bible/../app_config.json:123', mark],
        ['highlight:/reading-plan/my-plan_0.htm:123', mark], ['highlight:/bible/1_1.htm:124', mark],
        ['highlight:/bible/1_1.htm:123', { ...mark, color: 'bad' }], ['highlight:/bible/1_1.htm:123', { ...mark, end: -1 }]
    ]) {
        assert.equal(config.valid(key, value), false, key);
        await assert.rejects(config.write(records({ 'history:1:1': history, [key]: value }), records()));
    }
    assert.throws(() => config.normalize(records({ 'plan:my-plan': plan, 'progress:my-plan:365': { at } })));
    assert.deepEqual(writes, []);
});

test('storage and migration failures are not mistaken for empty data or a successful save', async () => {
    const { config, ls, store, window } = device();
    ls.set('bible_history', '{');
    await assert.rejects(config.read());
    ls.delete('bible_history');
    ls.set('cx_highlights', '{"/bible/1_1.htm":[]}');
    await assert.rejects(config.read(), /迁移/);
    ls.delete('cx_highlights');
    store.iterate = async () => { throw Error('read failed'); };
    await assert.rejects(config.read(), /read failed/);
    store.setItem = async () => { throw Error('write failed'); };
    await assert.rejects(config.write(records({ 'highlight:/bible/1_1.htm:123': mark }), records()), /write failed/);
    window.localStorage.setItem = () => { throw Error('full'); };
    await assert.rejects(config.write(records({ 'history:1:1': history }), records()), /full/);
});

test('the real settings panel closes before sync opens; adapter and renderer share IndexedDB', async () => {
    const chrome = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
    const executablePath = process.env.CHROME_PATH || (fs.existsSync(chrome) ? chrome : chromium.executablePath());
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<main id="app"></main>' }));
        await page.route('http://localhost/js/shared/sync/*', route => {
            const file = path.basename(new URL(route.request().url()).pathname);
            return route.fulfill({ path: path.join(root, 'js/shared/sync', file) });
        });
        await page.goto('http://localhost/');
        await page.addStyleTag({ path: path.join(root, 'css/bible-theme.css') });
        for (const file of ['sponsor-schedule.js', 'sponsor-core.js', 'vendor/localforage.min.js',
            'theme-toggle.js', 'sync-adapter.js', 'shared/sync/index.js']) {
            await page.addScriptTag({ path: path.join(root, 'js', file) });
        }
        await page.evaluate(() => window.toggleThemePanel());
        await page.getByRole('button', { name: '数据与同步', exact: true }).click();
        await page.getByRole('dialog', { name: '数据与同步' }).waitFor();
        assert.deepEqual(await page.evaluate(() => [CX.backStack.size(), document.body.classList.contains('cx-scroll-locked')]), [1, false]);
        assert.equal(await page.locator('#themePanel.show').count(), 0);
        assert.match(await page.locator('[data-sync=description]').innerText(), /圣经.*读经计划/);
        assert.equal(await page.locator('#stmn-sync-dialog input[type=password]').count(), 1);
        await page.getByRole('button', { name: '局域网直连' }).click();
        await page.locator('#lan-sync-panel .lan-sync-back').click();
        await page.locator('#stmn-sync-dialog [data-sync=close]').click();
        assert.equal(await page.evaluate(() => CX.backStack.size()), 0);
        const result = await page.evaluate(async mark => {
            const store = localforage.createInstance({ name: 'cx', storeName: 'highlights' });
            await store.setItem('/bible/1_1.htm', [mark]);
            const before = await CX.syncConfig.read(), next = Object.assign(Object.create(null), before);
            next['highlight:/bible/1_1.htm:123'] = { ...before['highlight:/bible/1_1.htm:123'], note: '同步后' };
            await CX.syncConfig.write(next, before);
            const saved = await store.getItem('/bible/1_1.htm');
            const packet = JSON.parse(new TextDecoder().decode(await CX.sync.SyncCore.generateZipBytes()));
            await CX.syncConfig.write(Object.create(null), next);
            return [store.driver(), saved, await store.keys(), packet.app, Object.keys(packet.records)];
        }, mark);
        assert.deepEqual(result, ['asyncStorage', [{ ...mark, note: '同步后' }], [], 'bible', ['highlight:/bible/1_1.htm:123']]);
        const cleaned = await page.evaluate(async () => {
            const store = localforage.createInstance({ name: 'stmn_sync_bible', storeName: 'records' });
            localStorage.setItem('stmn_sync_bible_server', '{}');
            localStorage.setItem('stmn_sync_bible_initialized', '1');
            async function reset(kind) {
                const cleared = new Promise(resolve => CX.showClearDialog(resolve));
                document.querySelector('#cxClearDialogMask [data-val=' + kind + ']').click();
                document.querySelector('#cxClearDialogMask [data-action=confirm]').click();
                return [await cleared, await store.keys(), localStorage.getItem('stmn_sync_bible_initialized'),
                    localStorage.getItem('stmn_sync_bible_server')];
            }
            return [await reset('notes'), await reset('regular')];
        });
        assert.deepEqual(cleaned, [['notes', ['baseline'], '1', '{}'], ['regular', [], null, null]]);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
