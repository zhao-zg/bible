'use strict';
/* PWA 缓存查找优先级回归测试（vm + caches mock）
 *
 * 背景：bible 的 SW 原先在当前桶未命中时按缓存桶创建顺序回退到其它桶，遗留的旧
 * cx-data-* 孤儿桶创建更早会优先命中并遮蔽新版本资源；页面侧 deleteOldBuckets()
 * 定义了却从未调用，升级中断/本地存储被清空后会留下孤儿桶。
 * 修复语义：matchCached 固定按「活跃桶 → 当前版本数据桶 → cx-main → 其它数据桶
 * （版本号从高到低）」查找；安装成功后清理全部旧桶并支持启动自愈。
 *
 * 运行：node --test tests/pwa-cache-priority.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SW_SRC = path.join(ROOT, 'src', 'templates', 'main_sw.js');
const INDEX_SRC = path.join(ROOT, 'src', 'static', 'index.html');
const ORIGIN = 'https://bible.example.test';

class MockResponse {
  constructor(body, init) {
    this._body = body;
    this.status = (init && init.status) || 200;
    this.type = (init && init.type) || 'basic';
    this.headers = { get: () => (init && init.headers && init.headers['Content-Type']) || '' };
  }
  clone() { return new MockResponse(this._body, { status: this.status, type: this.type }); }
  text() { return Promise.resolve(this._body); }
}

class MockRequest {
  constructor(url, init) {
    this.url = new URL(url, ORIGIN).href;
    this.method = (init && init.method) || 'GET';
    this.mode = (init && init.mode) || 'cors';
    this.cache = (init && init.cache) || 'default';
  }
}

function keyOf(req) { return typeof req === 'string' ? new URL(req, ORIGIN).href : req.url; }

// 按插入顺序保存桶（复刻 Chrome caches.keys() 的创建顺序）
function createCaches(initial) {
  const store = {};
  for (const name of Object.keys(initial)) store[name] = Object.assign({}, initial[name]);
  const cacheApi = {
    async keys() { return Object.keys(store); },
    async has(name) { return name in store; },
    async open(name) {
      if (!store[name]) store[name] = {};
      return {
        async match(req) { return store[name][keyOf(req)]; },
        async put(req, resp) { store[name][keyOf(req)] = resp; },
      };
    },
    async delete(name) { delete store[name]; return true; },
    // 旧行为（对照）：按桶创建顺序全局匹配
    async match(req) {
      for (const name of Object.keys(store)) {
        if (store[name][keyOf(req)]) return store[name][keyOf(req)];
      }
      return undefined;
    },
  };
  return cacheApi;
}

function bootSW(version, bucketMap) {
  const code = fs.readFileSync(SW_SRC, 'utf8').replace(/\{\{APP_VERSION\}\}/g, version);
  const caches = createCaches(bucketMap);
  const listeners = {};
  const networkCalls = [];
  const sandbox = {
    URL,
    Request: MockRequest,
    Response: MockResponse,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    fetch: async (req) => {
      networkCalls.push(typeof req === 'string' ? req : req.url);
      return new MockResponse('NETWORK');
    },
    caches,
    clients: { claim: async () => {} },
    self: {
      registration: { scope: ORIGIN + '/' },
      addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
      skipWaiting: async () => {},
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  async function dispatchFetch(url, init) {
    const req = new MockRequest(url, init);
    let responded = null;
    const event = {
      request: req,
      respondWith: (p) => { responded = p; },
      waitUntil: () => {},
    };
    for (const fn of listeners.fetch || []) fn(event);
    return responded ? await responded : null;
  }
  return { dispatchFetch, caches, networkCalls };
}

const MARKER_URL = ORIGIN + '/.cx-active-cache';
const APP_URL = ORIGIN + '/js/app.js';
const p = (body) => new MockResponse(body);

test('活跃桶指向的当前版本优先，不被更早创建的孤儿桶遮蔽', async () => {
  const active = 'cx-data-stage-2.0.0-1700000000000-abc';
  const sw = bootSW('2.0.0', {
    'cx-data-1.0.0': { [APP_URL]: p('OLD-1.0.0') }, // 更早创建的孤儿桶
    'cx-active': { [MARKER_URL]: p(active) },
    [active]: { [APP_URL]: p('NEW-2.0.0') },
  });
  // 对照：旧全局 caches.match 会命中更早创建的孤儿桶
  assert.equal(await (await sw.caches.match(new MockRequest('/js/app.js'))).text(), 'OLD-1.0.0');
  const resp = await sw.dispatchFetch(APP_URL);
  assert.equal(await resp.text(), 'NEW-2.0.0');
  assert.equal(sw.networkCalls.length, 0);
});

test('无 active 标记的迁移过渡期：当前版本数据桶优先于旧桶', async () => {
  const sw = bootSW('2.0.0', {
    'cx-data-1.0.0': { [APP_URL]: p('OLD-1.0.0') },
    'cx-data-2.0.0': { [APP_URL]: p('LEGACY-2.0.0') },
  });
  const resp = await sw.dispatchFetch(APP_URL);
  assert.equal(await resp.text(), 'LEGACY-2.0.0');
  assert.equal(sw.networkCalls.length, 0);
});

test('无标记时固定壳层桶 cx-main 优先于更早版本的孤儿数据桶', async () => {
  const sw = bootSW('2.0.0', {
    'cx-data-1.0.0': { [APP_URL]: p('OLD-1.0.0') },
    'cx-main': { [APP_URL]: p('SHELL-NEWEST') },
  });
  const resp = await sw.dispatchFetch(APP_URL);
  assert.equal(await resp.text(), 'SHELL-NEWEST');
  assert.equal(sw.networkCalls.length, 0);
});

test('其它数据桶按版本号从高到低回退（仍兼容仅剩历史桶的用户）', async () => {
  const sw = bootSW('3.0.0', {
    'cx-data-1.0.0': { [APP_URL]: p('V1') },
    'cx-data-2.0.0': { [APP_URL]: p('V2') },
  });
  const resp = await sw.dispatchFetch(APP_URL);
  assert.equal(await resp.text(), 'V2');
  assert.equal(sw.networkCalls.length, 0);
});

test('暂存桶（无 active 标记）不会被命中，全部未命中才回源网络', async () => {
  const sw = bootSW('2.0.0', {
    'cx-data-stage-2.0.0-1700000000000-xyz': { [APP_URL]: p('STAGING') },
  });
  const resp = await sw.dispatchFetch(APP_URL);
  assert.equal(await resp.text(), 'NETWORK');
  assert.equal(sw.networkCalls.length, 1);
});

test('页面侧已接入：安装成功后清理全部旧桶 + 启动自愈扫描已暴露', () => {
  const html = fs.readFileSync(INDEX_SRC, 'utf8');
  assert.match(html, /deleteOldBuckets\(newBucket\)/);
  assert.match(html, /sweepStaleBuckets:\s*sweepStaleBuckets/);
  assert.match(html, /function sweepStaleBuckets\(\)/);
  assert.match(html, /window\.CX\.pwaCache\.sweepStaleBuckets\(\)/);
});
