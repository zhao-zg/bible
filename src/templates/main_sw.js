/**
 * Service Worker for 圣经阅读器
 * App 版本: {{APP_VERSION}}
 * 缓存策略：圣经数据 cache-first，版本文件 network-first，其他 cache-first + network fallback
 */

// 静态资源缓存：固定名 cx-main（不带版本号）
// 已完成的数据桶由 cx-active 中的标记指定，未完成的暂存桶不能用于离线响应
// SW activate 不删除缓存；迁移旧版数据桶标记后接管页面
// 构建时注入 App 版本号，触发 SW 更新并识别旧版数据桶
const CACHE_NAME = 'cx-main';
const DATA_CACHE_PREFIX = 'cx-data-';
const STAGING_CACHE_PREFIX = 'cx-data-stage-';
const ACTIVE_CACHE = 'cx-active';
const ACTIVE_CACHE_URL = new URL('./.cx-active-cache', self.registration.scope).href;
const APP_VERSION = '{{APP_VERSION}}';
// 统一热更（v3）：页面把活动热更版本写进 hot-meta 桶，SW 优先从 hot-<app>-<version> 桶响应
const HOT_META_CACHE = 'hot-meta';
const HOT_META_KEY = 'https://hot.local/meta';
// 只合并并发读取，不跨请求保留旧值；即使刷新早于消息送达也能读到新桶。
let pendingHotMeta = null;
async function readHotMeta(force) {
  if (!force && pendingHotMeta) return pendingHotMeta;
  const pending = (async () => {
    try {
      const cache = await caches.open(HOT_META_CACHE);
      const res = await cache.match(HOT_META_KEY);
      return res ? await res.json() : null;
    } catch (e) { return null; }
  })();
  pendingHotMeta = pending;
  try { return await pending; }
  finally { if (pendingHotMeta === pending) pendingHotMeta = null; }
}

function activeHotCacheFromMeta(meta) {
  if (!meta || meta.app !== 'bible' || !meta.activeVersion) return '';
  const name = 'hot-' + meta.app + '-' + meta.activeVersion;
  if (meta.activeCache == null) return name;
  return meta.activeCache === name || meta.activeCache === name + '-alt' ? meta.activeCache : '';
}

const CONFIG = {
  TIMEOUT: 5000,
  CACHEABLE_TYPES: ['basic', 'cors']
};

// --------------------------------------------------------------------------
// 1. 生命周期
// --------------------------------------------------------------------------

self.addEventListener('install', event => {
  // 无需预缓存；缓存由安装对话框管理
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const marker = await caches.open(ACTIVE_CACHE);
    const legacyBucket = DATA_CACHE_PREFIX + APP_VERSION;
    if (!await marker.match(ACTIVE_CACHE_URL) && await caches.has(legacyBucket)) {
      await marker.put(ACTIVE_CACHE_URL, new Response(legacyBucket));
    }
    await self.clients.claim();
  })());
});

// --------------------------------------------------------------------------
// 2. URL 规范化 (处理中文路径)
// --------------------------------------------------------------------------

function normalizeUrl(urlStr) {
  try {
    let url = new URL(urlStr);
    let decodedPath = decodeURIComponent(url.pathname);
    
    if (decodedPath.endsWith('/index.html')) {
      decodedPath = decodedPath.slice(0, -10);
    }
    
    // 目录补全斜杠
    if (!decodedPath.split('/').pop().includes('.') && !decodedPath.endsWith('/')) {
      decodedPath += '/';
    }

    return url.origin + decodedPath;
  } catch (e) {
    return urlStr;
  }
}

// --------------------------------------------------------------------------
// 3. 请求拦截
// --------------------------------------------------------------------------

// 始终走网络、不缓存的文件（版本检测、目录更新用、赞助二维码）
const NETWORK_ONLY = ['version.json'];

function isNetworkOnly(url) {
  try {
    const path = new URL(url).pathname;
    // zanzhu 目录始终走网络，不缓存
    if (/\/img\/zanzhu\//.test(path)) return true;
    return NETWORK_ONLY.some(f => path.endsWith('/' + f) || path === '/' + f || path.endsWith(f));
  } catch (e) { return false; }
}

// 圣经分片数据（data/bible/*.json 及 data/bible/{lang}/*.json）：cache-first，数据不变优先缓存
function isBibleData(url) {
  try {
    const path = new URL(url).pathname;
    // 匹配 /data/bible/NN.json 或 /data/bible/{lang-subdir}/NN.json（如 zh-rcv/01.json）
    return /\/data\/bible\/([a-z]{2}-[a-z]+\/)?\d+\.json$/.test(path)
      || path.endsWith('/data/bible-books.json')
      || path.endsWith('/data/bible-versions.json')
      || path.endsWith('/data/strongs-dict.json')
      || /\/data\/parsing\/\d+\.json$/.test(path);
  } catch (e) { return false; }
}

async function activeCacheName() {
  const marker = await caches.open(ACTIVE_CACHE);
  const activeResponse = await marker.match(ACTIVE_CACHE_URL);
  const activeName = activeResponse && await activeResponse.text();
  return activeName && activeName.startsWith(DATA_CACHE_PREFIX) && await caches.has(activeName) ? activeName : null;
}

// 数据桶名称 → 版本号（cx-data-<ver> / cx-data-stage-<ver>-<ts>-<rand>）
function _bucketVersion(name) {
  let s = String(name || '').slice(DATA_CACHE_PREFIX.length);
  if (s.indexOf('stage-') === 0) {
    s = s.slice(6);
    const cut = s.indexOf('-');
    if (cut !== -1) s = s.slice(0, cut);
  }
  return s.replace(/^v/, '');
}

// 版本号从高到低排序（无法解析时返回 0，维持原顺序）
function _compareBucketVersion(a, b) {
  const pa = _bucketVersion(a).split('.').map(Number);
  const pb = _bucketVersion(b).split('.').map(Number);
  if (pa.some(isNaN) || pb.some(isNaN)) return 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? -1 : 1;
  }
  return 0;
}

// 缓存查找顺序：活跃桶（cx-active 标记）→ 当前版本数据桶 → 固定壳层桶 cx-main →
// 其余数据桶按版本号从高到低。绝不能按缓存桶创建顺序（caches.match）：异常中断 /
// 本地存储被清空后残留的旧 cx-data-* 孤儿桶创建更早，会一直优先命中并把新版本的
// index.html / JS 遮蔽掉——表现为「升级成功、检查更新显示已是最新，界面还是老样子」。
async function matchCached(request, normalizedUrl, hotCache) {
  const tried = {};
  async function tryKey(key) {
    if (!key || tried[key]) return null;
    tried[key] = true;
    try {
      const cache = await caches.open(key);
      if (normalizedUrl.endsWith('/')) {
        const index = await cache.match(normalizedUrl + 'index.html');
        if (index) return index;
      }
      return (await cache.match(request)) || (await cache.match(normalizedUrl)) || null;
    } catch (e) { return null; }
  }
  // 统一热更（v3）：活动热更桶优先于一切旧数据桶/壳层桶
  if (hotCache) {
    const hit = await tryKey(hotCache);
    if (hit) return hit;
  }
  const activeName = await activeCacheName();
  if (activeName) {
    const hit = await tryKey(activeName);
    if (hit) return hit;
  }
  let keys = [];
  try { keys = await caches.keys(); } catch (e) { return undefined; }
  // 无 active 标记的旧版迁移过渡期：当前构建版本对应的数据桶
  const currentBucket = DATA_CACHE_PREFIX + APP_VERSION;
  if (keys.indexOf(currentBucket) !== -1) {
    const hit = await tryKey(currentBucket);
    if (hit) return hit;
  }
  // 固定名壳层/运行时桶
  if (keys.indexOf(CACHE_NAME) !== -1) {
    const hit = await tryKey(CACHE_NAME);
    if (hit) return hit;
  }
  // 热更桶只能由 hot-meta 选择，历史桶和未确认的下载不能参与兜底。
  const rest = keys.filter(k => k !== ACTIVE_CACHE && !tried[k]
    && !k.startsWith('hot-') && !k.startsWith(STAGING_CACHE_PREFIX));
  rest.sort((a, b) => {
    const ad = a.indexOf(DATA_CACHE_PREFIX) === 0 ? 0 : 1;
    const bd = b.indexOf(DATA_CACHE_PREFIX) === 0 ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return ad === 0 ? _compareBucketVersion(a, b) : 0;
  });
  for (const key of rest) {
    const hit = await tryKey(key);
    if (hit) return hit;
  }
  return undefined;
}

// packs 路径已废弃

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const request = event.request;
  // 热更发布文件（release/manifest/files）始终走网络，不缓存
  try {
    const url = new URL(request.url);
    if (url.pathname.indexOf('/hot/') !== -1) return;
    // 禁用 HTTP 缓存可能将 no-cache 改写为 reload，热更下载仍必须直连网络。
    if (request.mode !== 'navigate' && url.searchParams.get('__hot') === '1') return;
  } catch (e) {}
  // PWA 引导壳部署在 /app/（引导 SW scope），业务 SW 不得拦截
  try {
    if (/(^|\/)app(\/|$)/.test(new URL(request.url).pathname)) return;
  } catch (e) {}
  const normalizedUrl = normalizeUrl(request.url);
  let _hotCacheForFallback = '';

  // 安装/更新与版本检测等页面侧显式标记 no-cache 或 no-store 的请求直接放行，
  // 由页面侧 cache.put 自行管理缓存；SW 不介入、不缓存兜底。
  // 必须最先检查：
  //   1. 确保 no-cache 请求不被 SW 缓存命中（版本检测报真实网络错误，不误报"已是最新"）
  //   2. NETWORK_ONLY 的网络优先分支不会把兜底缓存写回（version.json 失败必须可见）
  // 浏览器刷新导航也可能带 no-cache，仍须使用离线缓存。
  if (request.mode !== 'navigate' && (request.cache === 'no-cache' || request.cache === 'no-store')) return;

  // 版本/目录文件：network-only，失败直接暴露给页面（页面侧自行处理降级），
  // 不再 SW 层缓存兜底——防止离线拿旧 version.json 误报"已是最新版本"
  if (isNetworkOnly(request.url)) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // 圣经分片数据：cache-first（圣经数据不变，优先缓存，离线可用）
  // 经文数据写入 CACHE_NAME（固定名 cx-main），由 SW cache.put 覆盖更新
  if (isBibleData(request.url)) {
    event.respondWith((async () => {
      const hotMeta = await readHotMeta(request.mode === 'navigate');
      const hotCache = activeHotCacheFromMeta(hotMeta);
      const cached = await matchCached(request, normalizedUrl, hotCache);
      if (cached) return cached;
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), CONFIG.TIMEOUT);
        const response = await fetch(request, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (response && response.status === 200 && CONFIG.CACHEABLE_TYPES.includes(response.type)) {
          const cache = await caches.open(CACHE_NAME);
          event.waitUntil(cache.put(request, response.clone()).catch(function() {}));
        }
        return response;
      } catch (e) {
        // 网络超时或离线：返回 503 JSON 兜底，避免页面 JS 因 fetch reject 报错
        return new Response('{"error":"offline"}', {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    })());
    return;
  }

  const responsePromise = (async () => {
    const hotMeta = await readHotMeta(request.mode === 'navigate');
    const hotCache = activeHotCacheFromMeta(hotMeta);
    _hotCacheForFallback = hotCache;
    // 1. 缓存优先 (尝试原始 URL 和规范化 URL)
    const cached = await matchCached(request, normalizedUrl, hotCache);
    if (cached) return cached;

    // 2. 缓存未命中 → 从网络取并写缓存
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.TIMEOUT);
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response && response.status === 200 && CONFIG.CACHEABLE_TYPES.includes(response.type)) {
      const responseClone = response.clone();
      const cache = await caches.open(CACHE_NAME);
      // 用 event.waitUntil 延长 SW 生命周期，确保大文件写完再休眠
      const writePromise = cache.put(request, responseClone)
        .then(() => {
          if (request.url !== normalizedUrl) {
            return cache.put(normalizedUrl, response.clone());
          }
        })
        .catch(() => {/* 写缓存失败不影响正常响应 */});
      event.waitUntil(writePromise);
    }
    return response;
  })();

  event.respondWith(responsePromise.catch(async err => {
    if (request.mode === 'navigate') {
      // 先尝试缓存的 index.html（SPA fallback），避免直接返回离线空壳
      const root = self.registration.scope;
      return await matchCached(root, root, _hotCacheForFallback)
        || new Response(getOfflineHTML(), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
    }
    throw err;
  }));
});

// --------------------------------------------------------------------------
// 4. 工具
// --------------------------------------------------------------------------

function getOfflineHTML() {
  return `<!DOCTYPE html><html lang="zh-CN"><body><div style="text-align:center;margin-top:50px;"><h1>📱 离线状态</h1><p>当前页面尚未缓存</p><button onclick="location.reload()">刷新重试</button></div></body></html>`;
}

self.addEventListener('message', event => {
  if (!event.data) return;

  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();

  if (event.data === 'HOT_META_CHANGED' || event.data.type === 'HOT_META_CHANGED') {
    pendingHotMeta = null;
  }

  if (event.data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
    );
  }

  // 查询当前缓存状态（通过 MessageChannel port 回复）
  if (event.data.type === 'CACHE_INFO') {
    const port = event.ports && event.ports[0];
    if (!port) return;
    event.waitUntil(
      Promise.all([caches.keys(), activeCacheName()]).then(([allKeys, activeName]) => {
        port.postMessage({
          ok: allKeys.includes(CACHE_NAME),
          dataOk: !!activeName || allKeys.some(k => k.startsWith(DATA_CACHE_PREFIX) && !k.startsWith(STAGING_CACHE_PREFIX))
        });
      }).catch(err => {
        port.postMessage({ ok: false });
      })
    );
  }

  // 仅清除 cx-* 离线缓存，保留用户 localStorage 数据
  if (event.data.type === 'CLEAR_CACHE') {
    const port = event.ports && event.ports[0];
    event.waitUntil(
      caches.keys()
        .then(keys => Promise.all(keys.filter(k => k.startsWith('cx-')).map(k => caches.delete(k))))
        .then(() => { if (port) port.postMessage({ ok: true }); })
        .catch(err => { if (port) port.postMessage({ ok: false, error: err.message }); })
    );
  }

  // 批量缓存所有 66 卷圣经分片数据（默认版本 + 版本元数据）
  // 写入页面侧指定的数据桶（event.data.cacheName）
  if (event.data.type === 'CACHE_ALL_BIBLE') {
    event.waitUntil(
      caches.open(event.data.cacheName || 'cx-data-0.0.0').then(function(cache) {
        var urls = [];
        for (var i = 1; i <= 66; i++) {
          urls.push('./data/bible/' + String(i).padStart(2, '0') + '.json');
        }
        urls.push('./data/bible-books.json');
        urls.push('./data/bible-versions.json');
        urls.push('./data/bible-topics.json');
        urls.push('./data/bible-intro.json');
        urls.push('./data/bible-outlines.json');
        urls.push('./data/reading-plans.json');
        urls.push('./data/strongs-dict.json');
        for (var j = 1; j <= 66; j++) {
          urls.push('./data/parsing/' + String(j).padStart(2, '0') + '.json');
        }
        return Promise.all(urls.map(function(url) {
          return fetch(url).then(function(resp) {
            if (resp.ok) return cache.put(url, resp);
          }).catch(function() {});
        }));
      }).then(function() {
        var port = event.ports && event.ports[0];
        if (port) port.postMessage({ ok: true });
      }).catch(function(err) {
        var port = event.ports && event.ports[0];
        if (port) port.postMessage({ ok: false, error: err.message });
      })
    );
  }

  // 返回当前缓存的书卷数量和状态（查询数据桶 cx-data-*）
  if (event.data.type === 'CACHE_STATUS') {
    var port = event.ports && event.ports[0];
    if (!port) return;
    event.waitUntil(
      Promise.all([caches.keys(), activeCacheName()]).then(function(result){
        var keys = result[0];
        var dataKey = result[1] || keys.find(function(k){
          return k.startsWith(DATA_CACHE_PREFIX) && !k.startsWith(STAGING_CACHE_PREFIX);
        });
        if(!dataKey) return { bibleCount: 0, bibleUrls: [] };
        return caches.open(dataKey).then(function(cache) {
          return cache.keys().then(function(requests) {
            var bibleCount = 0;
            var bibleUrls = [];
            requests.forEach(function(req) {
              try {
                var path = new URL(req.url).pathname;
                if (/\/data\/bible\/([a-z]{2}-[a-z]+\/)?\d+\.json$/.test(path)) {
                  bibleCount++;
                  var parts = path.split('/');
                  var fileName = parts[parts.length - 1];
                  var langDir = (parts.length >= 3 && parts[parts.length - 2] !== 'bible')
                    ? parts[parts.length - 2] + '/' : '';
                  bibleUrls.push(langDir + fileName);
                }
              } catch (e) {}
            });
            return { bibleCount: bibleCount, bibleUrls: bibleUrls };
          });
        });
      }).then(function(info){
        port.postMessage({
          ok: true,
          cachedBooks: info.bibleCount,
          totalBooks: 66,
          books: info.bibleUrls.sort()
        });
      }).catch(function(err) {
        port.postMessage({ ok: false, error: err.message });
      })
    );
  }
});
