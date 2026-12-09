const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const indexHtml = path.join(root, 'src', 'static', 'index.html');

function extractRestoreBlock() {
    const html = fs.readFileSync(indexHtml, 'utf8');
    const startMarker = '// ── 页面记忆：恢复（APP / PWA 内）';
    const start = html.indexOf(startMarker);
    assert.notEqual(start, -1, '冷启动页面恢复脚本应存在于 index.html');
    const endMarker = '})();';
    const end = html.indexOf(endMarker, start);
    assert.notEqual(end, -1, '冷启动页面恢复脚本应有完整结尾');
    return html.slice(start, end + endMarker.length);
}

function runRestore(lastPage, currentHash = '', isApp = true) {
    const calls = [];
    const storage = new Map();
    const session = new Map();
    if (lastPage) {
        storage.set('cx_last_page', lastPage);
        storage.set('cx_last_page_time', String(Date.now()));
    }
    const window = {
        location: { hash: currentHash },
        history: {
            replaceState(state, title, url) {
                calls.push(url);
                window.location.hash = url;
            }
        }
    };
    const context = vm.createContext({
        window,
        CX_ENV: { isInApp: isApp, isCapacitorApp: false },
        localStorage: {
            getItem: key => storage.has(key) ? storage.get(key) : null,
            setItem: (key, value) => storage.set(key, value)
        },
        sessionStorage: {
            getItem: key => session.has(key) ? session.get(key) : null,
            setItem: (key, value) => session.set(key, value)
        },
        URL,
        Date,
        console: { log() {}, warn() {}, error() {} }
    });
    vm.runInContext(extractRestoreBlock(), context);
    return { calls, hash: window.location.hash };
}

test('cold start ignores a reading-plan page saved as the last page', () => {
    const result = runRestore('https://example.test/index.html#/reading-plan/abc/123');
    assert.deepEqual(result.calls, []);
    assert.equal(result.hash, '');
});

test('cold start restores a scripture page saved as the last page', () => {
    const result = runRestore('https://example.test/index.html#/bible/1/2');
    assert.deepEqual(result.calls, ['#/bible/1/2']);
    assert.equal(result.hash, '#/bible/1/2');
});

test('non-app context does not restore any saved page', () => {
    const result = runRestore('https://example.test/index.html#/bible/1/2', '', false);
    assert.deepEqual(result.calls, []);
    assert.equal(result.hash, '');
});