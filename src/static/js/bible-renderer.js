/**
 * 圣经阅读器渲染器
 * 参考微圣经 UI 设计
 * 挂载到 window.CXBible
 */
(function () {
  'use strict';

  // ── 书卷简称中文数字 ──
  var CN_NUMS = ['零','一','二','三','四','五','六','七','八','九','十',
    '十一','十二','十三','十四','十五','十六','十七','十八','十九','二十',
    '二十一','二十二','二十三','二十四','二十五','二十六','二十七','二十八','二十九','三十',
    '三十一','三十二','三十三','三十四','三十五','三十六','三十七','三十八','三十九','四十',
    '四十一','四十二','四十三','四十四','四十五','四十六','四十七','四十八','四十九','五十'];

  function cnChapter(n) {
    return (CN_NUMS[n] || String(n)) + '章';
  }

  // ── i18n 安全引用 ──
  var _t  = (window.CXI18n && window.CXI18n.t)  ? window.CXI18n.t.bind(window.CXI18n)  : function(k) { return k; };
  var _tf = (window.CXI18n && window.CXI18n.tf) ? window.CXI18n.tf.bind(window.CXI18n) : function(k, v) { return k; };

  // ── 旧约/新约分界 ──
  var OT_END = 39; // 旧约 1-39，新约 40-66

  // ── 内容显示开关 ──
  var _toggles = {
    showTheme: true,
    showIntro: true,
    showOutline: true,
    showVerseDivider: true
  };

  function loadToggles() {
    try {
      var saved = JSON.parse(localStorage.getItem('bible_toggles') || '{}');
      Object.keys(saved).forEach(function(k) {
        if (k in _toggles) _toggles[k] = !!saved[k];
      });
    } catch(e) {}
  }
  function saveToggles() {
    try { localStorage.setItem('bible_toggles', JSON.stringify(_toggles)); } catch(e) {}
  }

  // ── 缓存 ──
  var _booksMeta = null;       // bible-books.json
  var _bookDataCache = {};     // bookIndex -> data
  var _preRenderedHtml = {};   // {bookIndex: {chapter: htmlString}}
  var _currentBook = null;
  var _currentChapter = null;
  var _topicsData = null;      // bible-topics.json
  var _topicsPromise = null;   // in-flight Promise 去重
  var _introData = null;       // bible-intro.json
  var _introPromise = null;    // in-flight Promise 去重
  var _outlinesData = null;    // bible-outlines.json
  var _outlinesPromise = null; // in-flight Promise 去重
  var _drawerBackStackClose = null; // 抽屉 backStack 跟踪，防止重复调用泄漏

  // ── 多选模式状态 ──
  var _multiSelectMode = false;
  var _multiSelectedRows = new Set();
  var _multiSelectBarEl = null;
  var _multiSelectBackStackFn = null;

  // ── 版本管理 ──
  var _availableVersions = [];   // 从 bible-versions.json 加载
  var _activeVersions = ['zh-rcv']; // 当前激活版本（默认仅恢复本）
  var PRIMARY_LANGS = { 'zh-rcv': true, 'zh-hant-rcv': true, 'en-darby': true, 'en-kjv': true, 'en-rcv': true, 'ko-rcv': true };
  var _versionDataCache = {};    // lang -> bookIndex -> data
  var _langDisplayOrder = [];     // 语言显示顺序（辅助版本排序）
  var _currentTestament = 'ot'; // 'ot' | 'nt'
  var _currentTab = 'books';    // 'books' | 'favorites' | 'history'
  var _history = [];            // 浏览历史
  var _initDone = false;        // 防止 init() 被多次调用
  var _verseEventsBound = false; // 经文事件委托是否已绑定
  var _renderGen = 0;           // 渲染代数计数器，用于防止竞态条件
  var LOAD_TIMEOUT_MS = 15000;  // 数据加载超时阈值（毫秒）

  // ── Session 级滚动位置记忆（同一次打开内保留各章节位置，关闭后清除）──
  var _scrollSaveTimer = null;
  var _scrollSaveHandler = null;

  function _saveScrollPos(bookIndex, chapter) {
    try {
      sessionStorage.setItem('bible_scroll:' + bookIndex + '/' + chapter, String(window.scrollY || 0));
    } catch(e) {}
  }

  function _getScrollPos(bookIndex, chapter) {
    try {
      return parseInt(sessionStorage.getItem('bible_scroll:' + bookIndex + '/' + chapter) || '0', 10) || 0;
    } catch(e) { return 0; }
  }

  function _setupScrollSave() {
    if (_scrollSaveHandler) { window.removeEventListener('scroll', _scrollSaveHandler); }
    if (_scrollSaveTimer) { clearTimeout(_scrollSaveTimer); _scrollSaveTimer = null; }
    _scrollSaveHandler = function() {
      if (_scrollSaveTimer) clearTimeout(_scrollSaveTimer);
      _scrollSaveTimer = setTimeout(function() {
        _saveScrollPos(_currentBook, _currentChapter);
      }, 300);
    };
    window.addEventListener('scroll', _scrollSaveHandler, {passive: true});
  }

  function _flushScrollSave() {
    if (_scrollSaveTimer) { clearTimeout(_scrollSaveTimer); _scrollSaveTimer = null; }
    if (_currentBook && _currentChapter) _saveScrollPos(_currentBook, _currentChapter);
  }

  function loadHistory() {
    try {
      var raw = localStorage.getItem('bible_history');
      _history = JSON.parse(raw || '[]');
      console.log('[CXBible] loadHistory: raw=' + (raw ? raw.length + 'chars' : 'null') + ' → ' + _history.length + ' entries');
    } catch(e) { _history = []; console.error('[CXBible] loadHistory FAILED:', e); }
  }
  function saveHistory() {
    try { localStorage.setItem('bible_history', JSON.stringify(_history.slice(0, 50))); } catch(e) { console.error('[CXBible] saveHistory FAILED:', e); }
  }

  // ── 简易 Toast 提示 ──
  function _showBibleToast(msg) {
    var el = document.createElement('div');
    el.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);' +
      'background:rgba(50,50,50,.92);color:#fff;padding:10px 18px;border-radius:22px;' +
      'font-size:14px;z-index:99999;opacity:0;transition:opacity .3s;pointer-events:none;' +
      'white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.18)';
    el.textContent = msg;
    document.body.appendChild(el);
    void el.offsetWidth;
    el.style.opacity = '1';
    setTimeout(function() {
      el.style.opacity = '0';
      setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 300);
    }, 2000);
  }

  function addHistory(bookIndex, chapter) {
    var entry = { bookIndex: bookIndex, chapter: chapter, time: Date.now() };
    _history = _history.filter(function(h) {
      return !(h.bookIndex === bookIndex && h.chapter === chapter);
    });
    _history.unshift(entry);
    if (_history.length > 50) _history = _history.slice(0, 50);
    saveHistory();
    console.log('[CXBible] addHistory → bible/' + bookIndex + '/' + chapter + ' (total=' + _history.length + ')');
  }

  // ── 收藏功能 ──
  function _getFavorites() {
    try {
      return JSON.parse(localStorage.getItem('bible_favorites') || '[]');
    } catch(e) { return []; }
  }
  function _saveFavorites(favs) {
    try { localStorage.setItem('bible_favorites', JSON.stringify(favs)); } catch(e) {}
  }
  function _addFavorite(bookIndex, bookName, chapter, section, sectionFlag, verseText) {
    section = section || 0;
    sectionFlag = sectionFlag || 0;
    verseText = verseText || '';
    var favs = _getFavorites();
    // 避免重复
    for (var i = 0; i < favs.length; i++) {
      if (favs[i].bookIndex === bookIndex && favs[i].chapter === chapter
        && (favs[i].section || 0) === section && (favs[i].sectionFlag || 0) === sectionFlag) return;
    }
    favs.unshift({ bookIndex: bookIndex, bookName: bookName, chapter: chapter, section: section, sectionFlag: sectionFlag, verseText: verseText, time: Date.now() });
    _saveFavorites(favs);
  }
  function _removeFavorite(bookIndex, chapter, section, sectionFlag) {
    section = section || 0;
    sectionFlag = sectionFlag || 0;
    var favs = _getFavorites();
    favs = favs.filter(function(f) {
      return !(f.bookIndex === bookIndex && f.chapter === chapter
        && (f.section || 0) === section && (f.sectionFlag || 0) === sectionFlag);
    });
    _saveFavorites(favs);
  }
  function _isFavorite(bookIndex, chapter, section, sectionFlag) {
    section = section || 0;
    sectionFlag = sectionFlag || 0;
    var favs = _getFavorites();
    for (var i = 0; i < favs.length; i++) {
      if (favs[i].bookIndex === bookIndex && favs[i].chapter === chapter
        && (favs[i].section || 0) === section && (favs[i].sectionFlag || 0) === sectionFlag) return true;
    }
    return false;
  }

  // 更新当前页经节的收藏标记（已收藏的节号加 fav-mark class）
  function _updateFavoriteMarks() {
    var favs = _getFavorites();
    var favSet = {};
    for (var i = 0; i < favs.length; i++) {
      if (favs[i].bookIndex === _currentBook && favs[i].chapter === _currentChapter) {
        favSet[(favs[i].section || 0) + ':' + (favs[i].sectionFlag || 0)] = true;
      }
    }
    document.querySelectorAll('.bible-verse').forEach(function(el) {
      var sec = parseInt(el.dataset.section, 10) || 0;
      var fl = parseInt(el.dataset.flag, 10) || 0;
      var numEl = el.querySelector('.verse-num');
      if (numEl) {
        if (favSet[sec + ':' + fl]) {
          numEl.classList.add('fav-mark');
        } else {
          numEl.classList.remove('fav-mark');
        }
      }
    });
  }
  function _relativeTime(ts) {
    var now = Date.now();
    var diff = now - ts;
    if (diff < 60000) return _t('time_just_now');
    var minutes = Math.floor(diff / 60000);
    if (minutes < 60) return _tf('time_minutes_ago', {n: minutes});
    var hours = Math.floor(diff / 3600000);
    if (hours < 24) return _tf('time_hours_ago', {n: hours});
    var days = Math.floor(diff / 86400000);
    if (days < 30) return _tf('time_days_ago', {n: days});
    var months = Math.floor(days / 30);
    return _tf('time_months_ago', {n: months});
  }

  // ── 数据加载 ──
  function getRoot() {
    return (window.CX_ROOT || './');
  }

  // Capacitor 原生 App 无 SW，用时间戳参数绕过 WebView HTTP 缓存，
  // 确保冷启动时取到 APK 包内最新文件（与 renderer.js 一致的策略）。
  function _buildFetchUrl(path) {
    var url = getRoot() + path;
    var isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    if (isNative) url += (url.indexOf('?') === -1 ? '?_t=' : '&_t=') + Date.now();
    return url;
  }

  function loadBooksMeta() {
    if (_booksMeta) return Promise.resolve(_booksMeta);
    return fetch(_buildFetchUrl('data/bible-books.json'))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        _booksMeta = data;
        return data;
      })
      .catch(function(err) {
        // P0 修复：离线时若 bible-books.json 不在 SW 缓存中（SW 更新清空旧缓存空窗期），
        // fetch reject 会导致 Promise.all → catch → "加载失败"错误页。
        // 兜底返回空数组，让 getBookMeta 返回空 meta，renderBibleView 走 "暂无经文" 而非崩溃。
        console.warn('[CXBible] 书卷元数据加载失败:', err);
        return [];
      });
  }

  // ── 版本元数据加载 ──
  function loadVersionsMeta() {
    if (_availableVersions.length) {
      // 已被其它模块先加载：仍需恢复激活列表（否则激活版本会停留在默认值）
      _restoreActiveVersions();
      return Promise.resolve(_availableVersions);
    }
    return fetch(_buildFetchUrl('data/bible-versions.json'))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        _availableVersions = data || [];
        _restoreActiveVersions();
        return _availableVersions;
      })
      .catch(function(err) {
        console.warn('[CXBible] 版本元数据加载失败:', err);
        return [];
      });
  }

  // 从 localStorage 恢复激活版本（过滤失效版本），并让主语言与首位对齐
  function _restoreActiveVersions() {
    try {
      var saved = JSON.parse(localStorage.getItem('bible_active_versions') || '');
      if (Array.isArray(saved) && saved.length) _activeVersions = saved.slice();
    } catch(e) {}
    // 过滤掉已不存在的版本（如已下架的译本），避免请求缺失数据
    if (_availableVersions.length) {
      _activeVersions = _activeVersions.filter(function(lang) {
        for (var vi = 0; vi < _availableVersions.length; vi++) {
          if (_availableVersions[vi].lang === lang) return true;
        }
        return false;
      });
    }
    // 确保至少保留一个版本（繁体恢复本已是完整数据，允许只显示繁体）
    if (!_activeVersions.length) _activeVersions = ['zh-rcv'];
    // he-orig / he-el 依赖 KJV，若 KJV 不在激活列表则移除
    if (_activeVersions.indexOf('en-kjv') === -1) {
      _activeVersions = _activeVersions.filter(function(lang) {
        return lang !== 'he-orig' && lang !== 'he-el';
      });
    }
    if (!_activeVersions.length) _activeVersions = ['zh-rcv'];
    // 主语言（简体/繁体）与首位不一致时以主语言为准置顶；
    // 首位是其它语言（如英文）时不干预，避免覆盖用户对正文主版本的选择
    var topLang = _activeVersions[0];
    var primary = getPrimaryLang();
    if ((topLang === 'zh-rcv' || topLang === 'zh-hant-rcv') && topLang !== primary) {
      var pi = _activeVersions.indexOf(primary);
      if (pi > 0) {
        _activeVersions.splice(pi, 1);
        _activeVersions.unshift(primary);
      }
    }
    _syncLangOrder();
    saveActiveVersions();
    _onPrimaryOrderChanged(true);
  }

  // 显示顺序以激活列表为唯一来源（第 1 位即正文主版本）
  function _syncLangOrder() {
    _langDisplayOrder = _activeVersions.slice();
    saveLangDisplayOrder();
  }

  function saveActiveVersions() {
    try { localStorage.setItem('bible_active_versions', JSON.stringify(_activeVersions)); } catch(e) {}
  }

  function saveLangDisplayOrder() {
    try {
      localStorage.setItem('bible_lang_display_order', JSON.stringify(_langDisplayOrder));
    } catch(e) {}
  }

  // 设置主语言（决定每日读经、书卷简介/主题/纲目的语言）
  // silent=true 时不派发事件（用于初始化阶段）
  function _setPrimaryLang(lang, silent) {
    try { localStorage.setItem('bible_primary_lang', lang); } catch(e) {}
    // 清空主语言相关的元数据缓存，按新主语言重新加载
    _topicsData = _introData = _outlinesData = null;
    _topicsPromise = _introPromise = _outlinesPromise = null;
    if (!silent) {
      try {
        window.dispatchEvent(new CustomEvent('cx:primaryLangChanged', { detail: { lang: lang } }));
      } catch(e) {}
    }
  }

  // 首位变化后同步每日读经语言
  function _onPrimaryOrderChanged(silent) {
    var top = _activeVersions[0];
    if (PRIMARY_LANGS[top] !== true) return;
    if (getPrimaryLang() !== top) _setPrimaryLang(top, silent);
  }

  // ── 加载指定版本的书卷数据 ──
  function loadVersionBookData(lang, bookIndex) {
    if (_versionDataCache[lang] && _versionDataCache[lang][bookIndex]) {
      return Promise.resolve(_versionDataCache[lang][bookIndex]);
    }
    var idx = String(bookIndex).padStart(2, '0');
    var dataPath = 'data/bible/' + lang + '/' + idx + '.json';
    return fetch(_buildFetchUrl(dataPath))
      .then(function(r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .catch(function(err) {
        // APK 端未内置该版本（本地 assets 无数据）→ 经语言包模块从远程节点拉取
        // （PWA 端同源服务器即远程，此 fallback 一般不会触发）
        if (window.CXLanguagePack && window.CXLanguagePack.fetchShard) {
          return window.CXLanguagePack.fetchShard(dataPath).then(function(r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          });
        }
        throw err;
      })
      .then(function(data) {
        if (!_versionDataCache[lang]) _versionDataCache[lang] = {};
        _versionDataCache[lang][bookIndex] = data;
        return data;
      })
      .catch(function(err) {
        console.warn('[CXBible] 版本数据加载失败 (' + lang + '/' + bookIndex + '):', err);
        return { book_index: bookIndex, chapters: [] };
      });
  }

  function loadBookData(bookIndex) {
    // 主版本（CG 恢复本，含注解/串珠）
    var mainPromise = _bookDataCache[bookIndex]
      ? Promise.resolve(_bookDataCache[bookIndex])
      : fetch(_buildFetchUrl('data/bible/' + String(bookIndex).padStart(2, '0') + '.json'))
          .then(function(r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          })
          .then(function(data) {
            _bookDataCache[bookIndex] = data;
            return data;
          })
          .catch(function(err) {
            console.warn('[CXBible] 书卷数据加载失败 (' + bookIndex + '):', err);
            return { book_index: bookIndex, book_name: '', book_acronym: '', chapters: [] };
          });

    // 非 zh-rcv 激活版本并行加载
    var secondaryPromises = [];
    for (var i = 0; i < _activeVersions.length; i++) {
      var lang = _activeVersions[i];
      if (lang === 'zh-rcv') continue;
      secondaryPromises.push(loadVersionBookData(lang, bookIndex));
    }

    if (secondaryPromises.length === 0) return mainPromise;

    // 所有版本并行 fetch
    var allPromises = [mainPromise].concat(secondaryPromises);
    return Promise.all(allPromises).then(function(results) {
      return results[0]; // 返回主版本数据
    });
  }

  // ── 主语言（与读经计划页共用同一 localStorage 键） ──
  // 主语言决定：正文页页头书介/主题/纲目语言；每日读经全部内容语言。
  // 默认 zh-rcv；设置面板「主语言」单选可切换。
  function getPrimaryLang() {
    try {
      var saved = localStorage.getItem('bible_primary_lang');
      if (PRIMARY_LANGS[saved] === true) return saved;
    } catch (e) {}
    return 'zh-rcv';
  }
  function _primaryDataFile(base) {
    var lang = getPrimaryLang();
    // 英文、韩文译本没有独立书介/主题/纲目，保持使用简体元数据。
    return 'data/' + (lang === 'zh-hant-rcv' ? base.replace('.json', '-hant.json') : base);
  }

  // ── 元数据懒加载 ──
  function loadBibleTopics() {
    if (_topicsData) return Promise.resolve(_topicsData);
    if (_topicsPromise) return _topicsPromise;
    _topicsPromise = fetch(_buildFetchUrl(_primaryDataFile('bible-topics.json')))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        _topicsData = data;
        _topicsPromise = null;
        return data;
      })
      .catch(function(err) {
        console.warn('[CXBible] 主题数据加载失败:', err);
        _topicsPromise = null;
        return {};
      });
    return _topicsPromise;
  }

  function loadBibleIntro() {
    if (_introData) return Promise.resolve(_introData);
    if (_introPromise) return _introPromise;
    _introPromise = fetch(_buildFetchUrl(_primaryDataFile('bible-intro.json')))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        _introData = data;
        _introPromise = null;
        return data;
      })
      .catch(function(err) {
        console.warn('[CXBible] 书介数据加载失败:', err);
        _introPromise = null;
        return {};
      });
    return _introPromise;
  }

  function loadBibleOutlines() {
    if (_outlinesData) return Promise.resolve(_outlinesData);
    if (_outlinesPromise) return _outlinesPromise;
    _outlinesPromise = fetch(_buildFetchUrl(_primaryDataFile('bible-outlines.json')))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        _outlinesData = data;
        _outlinesPromise = null;
        return data;
      })
      .catch(function(err) {
        console.warn('[CXBible] 纲目数据加载失败:', err);
        _outlinesPromise = null;
        return {};
      });
    return _outlinesPromise;
  }


  // ── 辅助 ──
  function esc(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function getBookMeta(bookIndex) {
    if (!_booksMeta) return { acronym: '', name: '' };
    for (var i = 0; i < _booksMeta.length; i++) {
      if (_booksMeta[i].index === bookIndex) return _booksMeta[i];
    }
    return { acronym: '', name: '' };
  }

  // ── 渲染经文文本（处理 {N} 和 [a] 标记）──
  function renderVerseText(content, bookAcronym, chapter, section, flag) {
    var text = esc(content);
    var verseKey = bookAcronym + chapter + ':' + section;
    if (flag === 1) verseKey += '上';
    else if (flag === 2) verseKey += '下';
    else if (flag === 3) verseKey += '中';

    // {N} → 注解上标
    text = text.replace(/\{(\d+)\}/g, function(_, n) {
      return '<sup class="fn-ref" data-vkey="' + esc(verseKey) + '" data-fn="' + n + '">' + n + '</sup>';
    });
    // [a] → 串珠上标
    text = text.replace(/\[([a-z]+)\]/g, function(_, lr) {
      return '<sup class="xref-ref" data-vkey="' + esc(verseKey) + '" data-xr="' + lr + '">' + lr + '</sup>';
    });
    return text;
  }

  // ══════════════════════════════════════════════════════════
  //  书卷/章节导航（双栏布局）— 共享渲染函数，供抽屉使用
  // ══════════════════════════════════════════════════════════

  function _renderBookNavContent(books) {
    if (_currentTab === 'history') {
      return _renderHistoryTab();
    }
    if (_currentTab === 'favorites') {
      return _renderFavoritesTab();
    }

    // 全部66卷连续渲染（OT 1-39 + NT 40-66），不分栏、无分割标题
    var html = '<div class="book-list" id="bookListCol">';
    books.forEach(function(b) {
      var isActive = _currentBook === b.index;
      html += '<div class="book-list-item' + (isActive ? ' active' : '') + '" data-book="' + b.index + '">';
      html += '<span class="book-index">' + b.index + '</span>';
      html += '<span class="book-name">' + esc(b.name) + '</span>';
      html += '</div>';
    });
    html += '</div>';

    // 右侧章节列表
    html += '<div class="chapter-list" id="chapterListCol">';
    if (_currentBook) {
      html += _renderChapterList(_currentBook);
    } else if (books.length > 0) {
      html += _renderChapterList(books[0].index);
    }
    html += '</div>';

    return html;
  }

  function _renderChapterList(bookIndex) {
    var cached = _bookDataCache[bookIndex];
    var chapterCount = 0;
    if (cached && cached.chapters) {
      chapterCount = cached.chapters.length;
    } else {
      // 常见章节数（默认值，加载数据后会更新）
      var defaultChapters = {
        1:50,2:40,3:27,4:36,5:34,6:24,7:21,8:4,9:31,10:24,11:22,12:25,13:29,14:36,
        15:10,16:13,17:10,18:42,19:150,20:31,21:12,22:8,23:66,24:52,25:5,26:48,27:12,
        28:14,29:3,30:9,31:1,32:2,33:20,34:16,35:7,36:14,37:2,38:28,39:4,
        40:28,41:16,42:24,43:21,44:28,45:16,46:16,47:13,48:14,49:10,50:16,51:4,
        52:5,53:5,54:6,55:3,56:14,57:1,58:13,59:5,60:5,61:5,62:5,63:1,64:1,65:1,66:22
      };
      chapterCount = defaultChapters[bookIndex] || 10;
    }

    var html = '';
    for (var i = 1; i <= chapterCount; i++) {
      // 当前阅读章节高亮（仅该书卷正是当前书卷时）
      var isCurCh = (bookIndex === _currentBook && i === _currentChapter);
      html += '<div class="chapter-list-item' + (isCurCh ? ' active' : '') + '" data-book="' + bookIndex + '" data-chapter="' + i + '">';
      html += _tf('chapter_n', {n: i});
      html += '</div>';
    }
    return html;
  }

  function _renderHistoryTab() {
    if (!_history.length) {
      return '<div style="padding:40px 20px;text-align:center;color:var(--text-muted,#999);width:100%">' + esc(_t('no_history')) + '</div>';
    }
    var html = '<div style="width:100%;overflow-y:auto;-webkit-overflow-scrolling:touch">';
    _history.forEach(function(h) {
      var meta = getBookMeta(h.bookIndex);
      html += '<div class="chapter-list-item" data-book="' + h.bookIndex + '" data-chapter="' + h.chapter + '">';
      html += esc(meta.name || '') + ' ' + _tf('chapter_n', {n: h.chapter});
      html += '</div>';
    });
    html += '</div>';
    return html;
  }

  function _renderFavoritesTab() {
    var favs = _getFavorites();
    if (!favs.length) {
      return '<div style="padding:40px 20px;text-align:center;color:var(--text-muted,#999);width:100%">'
        + '<div style="font-size:32px;margin-bottom:12px">⭐</div>'
        + '<div>' + esc(_t('no_favorites')) + '</div>'
        + '<div style="margin-top:8px;font-size:14px">' + esc(_t('fav_hint')) + '</div>'
        + '</div>';
    }
    var html = '<div style="width:100%;overflow-y:auto;-webkit-overflow-scrolling:touch">';
    favs.forEach(function(f) {
      var meta = getBookMeta(f.bookIndex);
      var name = f.bookName || meta.name || _t('tab_books') + f.bookIndex;
      var sec = f.section || 0;
      // 构建标签和引用文本
      var refText = '';
      if (sec > 0) {
        // 经节级收藏
        var flagLabel = '';
        if (f.sectionFlag === 1) flagLabel = '上';
        else if (f.sectionFlag === 2) flagLabel = '下';
        refText = esc(name) + ' ' + f.chapter + ':' + sec + flagLabel;
      } else {
        // 旧版章级收藏
        refText = esc(name) + ' ' + _tf('chapter_n', {n: f.chapter});
      }
      html += '<div class="chapter-list-item fav-list-item" data-book="' + f.bookIndex + '" data-chapter="' + f.chapter + '" data-section="' + sec + '" data-flag="' + (f.sectionFlag || 0) + '" style="display:flex;justify-content:space-between;align-items:center;padding:10px 13px;position:relative;overflow:hidden">';
      html += '<div style="flex:1;min-width:0;overflow:hidden">';
      html += '<div style="font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + refText + '</div>';
      if (sec > 0 && f.verseText) {
        html += '<div style="font-size:12px;color:var(--text-muted,#999);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(f.verseText.slice(0, 60)) + '</div>';
      }
      html += '</div>';
      html += '<span style="font-size:12px;color:var(--text-muted,#999);white-space:nowrap;margin-left:8px;flex-shrink:0">' + _relativeTime(f.time) + '</span>';
      // 删除按钮（始终显示，更可靠）
      html += '<button class="fav-delete-btn" data-book="' + f.bookIndex + '" data-chapter="' + f.chapter + '" data-section="' + sec + '" data-flag="' + (f.sectionFlag || 0) + '">' + esc(_t('delete')) + '</button>';
      html += '</div>';
    });
    html += '</div>';
    return html;
  }

  // ══════════════════════════════════════════════════════════
  //  书卷导航抽屉（左侧滑入）
  // ══════════════════════════════════════════════════════════
  function _showBookDrawer() {
    // 移除已有抽屉
    var existing = document.querySelector('.bible-drawer-overlay');
    if (existing) {
      existing.parentNode.removeChild(existing);
      if (_drawerBackStackClose && window.CX && window.CX.backStack) {
        if (typeof window.CX.backStack.remove === 'function') {
            window.CX.backStack.remove(_drawerBackStackClose);
        } else if (typeof window.CX.backStack.pop === 'function') {
            window.CX.backStack.pop();
        }
      }
      _drawerBackStackClose = null;
    }

    loadBooksMeta().then(function(books) {
      var overlay = document.createElement('div');
      overlay.className = 'bible-drawer-overlay';

      var drawer = document.createElement('div');
      drawer.className = 'bible-drawer';

      // 头部
      var header = document.createElement('div');
      header.className = 'bible-drawer-header';
      header.innerHTML = '<span>' + esc(_t('tab_books')) + '</span><button class="bible-drawer-close">&times;</button>';
      drawer.appendChild(header);

      // 搜索栏
      var searchWrap = document.createElement('div');
      searchWrap.className = 'bible-drawer-search';
      searchWrap.innerHTML = '<input type="text" class="book-nav-search" id="drawerSearchInput" placeholder="' + esc(_t('search_placeholder')) + '" />';
      drawer.appendChild(searchWrap);

      // 标签页（书卷/收藏/历史）
      var tabs = document.createElement('div');
      tabs.className = 'book-nav-tabs';
      tabs.innerHTML = '<button class="book-nav-tab' + (_currentTab === 'books' ? ' active' : '') + '" data-tab="books">' + esc(_t('tab_books')) + '</button>'
        + '<button class="book-nav-tab' + (_currentTab === 'favorites' ? ' active' : '') + '" data-tab="favorites">' + esc(_t('tab_favorites')) + '</button>'
        + '<button class="book-nav-tab' + (_currentTab === 'history' ? ' active' : '') + '" data-tab="history">' + esc(_t('tab_history')) + '</button>';
      drawer.appendChild(tabs);

      // 主体（书卷列表 + 章节列表）
      var body = document.createElement('div');
      body.className = 'bible-drawer-body';
      body.id = 'drawerNavBody';
      body.innerHTML = _renderBookNavContent(books);
      drawer.appendChild(body);

      // 旧约/新约标签（打开时按当前书卷推导约别，保证 tab 初始高亮正确）
      if (_currentBook) {
        _currentTestament = _currentBook >= OT_END + 1 ? 'nt' : 'ot';
      }
      var testamentTabs = document.createElement('div');
      testamentTabs.className = 'testament-tabs';
      testamentTabs.innerHTML = '<button class="testament-tab' + (_currentTestament === 'ot' ? ' active' : '') + '" data-testament="ot">' + esc(_t('old_testament')) + '</button>'
        + '<button class="testament-tab' + (_currentTestament === 'nt' ? ' active' : '') + '" data-testament="nt">' + esc(_t('new_testament')) + '</button>';
      drawer.appendChild(testamentTabs);

      overlay.appendChild(drawer);
      document.body.appendChild(overlay);

      // 动画打开 + 滚动定位（需等 DOM 挂载后 offsetTop 才有效）
      requestAnimationFrame(function() {
        overlay.classList.add('open');
        _scrollToCurrentBook();
      });

      // 关闭函数
      var _lockCleanup = null;
      var _backStackPushed = false;
      function closeDrawer() {
        overlay.classList.remove('open');
        if (_lockCleanup) { _lockCleanup(); _lockCleanup = null; }
        setTimeout(function() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        if (_backStackPushed && window.CX && window.CX.backStack) {
          // 使用 remove() 代替 pop()：避免 history.back() 异步触发 popstate，
          // 与后续操作（如 CXSearch.open() → pushState）竞态导致 backStack 状态混乱
          if (_drawerBackStackClose && typeof window.CX.backStack.remove === 'function') {
            window.CX.backStack.remove(_drawerBackStackClose);
          } else if (typeof window.CX.backStack.pop === 'function') {
            window.CX.backStack.pop();
          }
        }
        _backStackPushed = false;
        _drawerBackStackClose = null;
      }

      // 防滚动穿透 + 触摸遮罩关闭（直接调用 closeDrawer，不走 history.back，防止触发页面级回退）
      if (window.CX && window.CX.lockOverlayScroll) {
        _lockCleanup = window.CX.lockOverlayScroll(overlay, closeDrawer);
      }
      // 桌面端：点击遮罩空白关闭；移动端：阻止合成 click 误触底层按钮
      overlay.addEventListener('touchend', function(e) {
        if (e.target === overlay) { e.preventDefault(); e.stopPropagation(); closeDrawer(); }
      }, { passive: false });
      overlay.addEventListener('click', function(e) {
        if (e.target === overlay) { e.preventDefault(); e.stopPropagation(); closeDrawer(); }
      });

      // 注册到返回栈（Android 返回键支持）
      // 注意：popstate 调度器在调用回调前已弹出栈条目，所以回调内不能再调 backStack.pop()
      // 用包装函数先清除 _backStackPushed 标志，再调 closeDrawer，防止双重 pop
      if (window.CX && window.CX.backStack && typeof window.CX.backStack.push === 'function') {
        var _backStackFn = function() {
          _backStackPushed = false;
          _drawerBackStackClose = null;
          closeDrawer();
        };
        window.CX.backStack.push(_backStackFn);
        _drawerBackStackClose = _backStackFn;
        _backStackPushed = true;
      }

      // 关闭按钮
      var closeBtn = drawer.querySelector('.bible-drawer-close');
      if (closeBtn) closeBtn.addEventListener('click', closeDrawer);

      // 标签页切换
      tabs.addEventListener('click', function(e) {
        var tab = e.target.closest ? e.target.closest('.book-nav-tab') : null;
        if (!tab) return;
        var tabName = tab.dataset.tab;
        if (tabName) {
          var searchInput = overlay.querySelector('#drawerSearchInput');
          if (searchInput) searchInput.value = '';
          _currentTab = tabName;
          tabs.querySelectorAll('.book-nav-tab').forEach(function(t) { t.classList.remove('active'); });
          tab.classList.add('active');
          body.innerHTML = _renderBookNavContent(books);
          _scrollToCurrentBook();
        }
      });

      // 旧约/新约标签：滚动定位（不重新渲染列表）
      testamentTabs.addEventListener('click', function(e) {
        var tab = e.target.closest ? e.target.closest('.testament-tab') : null;
        if (!tab) return;
        _currentTestament = tab.dataset.testament;
        testamentTabs.querySelectorAll('.testament-tab').forEach(function(t) { t.classList.remove('active'); });
        tab.classList.add('active');
        _scrollToTestament();
      });

      // 滚动定位（当前书卷优先）：抽屉打开、书卷标签页切换时调用
      function _scrollToCurrentBook() {
        var col = body.querySelector('#bookListCol');
        if (!col) return;
        // 优先：定位到当前正在阅读的书卷（在视口上方稍留余量）
        if (_currentBook) {
          var curEl = col.querySelector('.book-list-item[data-book="' + _currentBook + '"]');
          if (curEl) {
            col.scrollTop = curEl.offsetTop - 8;
            _scrollChapterListIntoView();
            return;
          }
        }
        // 回退：无当前书卷时按约别滚动
        _scrollToTestament();
      }

      // 滚动到当前约的位置（通过第40卷书元素定位）：约别 tab 点击时调用
      function _scrollToTestament() {
        var col = body.querySelector('#bookListCol');
        if (!col) return;
        if (_currentTestament === 'nt') {
          var firstNtBook = col.querySelector('.book-list-item[data-book="40"]');
          if (firstNtBook) {
            col.scrollTop = firstNtBook.offsetTop - 8;
          }
        } else {
          col.scrollTop = 0;
        }
      }

      // 章节列表滚动到当前阅读章节（若有）
      function _scrollChapterListIntoView() {
        var col = body.querySelector('.chapter-list');
        if (!col || !_currentChapter) return;
        var curCh = col.querySelector('.chapter-list-item[data-book="' + _currentBook + '"][data-chapter="' + _currentChapter + '"]');
        if (!curCh) return;
        // 用矩形相对差值计算（不受 offsetParent 的 position 上下文影响）
        var delta = curCh.getBoundingClientRect().top - col.getBoundingClientRect().top;
        col.scrollTop += delta - 8;
      }

      // 书卷/章节点击（事件委托）
      body.addEventListener('click', function(e) {
        var t = e.target;

        // 书卷点击 → 展开章节列表
        var bookEl = t.closest ? t.closest('.book-list-item') : null;
        if (!bookEl && t.classList && t.classList.contains('book-list-item')) bookEl = t;
        if (bookEl && bookEl.dataset && bookEl.dataset.book) {
          var bookIdx = parseInt(bookEl.dataset.book);
          var chapterCol = body.querySelector('.chapter-list');
          if (chapterCol) {
            chapterCol.innerHTML = _renderChapterList(bookIdx);
            // 点回当前书卷时，章节列表定位到当前阅读章节
            if (bookIdx === _currentBook) {
              chapterCol.scrollTop = 0;
              _scrollChapterListIntoView();
            }
          }
          // 高亮选中的书卷
          body.querySelectorAll('.book-list-item').forEach(function(el) { el.classList.remove('active'); });
          bookEl.classList.add('active');
          return;
        }

        // 章节点击 → 先清理抽屉返回栈，再导航
        var chapterEl = t.closest ? t.closest('.chapter-list-item') : null;
        if (!chapterEl && t.classList && t.classList.contains('chapter-list-item')) chapterEl = t;
        if (chapterEl && chapterEl.dataset) {
          // 忽略收藏项的删除按钮点击
          if (t.closest && t.closest('.fav-delete-btn')) {
            var delBtn = t.closest('.fav-delete-btn');
            var dBIdx = parseInt(delBtn.dataset.book);
            var dChIdx = parseInt(delBtn.dataset.chapter);
            var dSec = parseInt(delBtn.dataset.section) || 0;
            var dFlag = parseInt(delBtn.dataset.flag) || 0;
            _removeFavorite(dBIdx, dChIdx, dSec, dFlag);
            body.innerHTML = _renderBookNavContent(books);
            return;
          }

          var bIdx = parseInt(chapterEl.dataset.book);
          var chIdx = parseInt(chapterEl.dataset.chapter);
          if (bIdx && chIdx) {
            closeDrawer();
            if (window.CXRouter) {
              window.CXRouter.navigate('bible/' + bIdx + '/' + chIdx);
            }
            // 经节级收藏：设置滚动定位
            var favSec = parseInt(chapterEl.dataset.section) || 0;
            if (favSec > 0 && window.CXBible) {
              window.CXBible.pendingScrollSection = String(favSec);
            }
          }
          return;
        }
      });

      // 搜索输入：点击打开全局搜索弹窗（先关闭书卷抽屉）
      var searchInput = drawer.querySelector('#drawerSearchInput');
      if (searchInput) {
        searchInput.addEventListener('click', function() {
          closeDrawer();
          if (window.CXSearch && window.CXSearch.open) window.CXSearch.open();
        });
      }

      // 书卷列表滚动 → 联动底部约别 tab 高亮
      // scroll 不冒泡，用捕获阶段委托挂 body 元素（tab 切换重渲染 innerHTML 后仍有效）
      function _syncTestamentTabOnScroll() {
        var col = body.querySelector('#bookListCol');
        if (!col) return; // 收藏/历史标签页无书卷列表
        var ntFirst = col.querySelector('.book-list-item[data-book="40"]'); // 第40卷（马太福音）
        if (!ntFirst) return;
        var colRect = col.getBoundingClientRect();
        var ntRect = ntFirst.getBoundingClientRect();
        // 第40卷顶部已滚到视口上沿之上 → 可见区全为新约
        if (ntRect.top <= colRect.top) {
          _setTestamentTab('nt');
        // 第40卷整体仍在视口下方 → 可见区全为旧约
        } else if (ntRect.bottom > colRect.bottom) {
          _setTestamentTab('ot');
        }
        // 否则新旧约分界正在视口内（混合区），保持当前高亮不变
      }

      function _setTestamentTab(val) {
        if (_currentTestament === val) return;
        _currentTestament = val;
        testamentTabs.querySelectorAll('.testament-tab').forEach(function(t) {
          t.classList.toggle('active', t.dataset.testament === val);
        });
      }

      body.addEventListener('scroll', _syncTestamentTabOnScroll, true);
    });
  }

  // ══════════════════════════════════════════════════════════
  //  朗读控制栏（圣经视图专用）
  // ══════════════════════════════════════════════════════════
  // 朗读控制已重构为弹窗模式（#speechDialog），不再需要隐藏内联栏
  function _hideBibleSpeechBar() {
    // no-op: 弹窗由 speech.js 内部管理显示/隐藏
  }

  function _initBibleSpeech(meta, chapter) {
    // 朗读控件已统一在 #speechDialog 弹窗中（index.html），无需动态注入
    // 初始化 CXSpeech，朗读当前章节经文
    if (window.CXSpeech && window.CXSpeech.init) {
      var title = (meta.name || '') + ' ' + chapter;
      window.CXSpeech.init({
        getElements: function() {
          var segs = [];
          // 左右预载页也包含经文和书介，只从当前页取稿。
          var root = document.querySelector('.swipe-slider .center-page') || document.querySelector('.bible-reading') || document;
          // 标题
          var title = root.querySelector('.bible-title');
          if (title && title.textContent.trim()) segs.push({el: title});
          // 元数据区（著者、著时等）
          var metaItems = root.querySelectorAll('.bible-metadata-item');
          for (var i = 0; i < metaItems.length; i++) {
            if (metaItems[i].textContent.trim()) segs.push({el: metaItems[i]});
          }
          // 主题摘要
          var theme = root.querySelector('.bible-theme-text');
          if (theme && theme.textContent.trim()) segs.push({el: theme});
          // 纲目
          var outlines = root.querySelectorAll('.bible-outline-item');
          for (var i = 0; i < outlines.length; i++) {
            if (outlines[i].textContent.trim()) segs.push({el: outlines[i]});
          }
          // 经文正文
          var verses = root.querySelectorAll('.bible-verse');
          for (var i = 0; i < verses.length; i++) {
            if (verses[i].textContent.trim()) segs.push({el: verses[i]});
          }
          return segs;
        },
        title: title,
        // 仅作中文书介和无译本标记时的回退。播放时从实际经文的 primary 行取语种。
        lang: window.CXBible && window.CXBible.getPrimaryLang && window.CXBible.getPrimaryLang() === 'zh-hant-rcv' ? 'zh-TW' : 'zh-CN'
      });
    }
  }

  // ── 搜索跳转高亮：闪烁目标经节 + 高亮关键词 ──
  var _flashTimer = null;
  /**
   * 在目标经节上高亮搜索关键词（mark.cx-search-hl），并给经节加脉冲闪烁（.cx-search-target）。
   * 3 秒后自动清除高亮标记，恢复原文。
   * @param {Element} verseEl  目标 .bible-verse 元素
   * @param {string}  query    搜索关键词原词
   */
  function _flashSearchTarget(verseEl, query) {
    if (!verseEl) return;
    // 先清除残留的旧高亮
    _unflashSearchTarget();

    var terms = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
    var langEls = verseEl.querySelectorAll('.bible-verse-lang.primary');
    if (!langEls.length) langEls = verseEl.querySelectorAll('.bible-verse-lang');

    var wrappedNodes = []; // 记录被包裹的 mark 元素，用于稍后 unwrap

    if (terms.length) {
      langEls.forEach(function(langEl) {
        _wrapKeywordsInElement(langEl, terms, wrappedNodes);
      });
    }

    // 添加脉冲闪烁类（CSS 动画 3 次后自动停止）
    verseEl.classList.add('cx-search-target');

    // 3 秒后清除高亮和闪烁
    _flashTimer = setTimeout(function() {
      _unflashSearchTarget();
    }, 3000);
  }

  function _unflashSearchTarget() {
    if (_flashTimer) { clearTimeout(_flashTimer); _flashTimer = null; }
    // 清除闪烁类
    var flashed = document.querySelectorAll('.bible-verse.cx-search-target');
    flashed.forEach(function(el) { el.classList.remove('cx-search-target'); });
    // unwrap 所有 mark.cx-search-hl
    var marks = document.querySelectorAll('mark.cx-search-hl');
    marks.forEach(function(mark) {
      var parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize(); // 合并相邻文本节点
    });
  }

  /**
   * 在元素内递归遍历文本节点，将匹配 terms 的文字用 <mark class="cx-search-hl"> 包裹。
   * @param {Element} root      要搜索的 DOM 根元素
   * @param {Array}   terms      小写关键词数组
   * @param {Array}   wrapped    记录被包裹的 mark 元素（输出参数）
   */
  function _wrapKeywordsInElement(root, terms, wrapped) {
    var skipTags = ['SCRIPT', 'STYLE', 'SUP', 'MARK'];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        var pn = node.parentNode;
        if (!pn) return NodeFilter.FILTER_REJECT;
        if (skipTags.indexOf(pn.nodeName) !== -1) return NodeFilter.FILTER_REJECT;
        if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    var nodes = [];
    var n;
    while ((n = walker.nextNode())) nodes.push(n);

    nodes.forEach(function(textNode) {
      var text = textNode.textContent;
      var lc = text.toLowerCase();
      var positions = []; // {start, end, term}

      // 找出所有匹配位置（取最长匹配优先）
      for (var ci = 0; ci < text.length; ci++) {
        var matched = false;
        // 按词长度降序，优先长词匹配
        var sortedTerms = terms.slice().sort(function(a, b) { return b.length - a.length; });
        for (var ti = 0; ti < sortedTerms.length; ti++) {
          var term = sortedTerms[ti];
          if (term && lc.substr(ci, term.length) === term) {
            positions.push({ start: ci, end: ci + term.length });
            ci += term.length - 1; // 跳过已匹配部分
            matched = true;
            break;
          }
        }
      }

      if (!positions.length) return;

      // 从后往前替换，避免 offset 偏移
      var frag = document.createDocumentFragment();
      var lastEnd = text.length;
      for (var pi = positions.length - 1; pi >= 0; pi--) {
        var p = positions[pi];
        // 后缀文本
        if (p.end < lastEnd) {
          frag.insertBefore(document.createTextNode(text.slice(p.end, lastEnd)), frag.firstChild);
        }
        // mark
        var mark = document.createElement('mark');
        mark.className = 'cx-search-hl';
        mark.textContent = text.slice(p.start, p.end);
        frag.insertBefore(mark, frag.firstChild);
        wrapped.push(mark);
        lastEnd = p.start;
      }
      if (lastEnd > 0) {
        frag.insertBefore(document.createTextNode(text.slice(0, lastEnd)), frag.firstChild);
      }
      textNode.parentNode.replaceChild(frag, textNode);
    });
  }

  // ── 构建章节内容 HTML（从缓存读取，用于动画预渲染） ──
  function _buildChapterInnerHtml(bookIndex, chapter) {
    var bookData = _bookDataCache[bookIndex];
    if (!bookData) return null;
    var chapterData = _findChapterData(bookData, chapter);
    var meta = getBookMeta(bookIndex);
    if (!meta) return null;

    var html = '<div class="bible-reading">';
    // 章节栏已改为 fixed 定位，不在此处渲染

    if (!chapterData || !chapterData.verses || !chapterData.verses.length) {
      html += '<div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('no_scripture')) + '</div>';
      html += '</div>';
      return html;
    }

    if (chapter === 1) {
      var headerHtml = '';
      if (_toggles.showIntro && _introData) headerHtml += _renderMetadata(bookData, chapterData, bookIndex);
      if (_toggles.showTheme && _topicsData) headerHtml += _renderThemeText(chapterData, bookIndex);
      if (headerHtml) {
        html += '<div class="bible-header-section">' + headerHtml + '</div>';
      }
    }

    html += _renderVerses(chapterData, meta.acronym, chapter, bookIndex);
    html += '</div>';
    return html;
  }

  // ── 预缓存相邻章节数据并预渲染 HTML ──
  function _precachAdjacentChapters() {
    if (!_currentBook || !_currentChapter) return;

    var targets = [];

    // 上一章
    var prevBook = _currentBook, prevCh = _currentChapter - 1;
    if (prevCh < 1) {
      if (prevBook > 1) { prevBook--; prevCh = _getChapterCount(prevBook); }
    }
    if (prevCh >= 1) {
      if (!_bookDataCache[prevBook]) loadBookData(prevBook);
      targets.push({book: prevBook, chapter: prevCh});
    }

    // 下一章
    var nextBook = _currentBook, nextCh = _currentChapter + 1;
    var totalCh = _getChapterCount(nextBook);
    if (nextCh > totalCh) {
      if (nextBook < 66) { nextBook++; nextCh = 1; }
    }
    if (nextCh <= _getChapterCount(nextBook)) {
      if (!_bookDataCache[nextBook]) loadBookData(nextBook);
      targets.push({book: nextBook, chapter: nextCh});
    }

    // 先清理旧缓存（仅保留相邻章节）
    var keep = {};
    targets.forEach(function(t) {
      keep[t.book + ':' + t.chapter] = true;
    });
    Object.keys(_preRenderedHtml).forEach(function(bookKey) {
      var chapters = _preRenderedHtml[bookKey];
      Object.keys(chapters).forEach(function(chKey) {
        if (!keep[bookKey + ':' + chKey]) {
          delete chapters[chKey];
        }
      });
      if (Object.keys(chapters).length === 0) {
        delete _preRenderedHtml[bookKey];
      }
    });

    // Promise-based：等待所有 loadBookData 完成后再预渲染
    var loadPromises = targets.map(function(t) {
      if (!_bookDataCache[t.book]) {
        return loadBookData(t.book).then(function() {
          return t;
        });
      }
      return Promise.resolve(t);
    });

    Promise.all(loadPromises).then(function(loadedTargets) {
      loadedTargets.forEach(function(t) {
        if (!t) return;
        try {
          var html = _buildChapterInnerHtml(t.book, t.chapter);
          if (html) {
            if (!_preRenderedHtml[t.book]) _preRenderedHtml[t.book] = {};
            _preRenderedHtml[t.book][t.chapter] = html;
            // 预加载完成后，若滑动容器已存在且对应侧页尚为空，立即回填，
            // 避免首次左右滑动时看到白页预览（跨书相邻章异步加载场景）。
            _fillSidePageIfReady(t.book, t.chapter, html);
          }
        } catch(e) { /* ignore pre-render failures */ }
      });
    }).catch(function() { /* ignore pre-cache failures */ });

    // 把已异步加载完成的相邻章也立即回填到已存在的侧页（防止滑动中途白屏）
    _flushSidePages();
  }

  // ── 同步预填充相邻章（仅限数据已缓存的相邻章，用于滑动容器建立前的即时预渲染）──
  // 解决：renderBibleView 中 setupSlider() 早于 _precachAdjacentChapters() 执行，
  // 导致首次左右滑动时相邻页 _preRenderedHtml 尚为空 → 白页预览。
  // 同书相邻章（prev/next）数据已随本章一并加载，可同步渲染，无需等待异步。
  function _prefillAdjacentSync() {
    if (!_currentBook || !_currentChapter) return;
    var targets = [];

    var prevBook = _currentBook, prevCh = _currentChapter - 1;
    if (prevCh < 1) {
      if (prevBook > 1) { prevBook--; prevCh = _getChapterCount(prevBook); }
    }
    if (prevCh >= 1 && _bookDataCache[prevBook]) {
      targets.push({ book: prevBook, chapter: prevCh });
    }

    var nextBook = _currentBook, nextCh = _currentChapter + 1;
    var totalCh = _getChapterCount(nextBook);
    if (nextCh > totalCh) {
      if (nextBook < 66) { nextBook++; nextCh = 1; }
    }
    if (nextCh <= _getChapterCount(nextBook) && _bookDataCache[nextBook]) {
      targets.push({ book: nextBook, chapter: nextCh });
    }

    targets.forEach(function(t) {
      try {
        var html = _buildChapterInnerHtml(t.book, t.chapter);
        if (html) {
          if (!_preRenderedHtml[t.book]) _preRenderedHtml[t.book] = {};
          _preRenderedHtml[t.book][t.chapter] = html;
        }
      } catch (e) { /* ignore */ }
    });
  }

  // ── 若滑动容器已建立，将已预渲染的相邻章回填到对应侧页 ──
  function _fillSidePageIfReady(book, chapter, html) {
    try {
      var slider = document.getElementById('app') && document.getElementById('app').querySelector('.swipe-slider');
      if (!slider) return;
      var left = slider.querySelector('.left-page');
      var right = slider.querySelector('.right-page');
      if (!left && !right) return;
      var _cb = document.getElementById('fixedChapterBar');
      var _cbH = _cb ? (_cb.offsetHeight || 0) : 0;
      if (_cbH === 0) { var _rpb = document.querySelector('.rp-date-bar'); _cbH = _rpb ? (_rpb.offsetHeight || 0) : 0; }
      var target = _resolveChapter(-1);
      if (left && target && target.book === book && target.chapter === chapter && !left.firstElementChild) {
        left.innerHTML = html;
        if (left.firstElementChild) {
          left.firstElementChild.style.position = 'relative';
          left.firstElementChild.style.top = '0';
          if (_cbH > 0 && left.firstElementChild.classList.contains('bible-reading')) {
            left.firstElementChild.style.paddingTop = _cbH + 'px';
          }
        }
      }
      target = _resolveChapter(1);
      if (right && target && target.book === book && target.chapter === chapter && !right.firstElementChild) {
        right.innerHTML = html;
        if (right.firstElementChild) {
          right.firstElementChild.style.position = 'relative';
          right.firstElementChild.style.top = '0';
          if (_cbH > 0 && right.firstElementChild.classList.contains('bible-reading')) {
            right.firstElementChild.style.paddingTop = _cbH + 'px';
          }
        }
      }
    } catch (e) { /* ignore */ }
  }

  // 在预加载完成后立即把已就绪的相邻章回填到已存在的侧页（兜底）
  function _flushSidePages() {
    try {
      var slider = document.getElementById('app') && document.getElementById('app').querySelector('.swipe-slider');
      if (!slider) return;
      var left = slider.querySelector('.left-page');
      var right = slider.querySelector('.right-page');
      var _fbar = document.getElementById('fixedChapterBar');
      var _fbarH = _fbar ? (_fbar.offsetHeight || 0) : 0;
      if (_fbarH === 0) { var _rpb2 = document.querySelector('.rp-date-bar'); _fbarH = _rpb2 ? (_rpb2.offsetHeight || 0) : 0; }
      var target, html;
      target = _resolveChapter(-1);
      if (left && target && !left.firstElementChild) {
        html = (_preRenderedHtml[target.book] && _preRenderedHtml[target.book][target.chapter]) || '';
        if (html) {
          left.innerHTML = html;
          if (left.firstElementChild) {
            left.firstElementChild.style.position = 'relative';
            left.firstElementChild.style.top = '0';
            if (_fbarH > 0 && left.firstElementChild.classList.contains('bible-reading')) {
              left.firstElementChild.style.paddingTop = _fbarH + 'px';
            }
          }
        }
      }
      target = _resolveChapter(1);
      if (right && target && !right.firstElementChild) {
        html = (_preRenderedHtml[target.book] && _preRenderedHtml[target.book][target.chapter]) || '';
        if (html) {
          right.innerHTML = html;
          if (right.firstElementChild) {
            right.firstElementChild.style.position = 'relative';
            right.firstElementChild.style.top = '0';
            if (_fbarH > 0 && right.firstElementChild.classList.contains('bible-reading')) {
              right.firstElementChild.style.paddingTop = _fbarH + 'px';
            }
          }
        }
      }
    } catch (e) { /* ignore */ }
  }

  // ══════════════════════════════════════════════════════════
  //  TTS 朗读状态检查：DOM 重建前停止朗读，避免引用失效
  // ══════════════════════════════════════════════════════════
  function _stopTTSIfPlaying() {
    if (window.CXSpeech && typeof window.CXSpeech.isSpeaking === 'function' && window.CXSpeech.isSpeaking()) {
      window.CXSpeech.cancel();
    }
  }

  // 同时作废加载中的章节和滑动回调。仅监听 hashchange 会漏掉 replaceState 导航。
  function cleanupChapter() {
    _renderGen++;
    if (window.CXSpeech && window.CXSpeech.destroy) window.CXSpeech.destroy();
  }

  // ══════════════════════════════════════════════════════════
  //  经文阅读视图
  // ══════════════════════════════════════════════════════════
  function renderBibleView(bookIndex, chapter, skipHistory) {
    var container = document.getElementById('app');
    if (!container) return;
    if (_multiSelectMode) _exitMultiSelect();
    // ── 诊断日志：记录渲染入口和 #app 当前状态 ──
    console.log('[renderBibleView] book=' + bookIndex + ' ch=' + chapter
      + ' skipHistory=' + !!skipHistory + ' innerHTML.length=' + (container.innerHTML||'').length
      + ' display="' + container.style.display + '" opacity="' + container.style.opacity + '"'
      + ' _renderGen=' + _renderGen);

    // ── 渲染代守卫：防止快速导航时旧 Promise 回调覆盖新内容 ──
    cleanupChapter();
    var __gen = _renderGen;

    // 离开前保存当前章节滚动位置
    _flushScrollSave();

    _currentBook = bookIndex;
    _currentChapter = chapter;
    if (!skipHistory) addHistory(bookIndex, chapter);

    // 读取 session 记忆的滚动位置
    var _preScroll = _getScrollPos(bookIndex, chapter);

    // 搜索跳转：取走待定位经节（一次性消费）
    var _searchSection = null;
    var _searchQuery = null;
    if (window.CXBible && window.CXBible.pendingScrollSection) {
      _searchSection = window.CXBible.pendingScrollSection;
      window.CXBible.pendingScrollSection = null;
      // 同时取走搜索关键词，用于跳转后高亮
      if (window.CXBible.pendingSearchQuery) {
        _searchQuery = window.CXBible.pendingSearchQuery;
        window.CXBible.pendingSearchQuery = null;
      }
    }

    // 判断是否为章节间跳转（已在经文页，只是换章节）
    var _isChapterSwitch = document.body.classList.contains('cx-bible-page')
      && _currentBook && container.innerHTML.length > 100;

    // 章节间跳转：立即更新顶栏标题，避免标题延迟导致闪烁
    var _newChapterBar = document.getElementById('fixedChapterBar');
    var _newMeta = getBookMeta(bookIndex);
    if (_isChapterSwitch && _newChapterBar && _newMeta) {
      var _titleEl = _newChapterBar.querySelector('.chapter-bar-title');
      if (_titleEl) _titleEl.textContent = _newMeta.name + ' ' + chapter;
      _newChapterBar.style.display = '';
    }
    if (_newMeta) document.title = _newMeta.name + ' ' + chapter;

    // 章节间跳转：保持旧内容可见，等新数据就绪后一次性替换（避免闪白）
    // 首次加载（非跳转）：先写 loading 占位
    container.style.opacity = '';
    container.style.transition = '';
    if (!_isChapterSwitch) {
      container.innerHTML = '<div class="bible-reading"><div style="padding:40px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('loading')) + '</div></div>';
    }

    // 内容已写入（至少有 loading 占位），安全显示 #app
    // 传 true 跳过空白检测+redispatch，避免 renderBibleView 内部误触发重入
    window._cxShowApp(true);

    // ── 安全兜底：无论数据加载成功/失败/超时，都确保启动屏关闭 ──
    var _splashGuard = setTimeout(function() {
      if (window._dismissSplash) window._dismissSplash();
    }, 6000);

    // ── 超时保护：防止 fetch 挂起导致页面永远停留在 loading 状态 ──
    var _timeoutPromise = new Promise(function(_, reject) {
      setTimeout(function() { reject(new Error('LOAD_TIMEOUT')); }, LOAD_TIMEOUT_MS);
    });

    Promise.race([
      // 先等版本元数据（恢复 localStorage 激活列表），再发起各版本数据加载，
      // 避免多版本激活时首屏按默认 ['zh-rcv'] 渲染导致辅助版本缺失
      Promise.all([loadBooksMeta(), loadVersionsMeta()]).then(function() {
        return Promise.all([loadBookData(bookIndex), loadBibleTopics(), loadBibleIntro(), loadBibleOutlines()]);
      }),
      _timeoutPromise
    ]).then(function(results) {
      // ── 渲染代检查：过期渲染直接丢弃，不操作 DOM ──
      if (__gen !== _renderGen) return;

      var html = _buildChapterInnerHtml(bookIndex, chapter);
      if (html === null) {
        container.innerHTML = '<div class="bible-reading"><div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('no_scripture')) + '</div></div>';
        clearTimeout(_splashGuard);
        if (window._dismissSplash) window._dismissSplash();
        return;
      }

      // 确保 fixed 章节栏存在
      var chapterBar = document.getElementById('fixedChapterBar');
      if (!chapterBar) {
        chapterBar = document.createElement('div');
        chapterBar.id = 'fixedChapterBar';
        chapterBar.className = 'bible-chapter-bar';
        chapterBar.innerHTML = '<span class="chapter-bar-title"></span>';
        document.body.appendChild(chapterBar);
      }
      var meta = getBookMeta(bookIndex);
      var titleEl = chapterBar.querySelector('.chapter-bar-title');
      if (titleEl && meta) titleEl.textContent = meta.name + ' ' + chapter;
      chapterBar.style.display = '';

      // 更新页面标题
      if (meta) document.title = meta.name + ' ' + chapter;

      // 章节间跳转时：同步隐藏旧内容，写入新内容后再渐显
      if (_isChapterSwitch && !_searchSection && _preScroll <= 0) {
        container.style.opacity = '0';
        container.style.transition = '';
      }

      // 若有记忆位置或搜索定位，先隐藏容器防止闪屏
      if (_preScroll > 0 || _searchSection) {
        container.style.opacity = '0';
        container.style.transition = '';
      }

      container.innerHTML = html;

      // ── 动态设置 .bible-reading 的 padding-top，精确匹配章节栏实际高度 ──
      // 必须在 innerHTML 写入后执行，否则元素会被替换掉
      // 用 rAF 兜底：冷启动时章节栏可能还未布局（offsetHeight=0），下一帧再补算
      try {
        var _barH = chapterBar ? (chapterBar.offsetHeight || 0) : 0;
        if (_barH > 0) {
          var _readings = container.querySelectorAll('.bible-reading');
          for (var _ri = 0; _ri < _readings.length; _ri++) {
            _readings[_ri].style.paddingTop = _barH + 'px';
          }
        } else {
          requestAnimationFrame(function() {
            try {
              var _bh2 = chapterBar ? (chapterBar.offsetHeight || 0) : 0;
              if (_bh2 > 0) {
                var _rs2 = container.querySelectorAll('.bible-reading');
                for (var _ri2 = 0; _ri2 < _rs2.length; _ri2++) {
                  _rs2[_ri2].style.paddingTop = _bh2 + 'px';
                }
              }
            } catch(_e2) {}
          });
        }
      } catch(_e) {}

      // ── 诊断日志：innerHTML 写入后记录长度 ──
      console.log('[renderBibleView] innerHTML written, length=' + (container.innerHTML||'').length
        + ' opacity="' + container.style.opacity + '"');

      // 内容已渲染完成，此时再关闭启动屏，避免启动屏提前关闭露出空白内容区
      clearTimeout(_splashGuard);
      if (window._dismissSplash) window._dismissSplash();

      // ── 使用 try-finally 确保 opacity 一定恢复 ──
      // 冷启动时 _bindVerseEvents / CXSwipeSlider 等可能抛异常，
      // 若不保护则 container.style.opacity 永远停留在 '0'，表现为内容区空白。
      try {
        // 绑定注解/串珠点击事件
        _bindVerseEvents();

        // 绑定手势导航
        _initSwipeConfig();
        if (window.CXSwipeSlider) {
          // 先同步预填充同书相邻章（数据已随本章加载），确保 setupSlider 建立侧页时即有内容，
          // 避免首次左右滑动看到白页预览。
          _prefillAdjacentSync();
          CXSwipeSlider.bindSwipeGesture();
          CXSwipeSlider.setupSlider();
          // setupSlider 建好后，统一补设所有侧页 .bible-reading 的 padding-top
          try {
            var _cbH3 = document.getElementById('fixedChapterBar');
            var _bh3 = _cbH3 ? (_cbH3.offsetHeight || 0) : 0;
            if (_bh3 === 0) { var _rpb3 = document.querySelector('.rp-date-bar'); _bh3 = _rpb3 ? (_rpb3.offsetHeight || 0) : 0; }
            if (_bh3 > 0) {
              var _sideReadings = container.querySelectorAll('.swipe-page .bible-reading');
              for (var _si = 0; _si < _sideReadings.length; _si++) {
                if (!_sideReadings[_si].style.paddingTop) {
                  _sideReadings[_si].style.paddingTop = _bh3 + 'px';
                }
              }
            }
          } catch(_e3) {}
        }
      } catch(e) {
        console.error('[CXBible] 渲染后初始化异常:', e);
      } finally {
        // ── swipe-slider 高度修正（两个分支共用）──
        // setupSlider() 在冷启动时可能测得 centerPage.offsetHeight=0（启动屏遮挡、
        // WebView 未完成布局），导致 wrapper 被 height:0px + overflow:hidden 裁切成空白页。
        // 无论 _preScroll 是否 > 0，都必须重新测量并修正高度。
        // 差值>10px时更新，允许增大也允许缩小——避免骨架阶段偏小值锁死高度
        // 导致内容无法完整滚动。
        function _fixSliderHeight() {
          try {
            var slider = container.querySelector('.swipe-slider');
            if (!slider) return;
            var centerPage = slider.querySelector('.center-page');
            if (!centerPage) return;
            // 优先使用 centerPage 内容真实高度，不回退到 window.innerHeight
            var realH = centerPage.offsetHeight || 0;
            if (realH <= 0) return; // centerPage 不在 DOM 或未布局，不修改
            var oldH = parseInt(slider.style.minHeight, 10) || parseInt(slider.style.height, 10) || 0;
            // 统一走 _syncSliderHeight：写 min-height、清 height，允许增大也允许缩小
            _syncSliderHeight(slider, centerPage);
            if (Math.abs(realH - oldH) > 10) {
              console.log('[renderBibleView] _fixSliderHeight: ' + oldH + ' → ' + realH + 'px');
            }
          } catch(e) {}
        }

        // 恢复滚动位置或滚动到顶部
        // 注意：冷启动时 requestAnimationFrame 可能延迟或根本不执行（部分 Android WebView
        // 在页面尚未完全就绪时会挂起 RAF），导致 container.style.opacity 永远停留在 '0'，
        // 表现为标题栏/底部栏正常但内容区空白。故改为同步恢复 + setTimeout 兜底。
        if (_searchSection) {
          // 搜索跳转：先滚到目标经节居中，再渐显容器
          var _targetVerse = container.querySelector('.bible-verse[data-section="' + _searchSection + '"]');
          if (_targetVerse) {
            try {
              var verseRect = _targetVerse.getBoundingClientRect();
              var viewH = window.innerHeight || document.documentElement.clientHeight;
              var _cb = document.getElementById('fixedChapterBar');
              var chapterBarH = _cb ? (_cb.offsetHeight || 48) : 48; // 固定章节栏实际高度
              var offset = verseRect.top + window.scrollY - (viewH / 2) + chapterBarH / 2;
              window.scrollTo(0, Math.max(0, offset));
            } catch(e) {
              _targetVerse.scrollIntoView({block: 'center'});
            }
            // 闪烁目标经节 + 高亮关键词（3 秒后自动消失）
            _flashSearchTarget(_targetVerse, _searchQuery);
          } else {
            window.scrollTo(0, 0);
          }
          container.style.transition = 'opacity 0.15s ease';
          container.style.opacity = '';
          setTimeout(function() {
            container.style.opacity = '';
            container.style.transition = '';
          }, 100);
        } else if (_preScroll > 0) {
          // 滚动位置钳制：目标章节内容可能比上次保存的滚动位置短，直接 scrollTo(0,_preScroll)
          // 会把页面滚到超出实际内容底部，触发「经文到底后还能继续下滑出空白」的滚动溢出。
          // 故将滚动目标钳制到当前最大可滚动高度；并在高度修正(_fixSliderHeight 末批 500ms)
          // 之后再次钳制，确保高度收敛后不溢出。注意不改 _preScroll 本身，以免影响上方
          // _searchSection/_isChapterSwitch 等分支判断。
          var _clampScroll = function() { _clampScrollTo(_preScroll); };
          _clampScroll();
          container.style.transition = 'opacity 0.15s ease';
          container.style.opacity = '';
          // 安全兜底：无论 RAF 是否执行，确保 opacity 已恢复
          setTimeout(function() {
            container.style.opacity = '';
            container.style.transition = '';
          }, 100);
          // 高度修正收敛后再钳一次，防止二次滚动溢出导致底部空白
          setTimeout(_clampScroll, 500);
        } else {
          // 章节间跳转：短暂渐显，避免内容瞬间切换的突兀感
          if (_isChapterSwitch) {
            container.style.transition = 'opacity 0.12s ease';
            requestAnimationFrame(function() { container.style.opacity = ''; });
          } else {
            container.style.opacity = '';
            container.style.transition = '';
          }
          window.scrollTo(0, 0);
        }

        // ── 无论 _preScroll 是否 > 0，都执行高度修正 ──
        // 用双帧 rAF + setTimeout 双保险：部分 Android WebView 冷启动时 rAF 可能被挂起，
        // setTimeout 仍能触发，确保高度一定被修正。
        // 持续跟随中页高度（字体、注解展开、图片加载、顶栏高度变化）
        _watchCenterPage(container.querySelector('.swipe-slider .center-page'));

        requestAnimationFrame(function() { requestAnimationFrame(_fixSliderHeight); });
        setTimeout(_fixSliderHeight, 150);
        setTimeout(_fixSliderHeight, 500);

        // ── 冷启动 opacity:0 终极兜底 ──
        // 部分 Android WebView 在页面未完全就绪时挂起所有 setTimeout/rAF，
        // 上述恢复逻辑全部不执行。当用户首次触摸/聚焦时强制检查并恢复。
        if (container.style.opacity === '0' || container.style.opacity === 0) {
          var _opacityGuard = function() {
            if (container.style.opacity === '0' || container.style.opacity === 0) {
              container.style.opacity = '';
              container.style.transition = '';
            }
            document.removeEventListener('touchstart', _opacityGuard);
            document.removeEventListener('focus', _opacityGuard, true);
          };
          document.addEventListener('touchstart', _opacityGuard, {passive: true});
          document.addEventListener('focus', _opacityGuard, true);
          // 最迟 3 秒后自动清除监听
          setTimeout(function() {
            document.removeEventListener('touchstart', _opacityGuard);
            document.removeEventListener('focus', _opacityGuard, true);
          }, 3000);
        }
      }

      // 设置滚动位置保存监听
      _setupScrollSave();

      // 注入朗读控制栏并初始化 CXSpeech
      if (meta) _initBibleSpeech(meta, chapter);

      // 预缓存相邻章节数据（滑动动画可立即使用）
      _precachAdjacentChapters();

      // 恢复划线标记（SPA 切换章节后 DOM 重建，需重新应用高亮）
      if (window.CXHighlight && window.CXHighlight.redoHighlights) {
        try { window.CXHighlight.redoHighlights(); } catch(e) { console.warn('[CXBible] restore highlights failed:', e); }
      }

      // 更新收藏标记
      _updateFavoriteMarks();
    }).catch(function(err) {
      // ── 渲染代检查：过期渲染直接丢弃 ──
      if (__gen !== _renderGen) return;

      clearTimeout(_splashGuard);
      console.error('[CXBible] 加载失败:', err);
      if (window._dismissSplash) window._dismissSplash();

      // ⚠ 关键修复：重置 opacity，否则上一次 then 回调设置的 opacity:0 会导致错误信息也不可见
      container.style.opacity = '';
      container.style.transition = '';

      // 已有经文内容：不替换，仅顶部提示
      if (container.querySelector('.bible-reading')) {
        console.warn('[CXBible] 网络失败，保留已有内容');
        var existingContent = container.querySelector('.bible-reading');
        var errBar = existingContent.querySelector('.bk-net-err-bar');
        if (!errBar) {
          errBar = document.createElement('div');
          errBar.className = 'bk-net-err-bar';
          errBar.style.cssText = 'padding:8px 16px;text-align:center;color:var(--danger-text,#c53030);font-size:13px;background:rgba(197,48,48,.06);border-bottom:1px solid rgba(197,48,48,.12)';
          existingContent.insertBefore(errBar, existingContent.firstChild);
        }
        errBar.textContent = '⚠ 网络不可用，显示上次缓存内容';
        return;
      }

      var errMsg = (err && err.message === 'LOAD_TIMEOUT')
        ? _t('load_timeout') || '加载超时，请检查网络后重试'
        : _t('load_failed_retry') || '加载失败';
      container.innerHTML = '<div class="bible-reading">'
        + '<div style="padding:40px;text-align:center">'
        + '<div style="color:var(--danger-text,#c53030);margin-bottom:16px">' + esc(errMsg) + '</div>'
        + '<button onclick="window.CXBible&&CXBible.renderBibleView(' + bookIndex + ',' + chapter + ')" style="padding:8px 24px;border:1px solid var(--border,#ddd);border-radius:6px;background:var(--bg,#fff);cursor:pointer;font-size:14px">' + esc(_t('retry') || '重试') + '</button>'
        + '</div></div>';
    });
  }

  // ── 元数据渲染 ──
  function _renderMetadata(bookData, chapterData, bookIndex) {
    if (!_introData) return '';
    var intro = _introData[String(bookIndex)];
    if (!intro) return '';

    // 类型编号到标签的映射（主语言繁体时用繁体标签，与繁体书介数据的行首标签一致）
    var labelMap = getPrimaryLang() === 'zh-hant-rcv' ? {
      '1': '著者',
      '2': '著時',
      '3': '著地',
      '4': '受者',
      '5': '記載地點',
      '6': '涵蓋時段',
      '7': '盡職時間',
      '8': '盡職地點',
      '9': '盡職對象'
    } : {
      '1': '著者',
      '2': '著时',
      '3': '著地',
      '4': '受者',
      '5': '记载地点',
      '6': '涵盖时段',
      '7': '尽职时间',
      '8': '尽职地点',
      '9': '尽职对象'
    };

    var html = '<div class="bible-metadata">';
    var hasContent = false;

    // 获取当前书卷上下文，供 wrapRefs 识别括号内无书名的引用
    var ctxMeta = getBookMeta(bookIndex);
    var ctxStr = (ctxMeta && ctxMeta.acronym) ? ctxMeta.acronym : '';

    // 按类型编号顺序渲染
    var keys = Object.keys(intro).sort(function(a, b) { return parseInt(a) - parseInt(b); });
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var value = intro[key];
      if (!value) continue;

      // 从数据文本中提取标签和值
      // 数据格式如: "著者 摩西，..." 或 "著者 摩西（..."
      var parsed = _parseIntroLine(value, key, labelMap);
      if (!parsed) continue;

      html += '<div class="bible-metadata-item">';
      html += '<span class="meta-label">' + esc(parsed.label) + '</span>';
      var metaHtml = (window.CXRef && window.CXRef.wrapRefs) ? window.CXRef.wrapRefs(parsed.value, ctxStr) : esc(parsed.value);
      html += '<span class="meta-value">' + metaHtml + '</span>';
      html += '</div>';
      hasContent = true;
    }

    html += '</div>';
    return hasContent ? html : '';
  }

  // 解析书介数据行，提取标签和内容
  function _parseIntroLine(text, key, labelMap) {
    if (!text) return null;

    var label = labelMap[key] || '';
    if (!label) return null;

    // 数据格式: "著者 摩西，..." 或 "著者 摩西（..."
    // 标签后跟全角空格或普通空格，然后是内容
    var value = text;
    // 尝试去掉开头的标签部分（数据中的标签可能是全角空格分隔）
    var patterns = [
      new RegExp('^' + label + '[\\s ]+'),  // 标签+空格
      new RegExp('^' + label + ' ')
    ];
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].test(value)) {
        value = value.replace(patterns[i], '');
        break;
      }
    }

    return { label: label, value: value };
  }

  // ── 主题摘要 ──
  function _renderThemeText(chapterData, bookIndex) {
    if (!_topicsData) return '';
    var topic = _topicsData[String(bookIndex)];
    if (!topic) return '';

    var html = '<div class="bible-theme-text">';
    html += '<span class="meta-label">' + (getPrimaryLang() === 'zh-hant-rcv' ? '主題' : '主题') + '</span>';
    var topicHtml = (window.CXRef && window.CXRef.wrapRefs) ? window.CXRef.wrapRefs(topic, '') : esc(topic);
    html += '<span class="theme-content">' + topicHtml + '</span>';
    html += '</div>';
    return html;
  }

  // ── 纲目 ──
  function _renderOutline(chapterData, bookIndex, chapter) {
    if (!_outlinesData) return '';
    var bookOutlines = _outlinesData[String(bookIndex)];
    if (!bookOutlines) return '';

    var items = bookOutlines[String(chapter)];
    if (!items || !items.length) return '';

    var html = '<div class="bible-outline">';
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var level = item.level || 1;
      // 限制 level 范围，level 1-6 对应 outline-level-0 到 outline-level-5
      var cssLevel = Math.max(0, Math.min(level - 1, 5));
      html += '<div class="bible-outline-item outline-level-' + cssLevel + '">' + esc(item.text) + '</div>';
    }
    html += '</div>';
    return html;
  }

  // ── 获取某版本某章节的经文映射 (section -> verse) ──
  function _buildSectionMap(chapterObj) {
    var map = {};
    if (!chapterObj || !chapterObj.verses) return map;
    chapterObj.verses.forEach(function(v) {
      if (!map[v.section]) {
        map[v.section] = v;  // 第一条直接存储
      } else if (Array.isArray(map[v.section])) {
        map[v.section].push(v);
      } else {
        map[v.section] = [map[v.section], v];  // 第二条时转为数组
      }
    });
    return map;
  }

  function _findChapterData(bookData, chapter) {
    if (!bookData || !bookData.chapters) return null;
    for (var i = 0; i < bookData.chapters.length; i++) {
      if (bookData.chapters[i].chapter === chapter) return bookData.chapters[i];
    }
    return null;
  }

  // ── 获取版本显示标签 ──
  function _getVersionLabel(lang) {
    for (var i = 0; i < _availableVersions.length; i++) {
      if (_availableVersions[i].lang === lang) return _availableVersions[i].label;
    }
    return lang;
  }

  // ── 原文经文渲染（将 Strong's 标签转为可点击上标）──
  // 输入文本已经过 esc() HTML 转义，标签变为 &lt;W...&gt; 形式
  function _renderStrongText(text) {
    var escaped = esc(text);
    // Step 1: 形态码 WTH/WTG → morph-ref（不可点击的灰色上标）
    escaped = escaped.replace(/&lt;WT([HG])(\d+)&gt;/g, function(_, hg, num) {
      return '<sup class="morph-ref">' + hg + num + '</sup>';
    });
    // Step 2: Strong's 编号 WH/WAH/WG/WAG → sn-ref（可点击查词典）
    // 去除前导零以匹配词典键（如 H07225 → H7225）
    escaped = escaped.replace(/&lt;W(A?)([HG])(\d+)&gt;/g, function(_, a, hg, num) {
      var sn = hg + String(parseInt(num, 10));
      return '<sup class="sn-ref" data-sn="' + sn + '">' + hg + num + '</sup>';
    });
    return escaped;
  }

  // ── 纯原文渲染（去除所有 Strong's / 形态码标签）──
  function _stripStrongsTags(text) {
    return esc(text).replace(/&lt;W[^&]*&gt;/g, '').replace(/\{[^}]*\}/g, '').trim();
  }

  // ── 新格式原文渲染：将 (H7225 原文) / [H8804] 编号包装为可点击上标 ──
  // 适用于 he-el 词典版本（显示 Strong's 编号 + 原文）
  function _renderOrigInline(text) {
    var escaped = esc(text);
    // Strong's 编号 + 原文：(H7225 רֵאשׁית) → 可点击序号 + 原文词
    escaped = escaped.replace(/\(([HG])(\d+)([^)]*)\)/g, function(match, prefix, num, orig) {
      var sn = prefix + String(parseInt(num, 10));
      return '<sup class="sn-ref" data-sn="' + sn + '">' + prefix + num + '</sup>' + orig;
    });
    // 形态码：[H8804] → 不可点击的灰色上标
    escaped = escaped.replace(/\[([HG])(\d+)\]/g, function(match, prefix, num) {
      return '<sup class="morph-ref">' + prefix + num + '</sup>';
    });
    return escaped;
  }

  // ── 纯原文渲染：直接显示纯原文文字（数据已在导出阶段处理完毕）──
  // 适用于 he-orig 原文版本（纯原文文字 + 标点，无空格/编号/中文）
  function _renderPureOrig(text) {
    return esc(text);
  }

  // ── 从 zh-rcv content 提取纯圣经经文文本（剥离注解/串珠标记）──
  function _plainBibleText(content) {
    return (content || '').replace(/\{\d+\}/g, '').replace(/\[[a-z]+\]/g, '');
  }

  // ── 从辅助版本 sectionMap 条目中取 (section, flag) 匹配的 verse ──
  // sectionMap[sec] 为单条或数组（同节多半节）；匹配不到时兜底该节首条
  function _pickFlaggedVerse(entry, flag) {
    if (!entry) return null;
    var arr = Array.isArray(entry) ? entry : [entry];
    var f = flag || 0;
    for (var i = 0; i < arr.length; i++) {
      if ((arr[i].flag || 0) === f) return arr[i];
    }
    return arr[0];
  }

  // ── 经文正文 ──
  function _renderVerses(chapterData, bookAcronym, chapter, bookIndex) {
    var html = '';
    var lastSection = -1;
    // 渲染顺序以激活列表为准（第 1 位即 primary），空列表兜底简体
    var activeList = _activeVersions.length ? _activeVersions.slice() : ['zh-rcv'];

    // 构建各版本的 sectionMap: lang -> sectionMap
    var secondaryMaps = {};
    activeList.forEach(function(lang) {
      var bookData;
      if (lang === 'zh-rcv') {
        bookData = _bookDataCache[bookIndex];
      } else {
        var cache = _versionDataCache[lang];
        bookData = cache ? cache[bookIndex] : null;
      }
      var chData = _findChapterData(bookData, chapter);
      secondaryMaps[lang] = _buildSectionMap(chData);
    });

    // ── 构建内联纲目映射 ──
    var outlineMap = {};  // verse index -> [outline items]
    if (_toggles.showOutline && _outlinesData) {
      var bookOutlines = _outlinesData[String(bookIndex)];
      var items = bookOutlines ? bookOutlines[String(chapter)] : null;
      if (items && items.length) {
        // 根据 outline 条目的 section/flag 精确匹配经文位置
        items.forEach(function(item) {
          var targetSec = item.section;
          var targetFlag = item.flag || 0;
          // 找到第一个匹配的 verse index
          for (var vi = 0; vi < chapterData.verses.length; vi++) {
            var v = chapterData.verses[vi];
            if (v.section === targetSec && (v.flag || 0) === targetFlag) {
              if (!outlineMap[vi]) outlineMap[vi] = [];
              outlineMap[vi].push(item);
              break;
            }
          }
        });
      }
    }

    chapterData.verses.forEach(function(verse, vIdx) {
      // ── 在 section 变化点前插入纲目（连续纲目合并为一个背景块） ──
      var outlineInserted = false;
      if (outlineMap[vIdx]) {
        var outlineItems = outlineMap[vIdx];
        if (outlineItems.length > 0) {
          outlineInserted = true;
          html += '<div class="bible-outline-inline-group">';
          for (var oi = 0; oi < outlineItems.length; oi++) {
            var item = outlineItems[oi];
            var cssLevel = Math.max(0, Math.min((item.level || 1) - 1, 5));
            html += '<div class="bible-outline-inline outline-level-' + cssLevel + '">' + esc(item.text) + '</div>';
          }
          html += '</div>';
        }
      }

      var sec = verse.section;
      var flag = verse.flag || 0;
      var content = verse.content || '';
      var isNewSection = sec !== lastSection;

      // 检查当前节是否含原文版本
      var verseHasOrig = false;
      if (isNewSection) {
        ['he-el', 'he-orig'].forEach(function(origLang) {
          if (activeList.indexOf(origLang) !== -1) {
            var sm = secondaryMaps[origLang];
            if (sm && sm[sec]) verseHasOrig = true;
          }
        });
      }
      var verseClass = 'bible-verse' + (verseHasOrig ? ' bible-verse-has-orig' : '');

      // 节号渲染（半节与正常节统一样式）
      if (isNewSection && flag === 0) {
        if (lastSection !== -1 && _toggles.showVerseDivider && !outlineInserted) {
          html += '<hr class="verse-divider" />';
        }
        html += '<div class="' + verseClass + '" data-section="' + sec + '" data-flag="0">';
        html += '<span class="verse-num">' + sec + '</span>';
      } else if (isNewSection && flag !== 0) {
        // 新节的第一个半节
        var subLabel = (flag === 1) ? '上' : (flag === 3 ? '中' : '下');
        if (lastSection !== -1 && _toggles.showVerseDivider && !outlineInserted) {
          html += '<hr class="verse-divider" />';
        }
        html += '<div class="' + verseClass + '" data-section="' + sec + '" data-flag="' + flag + '">';
        html += '<span class="verse-num">' + sec + subLabel + '</span>';
      } else if (flag !== 0) {
        // 同一节的后续半节
        var subLabel = (flag === 2) ? '下' : (flag === 3 ? '中' : '上');
        html += '<div class="bible-verse" data-section="' + sec + '" data-flag="' + flag + '">';
        html += '<span class="verse-num">' + sec + subLabel + '</span>';
      }

      // 经文内容（按激活顺序渲染，第一个为 primary，其余为 secondary）
      activeList.forEach(function(lang, langIdx) {
        var cssClass = (langIdx === 0) ? 'primary' : 'secondary';
        if (lang === 'zh-rcv') {
          // zh-rcv 始终用丰富渲染（注解/串珠）
          html += '<div class="bible-verse-lang ' + cssClass + '" data-lang="zh-rcv">';
          html += renderVerseText(content, bookAcronym, chapter, sec, flag);
          html += '</div>';
        } else if (lang === 'zh-hant-rcv') {
          // 繁体恢复本：与主版本同级丰富渲染（注解/串珠可点击），
          // 内容取繁体分片（含 {注N}/[串珠a] 标记），点击弹窗展示繁体注解
          var hantVerse = _pickFlaggedVerse(secondaryMaps['zh-hant-rcv'] && secondaryMaps['zh-hant-rcv'][sec], flag);
          var hantCache = _versionDataCache['zh-hant-rcv'];
          var hantAcr = (hantCache && hantCache[bookIndex] && hantCache[bookIndex].book_acronym) || bookAcronym;
          if (hantVerse && hantVerse.content) {
            html += '<div class="bible-verse-lang ' + cssClass + '" data-lang="zh-hant-rcv">';
            html += renderVerseText(hantVerse.content, hantAcr, chapter, sec, hantVerse.flag || 0);
            html += '</div>';
          }
        } else if (isNewSection) {
          // 辅助版本仅在新节首条渲染
          var secMap = secondaryMaps[lang] || {};
          var secVerse = secMap[sec];
          if (secVerse) {
            // 兼容两种分片字段：纯经文分片为 text，完整分片（含注解/串珠）为 content
            var texts = Array.isArray(secVerse)
              ? secVerse.map(function(v) { return v.text || v.content; }).join('')
              : (secVerse.text || secVerse.content);
            if (texts) {
              // 完整分片的 content 携带 {注N}/[串珠a] 标记，辅助行剥离后显示纯文本
              texts = _plainBibleText(texts);
              var origContent = '';
              if (lang === 'he-el') {
                // 词典版本：只显示 Strong's 编号 + 原文，不显示中文翻译
                origContent = _renderOrigInline(texts);
              } else if (lang === 'he-orig') {
                origContent = _renderPureOrig(texts);
              } else {
                origContent = esc(texts);
              }
              html += '<div class="bible-verse-lang ' + cssClass + '" data-lang="' + esc(lang) + '">';
              html += origContent;
              html += '</div>';
            }
          }
        }
      });

      html += '</div>'; // bible-verse

      lastSection = sec;
    });

    return html;
  }

  // ── 注解文本（截取前200字+展开按钮）──
  function _renderFootnoteText(text) {
    if (!text) return '';
    var short = text.length > 300 ? text.slice(0, 300) + '…' : text;
    // 处理 ˍ 换行标记
    short = esc(short).replace(/ˍ/g, '<br>');
    return short;
  }

  // ── 串珠文本（将引用转为可点击链接）──
  function _renderBeadText(text) {
    if (!text) return '';
    var escaped = esc(text);
    // 简单处理：将中文经文引用用 span 包裹
    // 更精确的解析可复用 scripture-popup.js 的 REF_BOOK_RE
    if (window.CXRef && window.CXRef.wrapRefs) {
      return window.CXRef.wrapRefs(text, '', {});
    }
    return escaped;
  }

  // ── 绑定经文事件（事件委托，仅首次注册）──
  // 注解(.fn-ref)和串珠(.xref-ref)的点击由 scripture-popup.js 的 document 级事件委托统一处理
  function _bindVerseEvents() {
    if (_verseEventsBound) return;
    _verseEventsBound = true;

    // ── 经节操作辅助函数 ──
    function _findVerseEl(el) {
      while (el && el !== document.body) {
        if (el.classList && el.classList.contains('bible-verse')) return el;
        el = el.parentElement;
      }
      return null;
    }

    // _getVerseText 定义在文件下方（函数声明提升），此处直接引用

    function _showVerseActionMenu(verseEl) {
      var section = parseInt(verseEl.dataset.section, 10);
      var flag = parseInt(verseEl.dataset.flag, 10) || 0;
      var meta = getBookMeta(_currentBook);
      var bookName = meta ? meta.name : '';
      var verseText = _getVerseText(verseEl);
      var isFaved = _isFavorite(_currentBook, _currentChapter, section, flag);

      var _t2 = function(key) {
        return (window.CXI18n && window.CXI18n.t) ? window.CXI18n.t(key) : key;
      };

      // 引用标签
      var flagLabel = '';
      if (flag === 1) flagLabel = '上';
      else if (flag === 2) flagLabel = '下';
      var refLabel = bookName + ' ' + _currentChapter + ':' + section + flagLabel;

      var html = '<div class="verse-action-menu">';
      html += '<div class="verse-action-ref">' + esc(refLabel) + '</div>';
      html += '<div class="verse-action-items">';
      html += '<button class="verse-action-btn" data-action="fav" data-section="' + section + '" data-flag="' + flag + '">'
        + (isFaved ? '⭐ ' + esc(_t2('unfav_verse')) : '☆ ' + esc(_t2('fav_verse'))) + '</button>';
      html += '<button class="verse-action-btn" data-action="copy" data-section="' + section + '" data-flag="' + flag + '">'
        + '📋 ' + esc(_t2('copy_verse')) + '</button>';
      html += '<button class="verse-action-btn" data-action="share" data-section="' + section + '" data-flag="' + flag + '">'
        + '🔗 ' + esc(_t2('share_verse')) + '</button>';
      html += '<button class="verse-action-btn" data-action="multi" data-section="' + section + '" data-flag="' + flag + '">'
        + '☑️ ' + esc(_t2('multi_select')) + '</button>';
      html += '</div></div>';

      var dlg = window.CX.openDialog({ id: 'verseActionDialog', html: html });
      if (!dlg) return;

      // 绑定按钮事件
      var mask = dlg.mask;
      mask.querySelectorAll('.verse-action-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
          var action = btn.dataset.action;
          var sec = parseInt(btn.dataset.section, 10);
          var fl = parseInt(btn.dataset.flag, 10) || 0;

          if (action === 'fav') {
            var faved = _isFavorite(_currentBook, _currentChapter, sec, fl);
            if (faved) {
              _removeFavorite(_currentBook, _currentChapter, sec, fl);
              _showToast(_t('fav_removed'));
            } else {
              var vt = '';
              var ve = document.querySelector('.bible-verse[data-section="' + sec + '"][data-flag="' + fl + '"]');
              if (ve) vt = _getVerseText(ve);
              _addFavorite(_currentBook, bookName, _currentChapter, sec, fl, vt);
              _showToast(_t('fav_added'));
            }
            _updateFavoriteMarks();
            dlg.close();
          } else if (action === 'copy') {
            var ve = document.querySelector('.bible-verse[data-section="' + sec + '"][data-flag="' + fl + '"]');
            var txt = ve ? _getVerseText(ve) : '';
            var copyText = refLabel + '\n' + txt;
            _copyToClipboard(copyText, function() {
              _showToast(_t('copied'));
            });
            dlg.close();
          } else if (action === 'share') {
            var ve2 = document.querySelector('.bible-verse[data-section="' + sec + '"][data-flag="' + fl + '"]');
            var txt2 = ve2 ? _getVerseText(ve2) : '';
            var shareText = bookName + ' ' + _currentChapter + ':' + sec + '\n' + txt2;
            _shareText(shareText);
            dlg.close();
          } else if (action === 'multi') {
            dlg.close();
            _enterMultiSelect(verseEl);
          }
        });
      });
    }

    // ── 点击节号弹出经节操作菜单 ──
    document.addEventListener('click', function(e) {
      var verseNumEl = e.target.closest ? e.target.closest('.verse-num') : null;
      if (!verseNumEl) return;
      // 多选模式下，节号点击切换选中（不弹菜单）
      if (_multiSelectMode) return;
      var verseEl = verseNumEl.closest ? verseNumEl.closest('.bible-verse') : _findVerseEl(verseNumEl);
      if (!verseEl) return;
      e.preventDefault();
      _showVerseActionMenu(verseEl);
    });

    // ── 桌面端右键节号弹出经节操作菜单 ──
    document.addEventListener('contextmenu', function(e) {
      if (_multiSelectMode) return;
      var verseNumEl = e.target.closest ? e.target.closest('.verse-num') : null;
      if (!verseNumEl) return;
      var verseEl = verseNumEl.closest ? verseNumEl.closest('.bible-verse') : _findVerseEl(verseNumEl);
      if (!verseEl) return;
      e.preventDefault();
      _showVerseActionMenu(verseEl);
    });
  }

  // ── 复制到剪贴板 ──
  function _copyToClipboard(text, callback) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function() {
        if (callback) callback();
      }).catch(function() {
        _fallbackCopy(text);
        if (callback) callback();
      });
    } else {
      _fallbackCopy(text);
      if (callback) callback();
    }
  }
  function _fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  // ── 分享经文 ──
  function _shareText(text) {
    // Capacitor App：优先调用原生 Share 插件，弹出系统分享面板
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) {
      window.Capacitor.Plugins.Share.share({ text: text }).catch(function() {
        _copyToClipboard(text, function() { _showToast(_t('copied')); });
      });
      return;
    }
    // 浏览器：Web Share API
    if (navigator.share) {
      navigator.share({ text: text }).catch(function() {});
    } else {
      _copyToClipboard(text, function() {
        _showToast(_t('copied'));
      });
    }
  }

  // ── Toast 提示 ──
  var _toastTimer = null;
  function _showToast(msg) {
    var existing = document.getElementById('cx-toast');
    if (existing) existing.parentNode.removeChild(existing);
    clearTimeout(_toastTimer);

    var toast = document.createElement('div');
    toast.id = 'cx-toast';
    toast.textContent = msg;
    toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.75);color:#fff;padding:8px 20px;border-radius:20px;font-size:14px;z-index:9999;pointer-events:none;animation:cxFadeIn .2s ease';
    document.body.appendChild(toast);
    _toastTimer = setTimeout(function() {
      if (toast.parentNode) {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity .3s';
        setTimeout(function() { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 300);
      }
    }, 1500);
  }

  // ── 多选模式 ──
  var _multiSelectClickHandler = null;

  function _enterMultiSelect(initialVerse) {
    if (_multiSelectMode) return;
    _multiSelectMode = true;
    _multiSelectedRows = new Set();

    // 选中初始经节
    var initialRow = initialVerse && (initialVerse.querySelector('.bible-verse-lang.primary')
      || initialVerse.querySelector('.bible-verse-lang'));
    if (initialRow) _multiSelectedRows.add(initialRow);

    // 添加 CSS class
    document.body.classList.add('multi-select-mode');

    // 创建顶部栏
    var topBar = document.createElement('div');
    topBar.className = 'multi-select-bar';
    var initCount = _multiSelectedRows.size;
    topBar.innerHTML = '<span class="multi-select-count">' + esc(_tf('selected_count', {n: initCount})) + '</span>'
      + '<button class="multi-select-cancel">' + esc(_t('cancel_select')) + '</button>';
    document.body.appendChild(topBar);

    // 创建底部操作栏
    var toolbar = document.createElement('div');
    toolbar.className = 'multi-select-toolbar';
    toolbar.innerHTML = '<button class="multi-select-action" data-action="select-all">' + esc(_t('select_all')) + '</button>'
      + '<button class="multi-select-action" data-action="fav">⭐ ' + esc(_t('fav_verse')) + '</button>'
      + '<button class="multi-select-action" data-action="copy">📋 ' + esc(_t('copy_verse')) + '</button>'
      + '<button class="multi-select-action" data-action="share">🔗 ' + esc(_t('share_verse')) + '</button>';
    document.body.appendChild(toolbar);
    _multiSelectBarEl = toolbar;

    // 更新选中状态 UI
    _updateMultiSelectUI();

    // 注册 backStack（Android 返回键退出多选）
    if (window.CX && window.CX.backStack && typeof window.CX.backStack.push === 'function') {
      _multiSelectBackStackFn = function() { _exitMultiSelect(); };
      window.CX.backStack.push(_multiSelectBackStackFn);
    }

    // 事件绑定
    topBar.querySelector('.multi-select-cancel').addEventListener('click', function() { _exitMultiSelect(); });

    toolbar.addEventListener('click', function(e) {
      var btn = e.target.closest ? e.target.closest('.multi-select-action') : null;
      if (!btn) return;
      var action = btn.dataset.action;
      if (action === 'select-all') {
        _toggleSelectAll();
      } else if (action === 'fav') {
        _multiSelectFavorite();
      } else if (action === 'copy') {
        _multiSelectCopy();
      } else if (action === 'share') {
        _multiSelectShare();
      }
    });

    // 点击经文切换选中
    _bindMultiSelectVerseClick();
  }

  function _exitMultiSelect() {
    if (!_multiSelectMode) return;
    _multiSelectMode = false;
    _multiSelectedRows = new Set();
    document.body.classList.remove('multi-select-mode');

    // 移除 UI
    var topBar = document.querySelector('.multi-select-bar');
    if (topBar) topBar.parentNode.removeChild(topBar);
    if (_multiSelectBarEl) { _multiSelectBarEl.parentNode.removeChild(_multiSelectBarEl); _multiSelectBarEl = null; }

    // 移除所有选中样式
    document.querySelectorAll('.bible-verse-lang.ms-selected').forEach(function(el) { el.classList.remove('ms-selected'); });
    document.querySelectorAll('.verse-checkbox').forEach(function(el) { el.remove(); });

    // 移除 backStack
    if (_multiSelectBackStackFn && window.CX && window.CX.backStack) {
      if (typeof window.CX.backStack.remove === 'function') {
        window.CX.backStack.remove(_multiSelectBackStackFn);
      } else if (typeof window.CX.backStack.pop === 'function') {
        window.CX.backStack.pop();
      }
      _multiSelectBackStackFn = null;
    }

    // 移除多选 click handler
    if (_multiSelectClickHandler) {
      document.removeEventListener('click', _multiSelectClickHandler, true);
      _multiSelectClickHandler = null;
    }
  }

  function _bindMultiSelectVerseClick() {
    // 使用一次性事件代理
    var handler = function(e) {
      if (!_multiSelectMode) {
        document.removeEventListener('click', handler, true);
        _multiSelectClickHandler = null;
        return;
      }
      var verseEl = e.target.closest ? e.target.closest('.bible-verse') : null;
      if (!verseEl) return;
      var row = e.target.closest('.bible-verse-lang');
      if (!row) row = verseEl.querySelector('.bible-verse-lang.primary') || verseEl.querySelector('.bible-verse-lang');
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      if (_multiSelectedRows.has(row)) {
        _multiSelectedRows.delete(row);
      } else {
        _multiSelectedRows.add(row);
      }
      _updateMultiSelectUI();
    };
    _multiSelectClickHandler = handler;
    document.addEventListener('click', handler, true);
  }

  function _updateMultiSelectUI() {
    // 更新计数
    var count = _multiSelectedRows.size;
    var countEl = document.querySelector('.multi-select-count');
    if (countEl) countEl.textContent = _tf('selected_count', {n: count});

    // 更新全选按钮文本
    var allBtn = document.querySelector('.multi-select-action[data-action="select-all"]');
    if (allBtn) {
      var totalRows = document.querySelectorAll('.bible-verse .bible-verse-lang').length;
      allBtn.textContent = totalRows && count === totalRows ? _t('deselect_all') : _t('select_all');
    }

    // 更新经文选中状态
    document.querySelectorAll('.bible-verse .bible-verse-lang').forEach(function(el) {
      var selected = _multiSelectedRows.has(el);

      el.classList.toggle('ms-selected', selected);

      // 复选框
      var cb = el.querySelector('.verse-checkbox');
      if (!cb) {
        cb = document.createElement('div');
        cb.className = 'verse-checkbox';
        el.insertBefore(cb, el.firstChild);
      }
      cb.classList.toggle('checked', selected);
    });
  }

  function _toggleSelectAll() {
    var rows = document.querySelectorAll('.bible-verse .bible-verse-lang');
    var allSelected = rows.length > 0 && _multiSelectedRows.size === rows.length;
    _multiSelectedRows = new Set();
    if (!allSelected) {
      rows.forEach(function(el) { _multiSelectedRows.add(el); });
    }
    _updateMultiSelectUI();
  }

  function _getMultiSelectVerses() {
    var meta = getBookMeta(_currentBook);
    var bookName = meta ? meta.name : '';
    var lines = [];
    document.querySelectorAll('.bible-verse .bible-verse-lang').forEach(function(row) {
      if (!_multiSelectedRows.has(row)) return;
      var verse = row.closest('.bible-verse');
      var sec = parseInt(verse.dataset.section, 10);
      var flag = parseInt(verse.dataset.flag, 10) || 0;
      var txt = _getVerseText(row);
      var flagLabel = '';
      if (flag === 1) flagLabel = '上';
      else if (flag === 2) flagLabel = '下';
      else if (flag === 3) flagLabel = '中';
      lines.push(bookName + ' ' + _currentChapter + ':' + sec + flagLabel + '  ' + txt);
    });
    return lines.join('\n');
  }

  function _multiSelectFavorite() {
    var meta = getBookMeta(_currentBook);
    var bookName = meta ? meta.name : '';
    var count = 0;
    document.querySelectorAll('.bible-verse .bible-verse-lang').forEach(function(row) {
      if (!_multiSelectedRows.has(row)) return;
      var verse = row.closest('.bible-verse');
      var sec = parseInt(verse.dataset.section, 10);
      var flag = parseInt(verse.dataset.flag, 10) || 0;
      var vt = _getVerseText(row);
      if (!_isFavorite(_currentBook, _currentChapter, sec, flag)) {
        _addFavorite(_currentBook, bookName, _currentChapter, sec, flag, vt);
        count++;
      }
    });
    _showToast(_t('fav_added'));
    _updateFavoriteMarks();
    _exitMultiSelect();
  }

  function _multiSelectCopy() {
    var text = _getMultiSelectVerses();
    _copyToClipboard(text, function() {
      _showToast(_t('copied'));
    });
  }

  function _multiSelectShare() {
    var text = _getMultiSelectVerses();
    _shareText(text);
  }

  // 获取经文纯文本（长按菜单复用）
  function _getVerseText(verseEl) {
    var langEl = verseEl.classList.contains('bible-verse-lang') ? verseEl : verseEl.querySelector('.bible-verse-lang.primary');
    if (!langEl) langEl = verseEl.querySelector('.bible-verse-lang');
    if (!langEl) return '';
    var clone = langEl.cloneNode(true);
    clone.querySelectorAll('button, .fn-ref, .xref-ref, .sn-ref, .morph-ref, .verse-num').forEach(function(n) { n.remove(); });
    return (clone.textContent || '').trim();
  }
  function _showDetailOverlay(htmlContent, source, rawText) {
    var hideFooter = !rawText;
    var html = '<div class="verse-detail-card">'
      + '<div class="verse-detail-text">' + htmlContent + '</div>'
      + (hideFooter ? '' : '<div class="verse-detail-footer">'
      + '<span class="verse-detail-source">' + esc(source) + '</span>'
      + '<button class="verse-detail-copy">' + esc(_t('copy_all')) + '</button>'
      + '</div>')
      + '</div>';

    var dlg = window.CX.openDialog({
      id: 'verseDetailDialog',
      html: html
    });
    if (!dlg) return;

    // 复制
    var copyBtn = dlg.mask.querySelector('.verse-detail-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', function() {
        if (navigator.clipboard) {
          navigator.clipboard.writeText(rawText || '').then(function() {
            copyBtn.textContent = _t('copied');
            setTimeout(function() { copyBtn.textContent = _t('copy_all'); }, 1500);
          });
        } else {
          var ta = document.createElement('textarea');
          ta.value = rawText || '';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          copyBtn.textContent = _t('copied');
          setTimeout(function() { copyBtn.textContent = _t('copy_all'); }, 1500);
        }
      });
    }
  }

  // ══════════════════════════════════════════════════════════
  //  手势导航（左右滑动切换章节 — 使用 CXSwipeSlider 共享模块）
  // ══════════════════════════════════════════════════════════
  var _chapterCounts = {
    1:50,2:40,3:27,4:36,5:34,6:24,7:21,8:4,9:31,10:24,11:22,12:25,13:29,14:36,
    15:10,16:13,17:10,18:42,19:150,20:31,21:12,22:8,23:66,24:52,25:5,26:48,27:12,
    28:14,29:3,30:9,31:1,32:2,33:20,34:16,35:7,36:14,37:2,38:28,39:4,
    40:28,41:16,42:24,43:21,44:28,45:16,46:16,47:13,48:14,49:10,50:16,51:4,
    52:5,53:5,54:6,55:3,56:14,57:1,58:13,59:5,60:5,61:5,62:5,63:1,64:1,65:1,66:22
  };

  function _getChapterCount(bookIndex) {
    var cached = _bookDataCache[bookIndex];
    if (cached && cached.chapters) return cached.chapters.length;
    return _chapterCounts[bookIndex] || 10;
  }

  // 同步滑动容器高度：以中页真实内容高度作为 min-height 下限，并清除固定 height。
  // 关键点：
  //  1) 只设 min-height：内容后续变高（字体放大、注解展开）时容器能自动撑开，不会被固定 height 截断；
  //  2) 每次切章/切页都重设 min-height：避免「长章切到短章后残留旧章节高度」导致下拉到底出现大片空白。
  function _syncSliderHeight(wrapper, centerEl) {
    try {
      if (!wrapper) return;
      var cp = centerEl || wrapper.querySelector('.center-page');
      if (!cp) return;
      var h = cp.offsetHeight || 0;
      // centerPage 未布局（冷启动/已脱离 DOM）时不修改，保持原值等下一次测量
      if (h <= 0) return;
      if (wrapper.style.height) wrapper.style.height = '';
      if (parseInt(wrapper.style.minHeight, 10) !== h) {
        wrapper.style.minHeight = h + 'px';
      }
    } catch (e) { /* ignore */ }
  }

  // 用 ResizeObserver 持续跟随中页高度变化：字体调整、注解展开、图片晚加载、
  // 顶栏 padding 微调都会改变内容高度；不跟随则 min-height 残留旧值 → 底部空白，
  // 或固定 height 截断正文。仅在高度变化超过 1px 时写样式，避免抖动。
  var _centerPageRO = null;
  function _watchCenterPage(centerPage) {
    if (typeof ResizeObserver !== 'function') return;
    try {
      if (!_centerPageRO) {
        _centerPageRO = new ResizeObserver(function(entries) {
          var cp = entries[entries.length - 1] && entries[entries.length - 1].target;
          if (!cp) return;
          var wrapper = cp.parentNode;
          if (wrapper && wrapper.classList && wrapper.classList.contains('swipe-slider')) {
            _syncSliderHeight(wrapper, cp);
          }
        });
      }
      // 没有节点时不要 disconnect：setupSlider 可能因布局未就绪延迟重试，
      // 此时若提前断开观察，后续就再也不会跟随高度了
      if (!centerPage) return;
      _centerPageRO.disconnect();
      _centerPageRO.observe(centerPage);
    } catch (e) { /* ignore */ }
  }

  // 滚动到指定位置并钳制到当前文档可滚动上限，防止内容变短后滚出可见范围
  function _clampScrollTo(y) {
    var target = Math.max(0, y || 0);
    try {
      var _docH = document.documentElement ? document.documentElement.scrollHeight : 0;
      var _bodyH = document.body ? document.body.scrollHeight : 0;
      var _scrollH = Math.max(_docH, _bodyH);
      var _viewH = window.innerHeight || (document.documentElement ? document.documentElement.clientHeight : 0) || 0;
      target = Math.min(target, Math.max(0, _scrollH - _viewH));
    } catch (e) { /* ignore */ }
    window.scrollTo(0, target);
  }

  // 计算目标章节（返回 {book, chapter} 或 null）
  function _resolveChapter(delta) {
    if (!_currentBook || !_currentChapter) return null;
    var newBook = _currentBook;
    var newChapter = _currentChapter + delta;
    var totalChapters = _getChapterCount(newBook);
    if (newChapter > totalChapters) {
      if (newBook >= 66) return null;
      newBook++; newChapter = 1;
    } else if (newChapter < 1) {
      if (newBook <= 1) return null;
      newBook--; newChapter = _getChapterCount(newBook);
    }
    return { book: newBook, chapter: newChapter };
  }

  // 按钮调用的无动画导航：借鉴滑动翻页的就地更新逻辑，直接操作 DOM 避免顶栏闪烁
  function _navigateChapter(delta) {
    var target = _resolveChapter(delta);
    if (!target) return;

    var container = document.getElementById('app');
    var wrapper = container ? container.querySelector('.swipe-slider') : null;
    var centerEl = wrapper ? wrapper.querySelector('.center-page') : null;
    var leftEl = wrapper ? wrapper.querySelector('.left-page') : null;
    var rightEl = wrapper ? wrapper.querySelector('.right-page') : null;

    if (!wrapper || !centerEl) {
      // 无 slider（不应发生），fallback 到路由导航
      window.CXRouter && window.CXRouter.navigate('bible/' + target.book + '/' + target.chapter);
      return;
    }

    // ── 就地更新：与滑动翻页一致，不销毁/重建 slider ──
    _saveScrollPos(_currentBook, _currentChapter);
    var savedScroll = _getScrollPos(target.book, target.chapter);

    // 预加载目标书数据（若未缓存）
    if (!_bookDataCache[target.book]) loadBookData(target.book);

    // 更新中页内容
    var newCenterHtml = (_preRenderedHtml[target.book] && _preRenderedHtml[target.book][target.chapter])
      ? _preRenderedHtml[target.book][target.chapter]
      : _buildChapterInnerHtml(target.book, target.chapter);

    // 数据未就绪（跨书跳转时缓存未命中），fallback 到路由导航
    if (!newCenterHtml) {
      window.CXRouter && window.CXRouter.navigate('bible/' + target.book + '/' + target.chapter);
      return;
    }

    _currentBook = target.book;
    _currentChapter = target.chapter;
    addHistory(target.book, target.chapter);

    centerEl.innerHTML = newCenterHtml;
    if (centerEl.firstElementChild) {
      centerEl.firstElementChild.style.position = '';
      centerEl.firstElementChild.style.top = '';
    }

    // 更新侧页
    var newPrev = _resolveChapter(-1);
    leftEl.innerHTML = (newPrev && ((_preRenderedHtml[newPrev.book] && _preRenderedHtml[newPrev.book][newPrev.chapter])
      || _buildChapterInnerHtml(newPrev.book, newPrev.chapter))) || '';
    var ps = newPrev ? _getScrollPos(newPrev.book, newPrev.chapter) : 0;
    if (leftEl.firstElementChild) {
      leftEl.firstElementChild.style.position = 'relative';
      leftEl.firstElementChild.style.top = ps > 0 ? -ps + 'px' : '';
    }

    var newNext = _resolveChapter(1);
    rightEl.innerHTML = (newNext && ((_preRenderedHtml[newNext.book] && _preRenderedHtml[newNext.book][newNext.chapter])
      || _buildChapterInnerHtml(newNext.book, newNext.chapter))) || '';
    var ns = newNext ? _getScrollPos(newNext.book, newNext.chapter) : 0;
    if (rightEl.firstElementChild) {
      rightEl.firstElementChild.style.position = 'relative';
      rightEl.firstElementChild.style.top = ns > 0 ? -ns + 'px' : '';
    }

    // 重置 transform
    [centerEl, leftEl, rightEl].forEach(function(el) {
      if (!el) return;
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
    });

    // 高度修正 + 滚动恢复
    // 高度同步：只写 min-height 并清除固定 height —— 短章不会残留长章高度（底部空白），
    // 字体放大时容器也能随内容增高（固定 height 会截断内容）
    _syncSliderHeight(wrapper, centerEl);
    _clampScrollTo(savedScroll || 0);

    // 立即更新顶栏标题
    var chapterBar = document.getElementById('fixedChapterBar');
    var meta = getBookMeta(target.book);
    if (chapterBar && meta) {
      var titleEl = chapterBar.querySelector('.chapter-bar-title');
      if (titleEl) titleEl.textContent = meta.name + ' ' + target.chapter;
    }
    if (meta) {
      document.title = meta.name + ' ' + target.chapter;
      _initBibleSpeech(meta, target.chapter);
    }

    _precachAdjacentChapters();
    _setupScrollSave();

    // 更新 hash（replaceState 不触发路由重渲染）
    var newHash = '#/bible/' + target.book + '/' + target.chapter;
    if (window.location.hash !== newHash) {
      try {
        history.replaceState(null, '', newHash);
      } catch(e) {
        if (window.CX && window.CX.backStack && window.CX.backStack.skipNext) window.CX.backStack.skipNext();
        window.location.hash = newHash;
      }
    }
    if (window.CXSavePage) { try { window.CXSavePage(); } catch (e) {} }
  }

  // ── 滑动触发的导航（共享模块 touchEnd 调用）──
  function _animateSwipe(direction) {
    var target = _resolveChapter(direction);
    if (!target) return false;

    var container = document.getElementById('app');
    var wrapper = container ? container.querySelector('.swipe-slider') : null;
    if (!wrapper || !wrapper.querySelector('.center-page')) {
      // 无 slider，fallback 到路由导航
      window.CXRouter && window.CXRouter.navigate('bible/' + target.book + '/' + target.chapter);
      return true;
    }

    // 有 slider 时由共享模块处理动画，此处仅标记为需要动画
    return true;
  }

  // ── 滑动动画完成后的就地更新（共享模块 onSwipeComplete 回调）──
  function _animateSwipeCleanup(direction, centerEl, leftEl, rightEl, wrapper) {
    var target = _resolveChapter(direction);
    if (!target) return;

    // 跨书预载未完成时不能把旧正文挂在新章标题下，更不能拿它重新初始化朗读。
    var newCenterHtml = (_preRenderedHtml[target.book] && _preRenderedHtml[target.book][target.chapter])
      || _buildChapterInnerHtml(target.book, target.chapter);
    if (!newCenterHtml) {
      if (window.CXRouter) window.CXRouter.navigateReplace('bible/' + target.book + '/' + target.chapter);
      return;
    }
    _saveScrollPos(_currentBook, _currentChapter);

    var savedScroll = _getScrollPos(target.book, target.chapter);
    _currentBook = target.book;
    _currentChapter = target.chapter;
    addHistory(target.book, target.chapter);

    // ── 就地更新三页内容（不销毁/重建 slider）──
    if (direction === 1) {
      // 左滑→下一章：centerEl 保持中页位置，赋目标内容
      if (newCenterHtml) centerEl.innerHTML = newCenterHtml;
      if (centerEl.firstElementChild) {
        centerEl.firstElementChild.style.position = '';
        centerEl.firstElementChild.style.top = '';
      }

      // leftEl = 上一章（带滚动偏移）
      var newPrev = _resolveChapter(-1);
      leftEl.innerHTML = (newPrev && ((_preRenderedHtml[newPrev.book] && _preRenderedHtml[newPrev.book][newPrev.chapter])
        || _buildChapterInnerHtml(newPrev.book, newPrev.chapter))) || '';
      var cs = newPrev ? _getScrollPos(newPrev.book, newPrev.chapter) : 0;
      if (leftEl.firstElementChild) {
        leftEl.firstElementChild.style.position = 'relative';
        leftEl.firstElementChild.style.top = cs > 0 ? -cs + 'px' : '';
      }

      // rightEl = 下一章（带滚动偏移）
      var newNext = _resolveChapter(1);
      rightEl.innerHTML = (newNext && ((_preRenderedHtml[newNext.book] && _preRenderedHtml[newNext.book][newNext.chapter])
        || _buildChapterInnerHtml(newNext.book, newNext.chapter))) || '';
      var ns = newNext ? _getScrollPos(newNext.book, newNext.chapter) : 0;
      if (rightEl.firstElementChild) {
        rightEl.firstElementChild.style.position = 'relative';
        rightEl.firstElementChild.style.top = ns > 0 ? -ns + 'px' : '';
      }
    } else {
      // 右滑→上一章：centerEl 保持中页位置，赋目标内容
      if (newCenterHtml) centerEl.innerHTML = newCenterHtml;
      if (centerEl.firstElementChild) {
        centerEl.firstElementChild.style.position = '';
        centerEl.firstElementChild.style.top = '';
      }

      // leftEl = 上一章（带滚动偏移）
      var newPrev = _resolveChapter(-1);
      leftEl.innerHTML = (newPrev && ((_preRenderedHtml[newPrev.book] && _preRenderedHtml[newPrev.book][newPrev.chapter])
        || _buildChapterInnerHtml(newPrev.book, newPrev.chapter))) || '';
      var ps = newPrev ? _getScrollPos(newPrev.book, newPrev.chapter) : 0;
      if (leftEl.firstElementChild) {
        leftEl.firstElementChild.style.position = 'relative';
        leftEl.firstElementChild.style.top = ps > 0 ? -ps + 'px' : '';
      }

      // rightEl = 下一章（带滚动偏移）
      var newNext = _resolveChapter(1);
      rightEl.innerHTML = (newNext && ((_preRenderedHtml[newNext.book] && _preRenderedHtml[newNext.book][newNext.chapter])
        || _buildChapterInnerHtml(newNext.book, newNext.chapter))) || '';
      var ns = newNext ? _getScrollPos(newNext.book, newNext.chapter) : 0;
      if (rightEl.firstElementChild) {
        rightEl.firstElementChild.style.position = 'relative';
        rightEl.firstElementChild.style.top = ns > 0 ? -ns + 'px' : '';
      }
    }

    [centerEl, leftEl, rightEl].forEach(function(el) {
      if (!el) return;
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
    });

    // ── 滑动翻页后重新设置三页 .bible-reading 的 padding-top ──
    // innerHTML 替换后新 DOM 元素没有行内 paddingTop，需重新匹配章节栏高度
    try {
      var _acb = document.getElementById('fixedChapterBar');
      var _abh = _acb ? (_acb.offsetHeight || 0) : 0;
      if (_abh === 0) { var _arpb = document.querySelector('.rp-date-bar'); _abh = _arpb ? (_arpb.offsetHeight || 0) : 0; }
      if (_abh > 0) {
        [centerEl, leftEl, rightEl].forEach(function(el) {
          if (!el) return;
          var _r = el.querySelector('.bible-reading');
          if (_r) _r.style.paddingTop = _abh + 'px';
        });
      }
    } catch(_ae) {}

    // 高度同步：只写 min-height 并清除固定 height —— 短章不会残留长章高度（底部空白），
    // 字体放大时容器也能随内容增高（固定 height 会截断内容）
    _syncSliderHeight(wrapper, centerEl);
    _clampScrollTo(savedScroll || 0);

    _setupScrollSave();

    var chapterBar = document.getElementById('fixedChapterBar');
    var meta = getBookMeta(target.book);
    if (chapterBar && meta) {
      var titleEl = chapterBar.querySelector('.chapter-bar-title');
      if (titleEl) titleEl.textContent = meta.name + ' ' + target.chapter;
    }
    if (meta) {
      document.title = meta.name + ' ' + target.chapter;
      _initBibleSpeech(meta, target.chapter);
    }

    _precachAdjacentChapters();

    // 滑动翻页后恢复划线标记（DOM 重建后需重新应用高亮）
    if (window.CXHighlight && window.CXHighlight.redoHighlights) {
      try { window.CXHighlight.redoHighlights(); } catch(e) { console.warn('[CXBible] restore highlights after swipe failed:', e); }
    }

    // 滑动翻页后更新收藏标记
    _updateFavoriteMarks();

    var newHash = '#/bible/' + target.book + '/' + target.chapter;
    if (window.location.hash !== newHash) {
      try {
        history.replaceState(null, '', newHash);
      } catch(e) {
        if (window.CX && window.CX.backStack && window.CX.backStack.skipNext) window.CX.backStack.skipNext();
        window.location.hash = newHash;
      }
    }
    // 滑动翻页走 replaceState（不触发 hashchange），主动持久化当前页，
    // 确保 cx_last_page 与阅读历史同步，冷启动能恢复到最后翻到的章节。
    if (window.CXSavePage) { try { window.CXSavePage(); } catch (e) {} }
  }

  // ── 初始化共享滑动模块配置（每次渲染圣经页时调用，确保配置不被读经计划覆盖）──
  function _initSwipeConfig() {
    if (!window.CXSwipeSlider) return;
    var generation = _renderGen;
    CXSwipeSlider.init({
      containerId: 'app',
      contentSelector: '.bible-reading',
      ignoreSelectors: 'button, a, input, #verseDetailDialog, .bible-drawer, .more-menu',
      isPage: function() {
        return !document.body.classList.contains('cx-reading-plan-page');
      },
      resolveDelta: function(delta) {
        return _resolveChapter(delta);
      },
      getPreRenderedHtml: function(target) {
        return (_preRenderedHtml[target.book] && _preRenderedHtml[target.book][target.chapter]) || '';
      },
      buildSidePage: function(pageEl, html, target) {
        pageEl.innerHTML = html;
        var scrollPos = _getScrollPos(target.book, target.chapter);
        if (scrollPos > 0 && pageEl.firstElementChild) {
          pageEl.firstElementChild.style.position = 'relative';
          pageEl.firstElementChild.style.top = -scrollPos + 'px';
        }
        // 动态设置侧页 .bible-reading 的 padding-top
        var _cb4 = document.getElementById('fixedChapterBar');
        var _bh4 = _cb4 ? (_cb4.offsetHeight || 0) : 0;
        // 读经计划页：fixedChapterBar 隐藏，需查找 .rp-date-bar
        if (_bh4 === 0) {
          var _rpBar = document.querySelector('.rp-date-bar');
          _bh4 = _rpBar ? (_rpBar.offsetHeight || 0) : 0;
        }
        if (_bh4 > 0 && pageEl.firstElementChild && pageEl.firstElementChild.classList.contains('bible-reading')) {
          pageEl.firstElementChild.style.paddingTop = _bh4 + 'px';
        }
      },
      getDamping: function(dx) {
        var atStart = (_currentBook <= 1 && _currentChapter <= 1 && dx > 0);
        var atEnd = (_currentBook >= 66 && _currentChapter >= _getChapterCount(66) && dx < 0);
        if (atStart || atEnd) return 0;
        return dx;
      },
      onTouchStart: function() {
        try {
          var prev = _resolveChapter(-1);
          var next = _resolveChapter(1);
          if (prev && !_bookDataCache[prev.book]) loadBookData(prev.book);
          if (next && !_bookDataCache[next.book]) loadBookData(next.book);
        } catch(e) { /* ignore */ }
      },
      onSwipeComplete: function(direction, centerEl, leftEl, rightEl, wrapper) {
        if (generation !== _renderGen || !centerEl || !centerEl.isConnected) return;
        _animateSwipeCleanup(direction, centerEl, leftEl, rightEl, wrapper);
      },
      onSliderCreated: function(wrapper) {
        // setupSlider 可能因冷启动/布局未就绪延迟重试，创建成功后在此统一挂高度跟随
        _watchCenterPage(wrapper.querySelector('.center-page'));
      }
    });
  }


  // ══════════════════════════════════════════════════════════
  //  更多菜单（侧面板模式，复用 .theme-panel 样式）
  // ══════════════════════════════════════════════════════════
  var _morePanelInited = false;
  var _morePanelInBackStack = false;
  var _morePanelBackFn = null;
  var _morePanelLockCleanup = null;

  function _ensureMorePanel() {
    if (_morePanelInited) return;
    _morePanelInited = true;
    // 创建遮罩层
    var moreOverlay = document.createElement('div');
    moreOverlay.className = 'theme-panel-overlay';
    moreOverlay.id = 'morePanelOverlay';
    moreOverlay.addEventListener('touchend', function(e) {
      e.preventDefault(); e.stopPropagation(); _toggleMorePanel();
    }, { passive: false });
    moreOverlay.addEventListener('click', function(e) {
      e.preventDefault(); e.stopPropagation(); _toggleMorePanel();
    });
    document.body.appendChild(moreOverlay);
    // 创建面板
    var morePanel = document.createElement('div');
    morePanel.className = 'theme-panel';
    morePanel.id = 'morePanel';
    document.body.appendChild(morePanel);
  }

  function _buildMorePanelHTML() {
    var html = '';
    // header
    html += '<div class="theme-panel-header">';
    html += '<div class="theme-panel-title">更多</div>';
    html += '<button class="theme-panel-close" onclick="window.CX._toggleMorePanel()">×</button>';
    html += '</div>';

    // ── 阅读工具 section ──
    html += '<div class="theme-section">';
    html += '<div class="theme-section-title">阅读工具</div>';
    html += '<div class="more-menu-item" data-action="charts" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-bottom:1px solid var(--border,#eee)">';
    html += '<span style="font-size:18px">📊</span><span>' + esc(_t('reading_stats')) + '</span></div>';
    html += '<div class="more-menu-item" data-action="illustrations" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer">';
    html += '<span style="font-size:18px">🖼️</span><span>' + esc(_t('bible_illustrations')) + '</span></div>';
    html += '</div>';

    // ── 本书 section（条件显示）──
    if (_currentBook) {
      html += '<div class="theme-section">';
      html += '<div class="theme-section-title">本书</div>';
      html += '<div class="more-menu-item" data-action="bookIntro" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-bottom:1px solid var(--border,#eee)">';
      html += '<span style="font-size:18px">📖</span><span>' + esc(_t('view_book_intro')) + '</span></div>';
      html += '<div class="more-menu-item" data-action="bookOutline" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer">';
      html += '<span style="font-size:18px">📋</span><span>' + esc(_t('view_book_outline')) + '</span></div>';
      html += '</div>';
    }

    // ── 帮助与支持 section ──
    var _ua = navigator.userAgent;
    var _isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    var _isAndroid = /Android/i.test(_ua);
    var _isStandalone = window.CX && window.CX.isStandalonePWA ? window.CX.isStandalonePWA()
      : navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

    html += '<div class="theme-section">';
    html += '<div class="theme-section-title">帮助与支持</div>';
    html += '<div class="more-menu-item" data-action="help" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-bottom:1px solid var(--border,#eee)">';
    html += '<span style="font-size:18px">📖</span><span>' + esc(_t('user_guide')) + '</span></div>';
    html += '<div class="more-menu-item" data-action="clearData" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-bottom:1px solid var(--border,#eee)">';
    html += '<span style="font-size:18px">🧹</span><span>清理数据</span></div>';
    html += '<div class="more-menu-item" data-action="feedback" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-bottom:1px solid var(--border,#eee)';
    html += '">';
    html += '<span style="font-size:18px">💬</span><span>问题反馈</span></div>';
    // 顾念微工：始终渲染但初始隐藏，远程获取 version.json 后按 sponsor.enable 决定显示
    html += '<div class="more-menu-item" data-action="sponsor" id="cxSponsorMenuItem" style="display:none;padding:10px 0;align-items:center;gap:12px;font-size:15px;cursor:pointer;border-top:1px solid var(--border,#eee)">';
    html += '<span style="font-size:18px">❤️</span><span>顾念微工</span></div>';
    html += '</div>';

    // ── 安装与更新 section（条件显示）──
    var _showInstall = window.CX && window.CX.canInstallPWA && window.CX.canInstallPWA();
    var _showApk = _isAndroid && !_isCapacitor;
    var _showUpdate = _isCapacitor || (_isStandalone && ('caches' in window));
    if (_showInstall || _showApk || _showUpdate) {
      html += '<div class="theme-section">';
      html += '<div class="theme-section-title">安装与更新</div>';
      var _installItems = [];
      if (_showInstall) {
        _installItems.push('<div class="more-menu-item" id="installBtn" data-action="install" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer">'
          + '<span style="font-size:18px">📲</span><span>发送桌面</span></div>');
      }
      if (_showApk) {
        _installItems.push('<div class="more-menu-item" data-action="androidApk" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer">'
          + '<span style="font-size:18px">📱</span><span>安卓APK</span></div>');
      }
      if (_showUpdate) {
        _installItems.push('<div class="more-menu-item" data-action="checkUpdate" style="padding:10px 0;display:flex;align-items:center;gap:12px;font-size:15px;cursor:pointer">'
          + '<span style="font-size:18px">🔄</span><span>检查更新</span></div>');
      }
      // 添加 border-bottom 到除最后一项外的所有项
      for (var i = 0; i < _installItems.length; i++) {
        if (i < _installItems.length - 1) {
          _installItems[i] = _installItems[i].replace('cursor:pointer"', 'cursor:pointer;border-bottom:1px solid var(--border,#eee)"');
        }
        html += _installItems[i];
      }
      html += '</div>';
    }

    // ── 偏好设置 section ──
    html += '<div class="theme-section">';
    html += '<div class="theme-section-title">偏好设置</div>';
    // 自动检查更新 toggle（统一热更后各环境均可用）
    if (true) {
      var _autoChecked = false;
      try {
        if (window.CXHotUpdate && typeof window.CXHotUpdate.getAutoCheckSetting === 'function') {
          _autoChecked = !!window.CXHotUpdate.getAutoCheckSetting();
        } else {
          _autoChecked = localStorage.getItem('cx_auto_check_update') === '1';
        }
      } catch(e) {}
      html += '<div style="padding:10px 0;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--border,#eee)">';
      html += '<div style="display:flex;align-items:center;gap:12px"><span style="font-size:18px">⚙️</span><div>';
      html += '<div style="font-size:15px">自动检查更新</div>';
      html += '</div></div>';
      html += '<label class="pref-toggle" style="position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0">';
      html += '<input type="checkbox" id="moreAutoCheckToggle"' + (_autoChecked ? ' checked' : '') + ' style="opacity:0;width:0;height:0">';
      html += '<span class="pref-toggle-slider" style="position:absolute;cursor:pointer;top:0;left:0;right:0;bottom:0;border-radius:24px;transition:.3s"></span>';
      html += '</label></div>';
    }
    // 开发者模式 toggle
    var _devChecked = false;
    try { _devChecked = localStorage.getItem('cx_dev_mode') === '1'; } catch(e) {}
      html += '<div style="padding:10px 0;display:flex;align-items:center;justify-content:space-between">';
      html += '<div style="display:flex;align-items:center;gap:12px"><span style="font-size:18px">🔧</span><div>';
      html += '<div style="font-size:15px">开发者模式</div>';
    html += '</div></div>';
    html += '<label class="pref-toggle" style="position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0">';
    html += '<input type="checkbox" id="moreDevModeToggle"' + (_devChecked ? ' checked' : '') + ' style="opacity:0;width:0;height:0">';
    html += '<span class="pref-toggle-slider" style="position:absolute;cursor:pointer;top:0;left:0;right:0;bottom:0;border-radius:24px;transition:.3s"></span>';
    html += '</label></div>';
    html += '</div>';

    return html;
  }

  function _closeMorePanelInternal() {
    var panel = document.getElementById('morePanel');
    var overlay = document.getElementById('morePanelOverlay');
    if (panel) panel.classList.remove('show');
    if (overlay) overlay.classList.remove('show');
    if (window.CX && window.CX.unlockPageScroll) {
      window.CX.unlockPageScroll();
    } else {
      document.documentElement.classList.remove('cx-scroll-locked');
      document.body.classList.remove('cx-scroll-locked');
    }
    if (_morePanelLockCleanup) { _morePanelLockCleanup(); _morePanelLockCleanup = null; }
  }

  function _toggleMorePanel() {
    var panel = document.getElementById('morePanel');
    var overlay = document.getElementById('morePanelOverlay');
    if (!panel) return;
    var willShow = !panel.classList.contains('show');
    if (willShow) {
      // 重建 HTML（条件项可能变化）
      panel.innerHTML = _buildMorePanelHTML();
      _bindMorePanelEvents(panel);
      // sponsor 按钮：CX_SPONSOR 可能早于面板 DOM 就已设置，面板重建后按
      // 「开放时间窗 + 累计使用时长」重新判定显隐（与 cx 项目一致）
      if (window.CX && window.CX.evaluateSponsor) {
        window.CX.evaluateSponsor();
      } else if (window.CX_SPONSOR && window.CX_SPONSOR.enable) {
        var sponsorEl = document.getElementById('cxSponsorMenuItem');
        if (sponsorEl) sponsorEl.style.display = 'flex';
      }
      panel.classList.add('show');
      if (overlay) overlay.classList.add('show');
      if (window.CX && window.CX.lockPageScroll) {
        window.CX.lockPageScroll();
      } else {
        document.documentElement.classList.add('cx-scroll-locked');
        document.body.classList.add('cx-scroll-locked');
      }
      if (window.CX && window.CX.lockOverlayScroll && !_morePanelLockCleanup) {
        _morePanelLockCleanup = window.CX.lockOverlayScroll(overlay, function() { _toggleMorePanel(); });
      }
      _morePanelInBackStack = true;
      _morePanelBackFn = function() {
        _morePanelInBackStack = false;
        _closeMorePanelInternal();
      };
      window.CX.backStack.push(_morePanelBackFn);
    } else {
      _closeMorePanelInternal();
      if (_morePanelInBackStack) {
        _morePanelInBackStack = false;
        if (_morePanelBackFn && window.CX.backStack.remove) {
          window.CX.backStack.remove(_morePanelBackFn);
        } else {
          window.CX.backStack.pop();
        }
      }
    }
  }

  function _bindMorePanelEvents(panel) {
    // 菜单项点击
    var items = panel.querySelectorAll('.more-menu-item');
    items.forEach(function(item) {
      item.addEventListener('click', function() {
        var action = this.dataset.action;
        // 浏览器安装提示必须保留本次点击的用户手势。
        if (action === 'install') { window.CX.installPWA(); return; }
        // 关闭面板
        _toggleMorePanel();
        // 用 rAF 代替 320ms 固定延时：面板关闭动画已启动，
        // rAF 等下一帧渲染后立即执行，体感延迟大幅降低
        requestAnimationFrame(function() {
          _executeMoreAction(action);
        });
      });
    });
    // 自动检查更新 toggle
    var autoToggle = panel.querySelector('#moreAutoCheckToggle');
    if (autoToggle) {
      autoToggle.addEventListener('change', function() {
        var on = this.checked;
        try {
          if (window.CXHotUpdate && typeof window.CXHotUpdate.setAutoCheckSetting === 'function') {
            window.CXHotUpdate.setAutoCheckSetting(on);
          } else if (on) {
            localStorage.setItem('cx_auto_check_update', '1');
          } else {
            localStorage.removeItem('cx_auto_check_update');
          }
        } catch(e) {}
      });
    }
    // 开发者模式 toggle
    var devToggle = panel.querySelector('#moreDevModeToggle');
    if (devToggle) {
      devToggle.addEventListener('change', function() {
        var on = this.checked;
        try { localStorage.setItem('cx_dev_mode', on ? '1' : '0'); } catch(e) {}
        if (on && window.CXDevConsole) window.CXDevConsole.init();
        else if (!on && window.CXDevConsole) window.CXDevConsole.destroy();
      });
    }
  }

  function _executeMoreAction(action) {
    var _isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

    if (action === 'charts') {
      if (window.CXRouter) window.CXRouter.navigate('charts');
    } else if (action === 'illustrations') {
      if (window.CXRouter) window.CXRouter.navigate('illustrations');
    } else if (action === 'help') {
      _showDetailOverlay(
        '<div style="line-height:1.8;font-size:14px">'
        + '<p>' + esc(_t('guide_books')) + '</p>'
        + '<p>' + esc(_t('guide_tts')) + '</p>'
        + '<p>' + esc(_t('guide_font')) + '</p>'
        + '<p>' + esc(_t('guide_outline')) + '</p>'
        + '<p>' + esc(_t('guide_fav')) + '</p>'
        + '</div>',
        _t('user_guide'),
        ''
      );
    } else if (action === 'bookIntro') {
      var introMeta = getBookMeta(_currentBook);
      function showBookIntro() {
        var introHtml = _renderMetadata(null, null, _currentBook);
        var introTitle = (introMeta.name || '') + ' - ' + _t('view_book_intro');
        if (introHtml) {
          var introRawText = introHtml.replace(/<[^>]*>/g, '').trim();
          _showDetailOverlay(introHtml, introTitle, introRawText);
        } else {
          _showDetailOverlay('<div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('no_data')) + '</div>', introTitle, '');
        }
      }
      if (_introData) {
        showBookIntro();
      } else {
        loadBibleIntro().then(showBookIntro);
      }
    } else if (action === 'bookOutline') {
      var outlineMeta = getBookMeta(_currentBook);
      function showBookOutline() {
        var outlineData = _outlinesData ? _outlinesData[String(_currentBook)] : null;
        var outlineHtml = '';
        if (outlineData) {
          var chapters = Object.keys(outlineData).sort(function(a, b) { return parseInt(a) - parseInt(b); });
          outlineHtml += '<div class="book-outline">';
          chapters.forEach(function(ch) {
            outlineHtml += '<div class="book-outline-chapter">';
            outlineHtml += '<div class="book-outline-chapter-title">' + esc(_tf('chapter_n', {n: ch})) + '</div>';
            var items = outlineData[ch];
            if (Array.isArray(items)) {
              items.forEach(function(item) {
                var title = (typeof item === 'string') ? item : (item.title || item.text || '');
                var ref = (typeof item === 'object' && item.ref) ? item.ref : '';
                // level 1-6 分别对应大点、中点、小点及其子项，用于区分字号与缩进
                var rawLevel = (typeof item === 'object' && item.level) ? item.level : 1;
                var lvl = Math.max(1, Math.min(parseInt(rawLevel, 10) || 1, 6));
                outlineHtml += '<div class="book-outline-item book-outline-level-' + lvl + '">';
                outlineHtml += esc(title);
                if (ref) outlineHtml += ' <span class="book-outline-ref">(' + esc(ref) + ')</span>';
                outlineHtml += '</div>';
              });
            }
            outlineHtml += '</div>';
          });
          outlineHtml += '</div>';
        }
        if (!outlineHtml) {
          outlineHtml = '<div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('no_data')) + '</div>';
        }
        var outlineRawText = outlineHtml.replace(/<[^>]*>/g, '').trim();
        _showDetailOverlay(outlineHtml, (outlineMeta.name || '') + ' - ' + _t('view_book_outline'), outlineRawText);
      }
      if (_outlinesData) {
        showBookOutline();
      } else {
        loadBibleOutlines().then(showBookOutline);
      }
    } else if (action === 'clearData') {
      if (window.CX && window.CX.clearData) { window.CX.clearData(); }
      else if (window.CX && window.CX.showClearDialog) { window.CX.showClearDialog(); }
    } else if (action === 'androidApk') {
      if (window.CX && window.CX.downloadApk) { window.CX.downloadApk(); }
      else {
        var root = window.CX_ROOT || './';
        fetch(root + 'version.json?t=' + Date.now(), { cache: 'no-cache' })
          .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(function(v) {
            var f = v.apk_file || ('bible-v' + (v.apk_version || v.version) + '.apk');
            window.open(root + f, '_blank');
          })
          .catch(function(e) { alert('获取失败: ' + e.message); });
      }
    } else if (action === 'checkUpdate') {
      if (window.BK) window.BK._manualCheckActive = true;
      if (_isCapacitor && window.AppUpdate && window.AppUpdate.showCloudflareUpdateDialog) {
        window.AppUpdate.showCloudflareUpdateDialog();
      } else if (window.AppUpdate && window.AppUpdate.showPwaUpdateDialog) {
        window.AppUpdate.showPwaUpdateDialog({ root: window.CX_ROOT || './' });
      }
      // 检查更新时同步刷新 sponsor 配置（version.json 中的 sponsor.enable 覆盖本地）
      _fetchSponsorConfig();
      // 延迟重置，确保内部异步 fetch 能读到 _manualCheckActive=true
      setTimeout(function() { if (window.BK) BK._manualCheckActive = false; }, 10000);
    } else if (action === 'feedback') {
      if (window.CX && window.CX.showFeedbackDialog) window.CX.showFeedbackDialog();
    } else if (action === 'sponsor') {
      // 赞助图延迟获取：关闭自动更新时首次点击按需拉取
      if (window.CX_SPONSOR && window.CX_SPONSOR._deferred) {
if (window.BK) window.BK._manualCheckActive = true;
          _fetchSponsorConfig().then(function() {
          if (window.BK) window.BK._manualCheckActive = false;
          // fetch 完成后 CX_SPONSOR 已更新，加载二维码图片到已打开的弹窗
          var sp = window.CX_SPONSOR || {};
          if (sp.wxQr || sp.zfbQr) {
            delete sp._deferred;
            if (window.CX && window.CX._loadSponsorQrImage) {
              window.CX._loadSponsorQrImage(sp.wxQr ? 'wx' : 'zfb');
            }
          }
        });
      }
      if (window.CX && window.CX.showSponsorDialog) window.CX.showSponsorDialog();
    }
  }

  function showMore() {
    _ensureMorePanel();
    _toggleMorePanel();
  }

  // ══════════════════════════════════════════════════════════
  //  设置面板
  // ══════════════════════════════════════════════════════════
  function renderSettings() {
    var container = document.getElementById('app');
    if (!container) return;
    window._cxShowApp();
    _hideBibleSpeechBar();
    var chapterBar = document.getElementById('fixedChapterBar');
    if (chapterBar) chapterBar.style.display = 'none';

    // 注意：设置面板实际走 theme-toggle.js 的侧面板弹框（已通过 backStack 处理返回键）
    // renderSettings() 是遗留代码，不再使用

    // 确保版本元数据已加载
    loadVersionsMeta().then(function() {
      _renderSettingsInner(container);
    });
  }
  
  function _renderSettingsInner(container) {
    var html = '<div class="settings-panel">';
    html += '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>';
    html += '<h2 style="text-align:center;margin:12px 0 20px;color:var(--heading,#2C1810)">' + esc(_t('settings')) + '</h2>';
  
    // 主题选择
    html += '<div class="settings-section">';
    html += '<div class="settings-section-title">' + esc(_t('reading_theme')) + '</div>';
    html += '<div class="theme-selector">';
    var themes = [
      { value: 'gray-white', label: _t('theme_gray_white') },
      { value: 'warm-yellow', label: _t('theme_warm_yellow') },
      { value: 'light-yellow', label: _t('theme_light_yellow') },
      { value: 'dark-gray', label: _t('theme_dark_gray') },
      { value: 'night', label: _t('theme_night') }
    ];
    var currentTheme = '';
    try { currentTheme = localStorage.getItem('readingTheme') || 'gray-white'; } catch(e) { currentTheme = 'gray-white'; }
    themes.forEach(function(t) {
      html += '<div class="theme-swatch' + (currentTheme === t.value ? ' active' : '') + '" data-theme-value="' + t.value + '">' + t.label + '</div>';
    });
    html += '</div></div>';
  
    // 字号滑块
    var fontSize = 18;
    try { fontSize = parseInt(localStorage.getItem('bibleFontSize') || '18'); } catch(e) {}
    html += '<div class="settings-section">';
    html += '<div class="settings-section-title">' + esc(_t('font_size')) + '</div>';
    html += '<div class="font-size-slider-container">';
    html += '<span class="slider-label small">A</span>';
    html += '<input type="range" class="font-size-slider" min="14" max="28" value="' + fontSize + '" id="bibleFontSizeSlider" />';
    html += '<span class="slider-label large">A</span>';
    html += '</div></div>';
  
    // 显示语言 checkbox 组
    if (_availableVersions.length > 0) {
      html += '<div class="settings-section">';
      html += '<div class="settings-section-title">' + esc(_t('display_languages')) + '</div>';
      html += '<div class="language-checkboxes">';
      var _kjvActive = _activeVersions.indexOf('en-kjv') !== -1;
      _availableVersions.forEach(function(ver) {
        // he-orig 和 he-el 均仅 KJV 激活时可选
        if ((ver.lang === 'he-orig' || ver.lang === 'he-el') && !_kjvActive) return;
        var isActive = _activeVersions.indexOf(ver.lang) !== -1;
        html += '<label class="language-checkbox">';
        html += '<input type="checkbox" data-lang="' + esc(ver.lang) + '"';
        if (isActive) html += ' checked';
        if (!isActive && _activeVersions.length >= 6) html += ' disabled';
        html += ' />';
        // 优先使用 i18n 翻译的版本名，fallback 到 ver.label
        var _verKey = 'version_' + ver.lang.replace(/-/g, '_');
        var _verLabel = (window.CXI18n && window.CXI18n.t) ? window.CXI18n.t(_verKey) : ver.lang;
        if (_verLabel === _verKey) _verLabel = ver.label; // key 不存在时 fallback
        html += '<span>' + esc(_verLabel) + '</span>';
        
        html += '</label>';
      });
      html += '</div></div>';
    }
  
    // ── 主语言（决定每日读经、书卷简介/主题/纲目的语言） ──
    {
      var _primaryLang = getPrimaryLang();
      var _primaryCandidates = _activeVersions.slice();
      if (_primaryCandidates.indexOf('zh-rcv') === -1) _primaryCandidates.push('zh-rcv');
      html += '<div class="settings-section">';
      html += '<div class="settings-section-title">主语言</div>';
      html += '<div class="lang-order-hint" style="font-size:14px;color:var(--text-muted,#999);padding:0 12px 8px">每日读经、书卷简介/主题/纲目等内容将按主语言显示</div>';
      html += '<div class="primary-lang-list">';
      _primaryCandidates.forEach(function(lang) {
        var verKey = 'version_' + lang.replace(/-/g, '_');
        var verLabel = _t(verKey);
        if (verLabel === verKey) {
          for (var ai = 0; ai < _availableVersions.length; ai++) {
            if (_availableVersions[ai].lang === lang) { verLabel = _availableVersions[ai].label; break; }
          }
        }
        html += '<label class="language-checkbox">';
        html += '<input type="radio" name="biblePrimaryLang" value="' + esc(lang) + '"' + (_primaryLang === lang ? ' checked' : '') + ' />';
        html += '<span>' + esc(verLabel) + (_primaryLang === lang ? '（当前主语言）' : '') + '</span>';
        html += '</label>';
      });
      html += '</div></div>';
    }

    // ── 语言版本管理（主版本内置；其余版本内置/已缓存/可下载）──
    if (_availableVersions.length > 1) {
      html += '<div class="settings-section">';
      html += '<div class="settings-section-title">' + esc(_t('lang_pack_manager')) + '</div>';
      html += '<div class="lang-pack-list" id="langPackList">';
      _availableVersions.forEach(function(ver) {
        var verKey = 'version_' + ver.lang.replace(/-/g, '_');
        var verLabel = _t(verKey);
        if (verLabel === verKey) verLabel = ver.label;
        // 状态：主版本/内置 → 内置；已下载 → 已下载；其余 → 可下载
        var isPrimaryVer = ver.lang === 'zh-rcv';
        var isBundled = ver.bundled === true;
        var isInstalledVer = isPrimaryVer || isBundled ||
          (window.CXLanguagePack && window.CXLanguagePack.isInstalled && window.CXLanguagePack.isInstalled(ver.lang));
        var badgeKey = isInstalledVer ? 'lang_pack_bundled' : 'lang_pack_available';
        if (!isPrimaryVer && !isBundled && isInstalledVer) badgeKey = 'lang_pack_downloaded';
        var sizeTxt = (ver.size && !isPrimaryVer && !isBundled && !isInstalledVer && ver.size > 0)
          ? ' · ' + esc(_t('lang_pack_size_mb').replace('{n}', ver.size)) : '';
        html += '<div class="lang-pack-item" data-lang="' + esc(ver.lang) + '">';
        html += '<div class="lang-pack-info">';
        html += '<span class="lang-pack-name">' + esc(verLabel) + '</span>';
        html += '<span class="lang-badge' + (isInstalledVer ? ' bundled' : '') + '">' + esc(_t(badgeKey)) + sizeTxt + '</span>';
        html += '</div></div>';
      });
      html += '</div></div>';
    }

    // 显示顺序（当有 2 个以上激活版本时显示）
    if (_activeVersions.length > 1) {
      html += '<div class="settings-section">';
      html += '<div class="settings-section-title">' + esc(_t('lang_display_order')) + '</div>';
      html += '<div class="lang-order-hint" style="font-size:14px;color:var(--text-muted,#999);padding:0 12px 8px">' + esc(_t('lang_display_order_hint')) + '</div>';
      html += '<div class="lang-order-list">';
      // 按当前排序显示（激活列表即显示顺序）
      var orderedAll = _activeVersions.slice();
      orderedAll.forEach(function(lang, idx) {
        var verKey = 'version_' + lang.replace(/-/g, '_');
        var verLabel = _t(verKey);
        if (verLabel === verKey) {
          for (var ai = 0; ai < _availableVersions.length; ai++) {
            if (_availableVersions[ai].lang === lang) { verLabel = _availableVersions[ai].label; break; }
          }
        }
        html += '<div class="lang-order-item" data-lang="' + esc(lang) + '" data-idx="' + idx + '">';
        html += '<span class="lang-order-name">' + esc(verLabel) + '</span>';
        html += '<div class="lang-order-btns">';
        if (idx > 0) html += '<button class="lang-order-btn lang-move-up-btn" data-lang="' + esc(lang) + '" data-dir="up">↑ ' + esc(_t('lang_move_up')) + '</button>';
        if (idx < orderedAll.length - 1) html += '<button class="lang-order-btn lang-move-down-btn" data-lang="' + esc(lang) + '" data-dir="down">↓ ' + esc(_t('lang_move_down')) + '</button>';
        html += '</div></div>';
      });
      html += '</div></div>';
    }
  
    // 内容开关
    html += '<div class="settings-section">';
    html += '<div class="settings-section-title">' + esc(_t('display_content')) + '</div>';
    html += '<div class="content-toggles">';
    var toggleItems = [
      { key: 'showVerseDivider', label: _t('toggle_divider') }
    ];
    toggleItems.forEach(function(item) {
      html += '<div class="content-toggle">';
      html += '<span class="content-toggle-label">' + esc(item.label) + '</span>';
      html += '<label class="toggle-switch">';
      html += '<input type="checkbox" data-toggle="' + item.key + '"' + (_toggles[item.key] ? ' checked' : '') + ' />';
      html += '<span class="toggle-slider"></span>';
      html += '</label>';
      html += '</div>';
    });
    html += '</div></div>';
  
    html += '</div>';
    container.innerHTML = html;
  
    _bindSettingsEvents();
  }

  function _bindSettingsEvents() {
    // 主题切换
    document.querySelectorAll('.theme-swatch').forEach(function(swatch) {
      swatch.addEventListener('click', function() {
        var theme = this.dataset.themeValue;
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('readingTheme', theme); } catch(e) {}
        document.querySelectorAll('.theme-swatch').forEach(function(s) { s.classList.remove('active'); });
        this.classList.add('active');
        // 同步更新 meta theme-color
        var metaTheme = document.querySelector('meta[name="theme-color"]');
        var colorMap = {
          'gray-white': '#FAF8F5',
          'light-yellow': '#F6F0DA',
          'warm-yellow': '#F6F3EB',
          'dark-gray': '#3D3B38',
          'night': '#1E1C1A'
        };
        if (metaTheme) metaTheme.setAttribute('content', colorMap[theme] || '#FFFFFF');
      });
    });

    // 字号滑块
    var slider = document.getElementById('bibleFontSizeSlider');
    if (slider) {
      slider.addEventListener('input', function() {
        var size = parseInt(this.value);
        document.documentElement.style.setProperty('--bible-font-size', size + 'px');
        try {
          localStorage.setItem('bibleFontSize', String(size));
        } catch(e) {}
      });
    }

    // 内容开关
    document.querySelectorAll('[data-toggle]').forEach(function(input) {
      input.addEventListener('change', function() {
        var key = this.dataset.toggle;
        _toggles[key] = this.checked;
        saveToggles();
        // 切换后立即重新渲染当前阅读视图
        if (_currentBook && _currentChapter) {
          renderBibleView(_currentBook, _currentChapter, true);
        }
      });
    });

    // 语言 checkbox 变更（所有版本已内置，直接切换显示）
    document.querySelectorAll('.language-checkbox input[data-lang]').forEach(function(input) {
      input.addEventListener('change', function() {
        var lang = this.dataset.lang;
        var idx = _activeVersions.indexOf(lang);
        if (this.checked && idx === -1) {
          if (_activeVersions.length >= 6) {
            this.checked = false;
            return;
          }
          _activeVersions.push(lang);
        } else if (!this.checked && idx !== -1) {
          _activeVersions.splice(idx, 1);
        }
        // KJV 取消激活时，自动移除 he-orig 和 he-el（均依赖 KJV）
        if (lang === 'en-kjv' && !this.checked) {
          ['he-orig', 'he-el'].forEach(function(origLang) {
            var origIdx = _activeVersions.indexOf(origLang);
            if (origIdx !== -1) _activeVersions.splice(origIdx, 1);
          });
        }
        saveActiveVersions();
        // 显示顺序以激活列表为准，直接镜像（第 1 位即主版本）
        _syncLangOrder();
        // 版本可见性可能变化（he-orig/he-el 依赖 KJV），重新渲染设置面板
        _renderSettingsInner(document.getElementById('app'));
        // 若当前在阅读页，停止朗读后重新加载数据并刷新视图（不记录历史）
        _stopTTSIfPlaying();
        if (_currentBook && _currentChapter) {
          renderBibleView(_currentBook, _currentChapter, true);
        }
      });
    });

    // 主语言 radio 变更（决定每日读经、书介/主题/纲目的语言）
    document.querySelectorAll('input[name="biblePrimaryLang"]').forEach(function(radio) {
      radio.addEventListener('change', function() {
        var lang = this.value;
        if (!lang) return;
        // 主语言即正文第一语言：确保它在激活列表中并置顶
        if (_activeVersions.indexOf(lang) === -1) _activeVersions.push(lang);
        var idx = _activeVersions.indexOf(lang);
        if (idx > 0) {
          _activeVersions.splice(idx, 1);
          _activeVersions.unshift(lang);
        }
        _syncLangOrder();
        saveActiveVersions();
        _setPrimaryLang(lang);
        // 正文页重新渲染（经文主位 + 页头书介/主题/纲目换语言）
        if (_currentBook && _currentChapter) {
          renderBibleView(_currentBook, _currentChapter, true);
        }
        // 刷新设置面板里的选中态标注
        _renderSettingsInner(document.getElementById('app'));
      });
    });

    // 语言排序按钮
    document.querySelectorAll('.lang-order-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var lang = this.dataset.lang;
        var dir = this.dataset.dir;
        var idx = _activeVersions.indexOf(lang);
        if (idx === -1) return;
        if (dir === 'up' && idx > 0) {
          // 与上一个交换
          var tmp = _activeVersions[idx - 1];
          _activeVersions[idx - 1] = _activeVersions[idx];
          _activeVersions[idx] = tmp;
        } else if (dir === 'down' && idx < _activeVersions.length - 1) {
          // 与下一个交换
          var tmp = _activeVersions[idx + 1];
          _activeVersions[idx + 1] = _activeVersions[idx];
          _activeVersions[idx] = tmp;
        }
        _syncLangOrder();
        saveActiveVersions();
        _onPrimaryOrderChanged();
        // 刷新设置面板 UI
        _renderSettingsInner(document.getElementById('app'));
        // 若当前在阅读页，停止朗读后刷新视图
        _stopTTSIfPlaying();
        if (_currentBook && _currentChapter) {
          renderBibleView(_currentBook, _currentChapter, true);
        }
      });
    });

    // 语言版本已全部内置，无需下载/删除操作
  }

  // ══════════════════════════════════════════════════════════
  //  图表列表 / 读经计划（预留接口）
  // ══════════════════════════════════════════════════════════
  // 全屏子页面（统计/插图/读经计划详情）的返回处理：
  // 这些页面现已走路由系统（#/charts, #/illustrations），系统返回键由 nav-stack.js
  // 读 __cxCurrentPath 自动处理层级跳转。返回按钮也通过路由导航回阅读页。
  // _cxSubPageBack：页面内返回按钮调用的统一函数
  function _subPageGoBack() {
    if (_currentBook && _currentChapter) {
      window.CXRouter && window.CXRouter.navigate('bible/' + _currentBook + '/' + _currentChapter);
    } else {
      window.CXRouter && window.CXRouter.navigate('');
    }
  }
  window._cxSubPageBack = _subPageGoBack;
  // 兼容旧引用
  window._cxFullPageGoBack = _subPageGoBack;

  function renderCharts() {
    var container = document.getElementById('app');
    if (!container) return;
    container.style.opacity = '0'; // 先隐藏，避免中间态闪烁
    window._cxShowApp();
    _hideBibleSpeechBar(); // 离开圣经视图时隐藏朗读栏
    var chapterBar = document.getElementById('fixedChapterBar');
    if (chapterBar) chapterBar.style.display = 'none';

    // 从历史读取数据（优先使用内存缓存，避免重复解析 localStorage）
    if (!_history || !_history.length) loadHistory();
    var hist = _history;

    var html = '<div class="bible-reading">';
    html += '<button class="bible-back-btn" onclick="window._cxSubPageBack&&window._cxSubPageBack()">' + esc(_t('back')) + '</button>';
    html += '<h2 style="text-align:center;margin:0 0 16px;color:var(--heading,#2C1810)">' + esc(_t('reading_stats')) + '</h2>';

    if (!hist.length) {
      html += '<div style="padding:40px 20px;text-align:center;color:var(--text-muted,#999)">'
        + '<div style="font-size:32px;margin-bottom:12px">📊</div>'
        + '<div>' + esc(_t('no_reading_history')) + '</div>'
        + '<div style="margin-top:8px;font-size:14px">' + esc(_t('stats_hint')) + '</div>'
        + '</div>';
      html += '</div>';
      container.innerHTML = html;
      container.style.opacity = '1'; // 恢复显示
      return;
    }

    // 统计：已读书卷、总章节数
    var uniqueBookSet = {};
    hist.forEach(function(h) { uniqueBookSet[h.bookIndex] = true; });
    var uniqueBooks = Object.keys(uniqueBookSet).length;
    var totalChapters = hist.length;

    // 书签数（尝试获取）
    var bookmarkCount = 0;
    try {
      var favs = _getFavorites();
      bookmarkCount = favs.length;
    } catch(e) {}

    // ── 预计算7天日期字符串，避免循环内反复 new Date ──
    var today = new Date();
    var dayLabels = _t('day_labels').split(',');
    var dayCounts = [0,0,0,0,0,0,0];
    var dayDateStrs = [];
    for (var di = 0; di < 7; di++) {
      var refDate = new Date(today);
      refDate.setDate(today.getDate() - (6 - di));
      dayDateStrs[di] = refDate.getFullYear() + '/' + refDate.getMonth() + '/' + refDate.getDate();
    }
    var histLen = hist.length;
    for (var hi = 0; hi < histLen; hi++) {
      var hd = new Date(hist[hi].time);
      var hStr = hd.getFullYear() + '/' + hd.getMonth() + '/' + hd.getDate();
      for (var dii = 0; dii < 7; dii++) {
        if (hStr === dayDateStrs[dii]) { dayCounts[dii]++; break; }
      }
    }
    html += '<div style="padding:0 16px;margin-bottom:20px">';
    html += '<div style="font-size:14px;font-weight:600;color:var(--heading,#2C1810);margin-bottom:10px">' + esc(_t('last_7_days')) + '</div>';
    html += '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px;text-align:center">';
    for (var di = 0; di < 7; di++) {
      var refDate = new Date(today);
      refDate.setDate(today.getDate() - (6 - di));
      var dayLabel = dayLabels[refDate.getDay()];
      var count = dayCounts[di];
      var bgColor = count > 0 ? 'var(--brand,#8B4513)' : 'var(--border,#e8e0d0)';
      var textColor = count > 0 ? '#fff' : 'var(--text-muted,#999)';
      html += '<div style="border-radius:8px;padding:8px 4px;background:' + bgColor + ';color:' + textColor + '">';
      html += '<div style="font-size:14px;opacity:.8">' + dayLabel + '</div>';
      html += '<div style="font-size:16px;font-weight:600;margin-top:4px">' + count + '</div>';
      html += '</div>';
    }
    html += '</div></div>';

    // 旧约/新约进度条
    var otBooks = {};
    var ntBooks = {};
    hist.forEach(function(h) {
      if (h.bookIndex <= 39) otBooks[h.bookIndex] = true;
      else ntBooks[h.bookIndex] = true;
    });
    var otCount = Object.keys(otBooks).length;
    var ntCount = Object.keys(ntBooks).length;
    var otPct = Math.round(otCount / 39 * 100);
    var ntPct = Math.round(ntCount / 27 * 100);

    html += '<div style="padding:0 16px">';
    html += '<div style="font-size:14px;font-weight:600;color:var(--heading,#2C1810);margin-bottom:12px">' + esc(_t('reading_progress')) + '</div>';

    html += '<div style="margin-bottom:14px">';
    html += '<div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px">';
    html += '<span style="color:var(--text,#333)">' + esc(_t('old_testament')) + '</span><span style="color:var(--text-muted,#999)">' + otCount + '/39 ' + esc(_t('books_unit')) + ' (' + otPct + '%)</span></div>';
    html += '<div style="height:8px;background:var(--border,#e8e0d0);border-radius:4px;overflow:hidden">';
    html += '<div style="height:100%;width:' + otPct + '%;background:var(--brand,#8B4513);border-radius:4px;transition:width .3s"></div></div></div>';

    html += '<div style="margin-bottom:14px">';
    html += '<div style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px">';
    html += '<span style="color:var(--text,#333)">' + esc(_t('new_testament')) + '</span><span style="color:var(--text-muted,#999)">' + ntCount + '/27 ' + esc(_t('books_unit')) + ' (' + ntPct + '%)</span></div>';
    html += '<div style="height:8px;background:var(--border,#e8e0d0);border-radius:4px;overflow:hidden">';
    html += '<div style="height:100%;width:' + ntPct + '%;background:var(--brand,#8B4513);border-radius:4px;transition:width .3s"></div></div></div>';

    html += '</div>';

    html += '</div>'; // 关闭 .bible-reading
    container.innerHTML = html;
    // 渐显：一次性写入DOM后淡入，避免重排闪烁
    container.style.transition = 'opacity .15s';
    container.style.opacity = '1';
  }

  // ══════════════════════════════════════════════════════════
  //  圣经插图
  // ══════════════════════════════════════════════════════════
  function renderIllustrations() {
    var container = document.getElementById('app');
    if (!container) return;
    container.style.opacity = '0'; // 先隐藏，避免中间态闪烁
    window._cxShowApp();
    _hideBibleSpeechBar();
    var chapterBar = document.getElementById('fixedChapterBar');
    if (chapterBar) chapterBar.style.display = 'none';

    var illustrations = [
      { file: '18.webp', title: '神新约的经纶' },
      { file: 'br.webp', title: '诸天国度分别图' },
      { file: 'EO.webp', title: '旧约远古近东地区' },
      { file: 'kE.webp', title: '保罗的行程' },
      { file: 'KR.webp', title: '七十个七与基督来临' },
      { file: 'Mr.webp', title: '新约时代的巴勒斯坦' },
      { file: 'NW.webp', title: '兽的数字' },
      { file: 'O9.webp', title: '旧约时代的以色列' },
      { file: 'XJ.webp', title: '耶稣基督的谱系' }
    ];

    var root = getRoot();
    var allUrls = illustrations.map(function(item) { return root + 'img/' + item.file; });

    var html = '<div class="bible-reading bible-sub-page">';
    html += '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>';
    html += '<h2 style="text-align:center;margin:0 0 4px;color:var(--heading,#2C1810)">' + esc(_t('bible_illustrations')) + '</h2>';
    html += '<div style="text-align:center;font-size:14px;color:var(--text-muted,#999);margin-bottom:12px">' + esc(_t('illustrations_hint')) + '</div>';

    html += '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px;padding:0 16px">';
    for (var i = 0; i < illustrations.length; i++) {
      html += '<div class="illust-card" data-idx="' + i + '" style="background:var(--card,#fff);border-radius:12px;overflow:hidden;padding-bottom:8px;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.06)">';
      html += '<img src="' + root + 'img/' + illustrations[i].file + '" loading="lazy" decoding="async" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:8px 8px 0 0;display:block" alt="' + esc(illustrations[i].title) + '">';
      html += '<div style="font-size:14px;text-align:center;margin-top:6px;color:var(--text,#333);padding:0 6px">' + esc(illustrations[i].title) + '</div>';
      html += '</div>';
    }
    html += '</div>';
    html += '</div>'; // 关闭 .bible-sub-page
    container.innerHTML = html;
    // 渐显：一次性写入DOM后淡入，避免重排闪烁
    container.style.transition = 'opacity .15s';
    container.style.opacity = '1';

    // 绑定点击事件：只放大当前点击的图，不展开全部作连图
    var cards = container.querySelectorAll('.illust-card');
    cards.forEach(function(card) {
      card.addEventListener('click', function() {
        var idx = parseInt(this.dataset.idx, 10);
        if (window.CX && CX.ImageViewer && CX.ImageViewer.open) {
          CX.ImageViewer.open(allUrls[idx]);
        }
      });
    });
  }

  function renderReadingPlan(planId) {
    var container = document.getElementById('app');
    if (!container) return;
    window._cxShowApp();
    var chapterBar = document.getElementById('fixedChapterBar');
    if (chapterBar) chapterBar.style.display = 'none';

    container.innerHTML = '<div class="bible-reading">'
      + '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>'
      + '<h2 style="text-align:center;margin:20px 0;color:var(--heading,#2C1810)">' + esc(_t('reading_plan')) + '</h2>'
      + '<div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('loading')) + '</div>'
      + '</div>';

    fetch(_buildFetchUrl('data/reading-plans.json'))
      .then(function(r) { return r.json(); })
      .then(function(data) {
        var plan = null;
        if (data.plans) {
          for (var i = 0; i < data.plans.length; i++) {
            if (data.plans[i].id === planId) {
              plan = data.plans[i];
              break;
            }
          }
        }
        if (!plan) {
          container.innerHTML = '<div class="bible-reading">'
            + '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>'
            + '<h2 style="text-align:center;margin:20px 0;color:var(--heading,#2C1810)">' + esc(_t('reading_plan')) + '</h2>'
            + '<div style="padding:20px;text-align:center;color:var(--danger-text,#c53030)">' + esc(_t('plan_not_found_msg')) + '</div>'
            + '</div>';
          return;
        }
        var html = '<div class="bible-reading">';
    html += '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>';
        html += '<h2 style="text-align:center;margin:20px 0;color:var(--heading,#2C1810)">' + esc(plan.name) + '</h2>';
        if (plan.entries && plan.entries.length) {
          plan.entries.forEach(function(entry, idx) {
            html += '<div class="chapter-list-item">' + esc(typeof entry === 'string' ? entry : JSON.stringify(entry)) + '</div>';
          });
        } else {
          html += '<div style="padding:20px;text-align:center;color:var(--text-muted,#999)">' + esc(_t('no_plan_content')) + '</div>';
        }
        html += '</div>';
        container.innerHTML = html;
      })
      .catch(function() {
        container.innerHTML = '<div class="bible-reading">'
          + '<button class="bible-back-btn" onclick="window._cxFullPageGoBack&&window._cxFullPageGoBack()">' + esc(_t('back')) + '</button>'
          + '<h2 style="text-align:center;margin:20px 0;color:var(--heading,#2C1810)">' + esc(_t('reading_plan')) + '</h2>'
          + '<div style="padding:20px;text-align:center;color:var(--danger-text,#c53030)">' + esc(_t('load_failed')) + '</div>'
          + '</div>';
      });
  }

  // ══════════════════════════════════════════════════════════
  //  远程获取 sponsor 配置（从 version.json）
  // ══════════════════════════════════════════════════════════
  function _fetchSponsorConfig() {
    var root = window.CX_ROOT || './';
    var cfServers = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];

    // 构建竞速列表，同时记录每个 URL 对应的服务器基础 URL
    var entries = [];
    for (var i = 0; i < cfServers.length; i++) {
      entries.push({ baseUrl: cfServers[i].replace(/\/$/, ''), url: cfServers[i].replace(/\/$/, '') + '/version.json?t=' + Date.now() });
    }
    entries.push({ baseUrl: '', url: root + 'version.json?t=' + Date.now() });

    // 使用 raceFastest（带镜像记忆），降级为 Promise.any
    var urls = entries.map(function(e) { return e.url; });
    var baseUrlMap = {};
    entries.forEach(function(e) { baseUrlMap[e.url] = e.baseUrl; });

    var race;
    if (window.CX && window.CX.cxFetch) {
      race = window.CX.cxFetch(urls, {
        fetchOptions: { cache: 'no-cache' },
        timeout: 8000,
        logPrefix: '[sponsor]',
        group: 'cf',
        persist: true,
        validate: function(r) { return r && r.ok; },
        transform: function(r) {
          return r.json().then(function(data) {
            // 内容校验放入 transform：若返回 200 但 JSON 内容无效（如 CDN 错误页），
            // 在 transform 中 throw 让 cxFetch 感知到失败 → 走 onFail → 清除记忆 → 重新竞速
            if (!data || (data.sponsor === undefined && data.version === undefined)) throw new Error('invalid response');
            return data;
          });
        }
      }).then(function(result) {
        var data = result.value;
        data._baseUrl = baseUrlMap[result.url] || '';
        return data;
      }).catch(function() { return null; });
    } else {
      var fetches = entries.map(function(entry) {
        return fetch(entry.url, { cache: 'no-cache' })
          .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(function(d) { if (d.sponsor === undefined && d.version === undefined) throw new Error('invalid'); d._baseUrl = entry.baseUrl; return d; });
      });
      race = typeof Promise.any === 'function'
        ? Promise.any(fetches)
        : new Promise(function(resolve) {
            var done = false;
            fetches.forEach(function(p) { p.then(function(d) { if (!done) { done = true; resolve(d); } }).catch(function() {}); });
            setTimeout(function() { if (!done) resolve(null); }, 8000);
          });
      race = race.catch(function() { return null; });
    }

    return race.then(function(data) {
      if (!data) return;
      if (window.CXUsage && window.CXUsage.applyUsageStatsConfig) {
        window.CXUsage.applyUsageStatsConfig(window.CX_SERVERS, data);
      }
      var el = document.getElementById('cxSponsorMenuItem');
      var legacy = data.sponsor || {};

      // 服务器配置为准（检查更新下发的 version.json 覆盖构建时的 remote-config.js）
      // enabled：新字段 sponsor_enabled 优先，回退旧包沿用的 legacy sponsor.enable
      var enabled = (typeof data.sponsor_enabled === 'boolean')
        ? data.sponsor_enabled
        : !!legacy.enable;

      // 二维码图片：version.json（远端可改）优先，回退 remote-config.js 中的打包配置
      var bundled = (window.CX_SERVERS && window.CX_SERVERS.sponsorImages) || {};
      var baseUrl = data._baseUrl || '';
      var wxQr = legacy.wx_qr || bundled.wx || '';
      var zfbQr = legacy.zfb_qr || bundled.zfb || '';
      if (wxQr && wxQr.charAt(0) === '/' && baseUrl) wxQr = baseUrl + wxQr;
      if (zfbQr && zfbQr.charAt(0) === '/' && baseUrl) zfbQr = baseUrl + zfbQr;

      window.CX_SERVERS = window.CX_SERVERS || {};
      window.CX_SERVERS.sponsorEnabled = enabled;
      if (data.sponsor_schedule && typeof data.sponsor_schedule === 'object') {
        window.CX_SERVERS.sponsorSchedule = data.sponsor_schedule;
      }
      window.CX_SPONSOR = enabled
        ? { enable: true, wxQr: wxQr, zfbQr: zfbQr }
        : { enable: false };

      // 统一按「开放时间窗 + 累计使用时长」决定入口显隐
      if (window.CX && window.CX.evaluateSponsor) {
        window.CX.evaluateSponsor();
      } else if (el) {
        el.style.display = enabled ? 'flex' : 'none';
      }
    });
  }

  // ══════════════════════════════════════════════════════════
  //  初始化
  // ══════════════════════════════════════════════════════════
  function init() {
    if (_initDone) { console.log('[CXBible] init() skipped (already initialized)'); return; }
    _initDone = true;
    console.log('[CXBible] init() — loading history from localStorage');
    loadToggles();
    loadHistory();
    console.log('[CXBible] history loaded: ' + _history.length + ' entries' + (_history[0] ? ', latest=bible/' + _history[0].bookIndex + '/' + _history[0].chapter : ''));

    // 应用保存的主题
    var savedTheme = null;
    try { savedTheme = localStorage.getItem('readingTheme'); } catch(e) {}
    if (savedTheme) {
      document.documentElement.setAttribute('data-theme', savedTheme);
    }

    // 应用保存的字号
    var savedFontSize = null;
    try { savedFontSize = localStorage.getItem('bibleFontSize'); } catch(e) {}
    if (savedFontSize) {
      document.documentElement.style.setProperty('--bible-font-size', savedFontSize + 'px');
    }

    // 直达每日读经时，先同步保存的主语言，再异步加载版本元数据。
    _restoreActiveVersions();
    // 预加载书卷元数据和版本元数据
    loadBooksMeta();
    loadVersionsMeta();

    // ── 远程获取 sponsor 配置（version.json 中）──
    if (window.BK && !window.BK.shouldAllowNetworkRequest('sponsor')) {
      // 关闭自动更新时，先按本地配置显隐，点击时再按需获取服务器配置
      window.CX_SPONSOR = { enable: true, wxQr: '', zfbQr: '', _deferred: true };
      if (window.CX && window.CX.evaluateSponsor) {
        window.CX.evaluateSponsor();
      } else {
        var _spEl = document.getElementById('cxSponsorMenuItem');
        if (_spEl) _spEl.style.display = 'flex';
      }
    } else {
      _fetchSponsorConfig();
    }

    // 点击外部关闭更多面板
    document.addEventListener('click', function(e) {
      var p = document.getElementById('morePanel');
      var toolbar = document.getElementById('bottomToolbar');
      if (p && p.classList.contains('show') && !p.contains(e.target) && !(toolbar && toolbar.contains(e.target))) {
        if (e.target.closest && e.target.closest('.cx-dialog-mask')) return;
        var masks = document.querySelectorAll('.cx-dialog-mask');
        for (var i = 0; i < masks.length; i++) {
          if (masks[i].contains(e.target)) return;
        }
        _toggleMorePanel();
      }
    });

    // ── 横屏/竖屏切换：重建 slider 以适配新尺寸 ──
    // 注意：resize 事件在软键盘弹出时也会触发（Android WebView），
    // 但键盘弹出不应重建 slider（会删除经文 DOM），只有真正的视口尺寸变化才需要重建。
    var _orientationTimer = null;
    var _lastViewportWidth = window.innerWidth;
    // 重建 slider 后，按当前章节栏实际高度统一校正所有 .bible-reading 的 padding-top
    // （横竖屏切换后 fixedChapterBar 高度可能变化，仅 center 会被 buildSidePage 设置，
    //   需对 center 也补一次，保证顶栏与正文不错位）
    function _applyReadingPadding(root) {
      try {
        var bar = document.getElementById('fixedChapterBar');
        var bh = bar ? (bar.offsetHeight || 0) : 0;
        if (bh === 0) {
          var rp = document.querySelector('.rp-date-bar');
          bh = rp ? (rp.offsetHeight || 0) : 0;
        }
        if (bh <= 0) return;
        var readings = (root || document).querySelectorAll('.bible-reading');
        for (var i = 0; i < readings.length; i++) {
          readings[i].style.paddingTop = bh + 'px';
        }
      } catch (e) { /* ignore */ }
    }
    function _onOrientationChange() {
      clearTimeout(_orientationTimer);
      _orientationTimer = setTimeout(function() {
        var currentWidth = window.innerWidth;
        // 键盘弹出时 innerWidth 不变（只有 innerHeight 变），跳过
        // 只有宽度真正变化（横竖屏切换）才需要重建 slider
        if (Math.abs(currentWidth - _lastViewportWidth) < 1) {
          console.log('[CXBible] resize skipped (width unchanged, likely keyboard)');
          return;
        }
        _lastViewportWidth = currentWidth;
        var slider = document.querySelector('.swipe-slider');
        var container = document.getElementById('app');
        if (slider && container && _currentBook && _currentChapter && window.CXSwipeSlider) {
          CXSwipeSlider.unbindSwipeGesture();
          // P: 修复横竖屏/分辨率切换白屏。
          // 旧的删除逻辑直接 removeChild(slider)，会把 center-page 内的经文正文
          // .bible-reading 一并删掉；随后 setupSlider 因 #app 内找不到 .bible-reading
          // 而直接 return，导致内容永久丢失、页面空白。
          // 因此先取出 center-page 的正文节点挂回 #app，再删除 slider，重建后仍可复用。
          var _readingNode = null;
          var _centerPage = slider.querySelector('.center-page');
          if (_centerPage) {
            var _cr = _centerPage.querySelector('.bible-reading');
            if (_cr) _readingNode = _cr;
          }
          slider.parentNode.removeChild(slider);
          if (_readingNode) container.appendChild(_readingNode);
          CXSwipeSlider.bindSwipeGesture();
          CXSwipeSlider.setupSlider();
          // 重建后统一校正所有 .bible-reading 的 padding-top（横竖屏顶栏高度可能不同）
          _applyReadingPadding(container);
          // 重建后 center-page 是新节点，重新挂高度跟随
          _watchCenterPage(container.querySelector('.swipe-slider .center-page'));
        }
      }, 250);
    }
    window.addEventListener('orientationchange', _onOrientationChange);
    window.addEventListener('resize', _onOrientationChange);
  }

  // ── 清理指定版本的内存缓存 ──
  function clearVersionCache(lang) {
    if (_versionDataCache[lang]) {
      delete _versionDataCache[lang];
    }
  }

  // ── 清理书卷数据内存缓存（保留当前书卷，释放其余内存）──
  function clearBookDataCache(keepBook) {
    if (keepBook != null) {
      Object.keys(_bookDataCache).forEach(function(k) {
        if (String(k) !== String(keepBook)) delete _bookDataCache[k];
      });
    } else {
      _bookDataCache = {};
    }
  }

  // ── 退出/后台时立即保存滚动位置（跳过防抖，防止 300ms 内退出导致位置丢失）──
  // P1 修复：恢复可见时检查 DOM 状态，防止 opacity:0 / swipe-slider 高度异常导致白屏
  document.addEventListener('visibilitychange', function() {
    if (document.hidden) {
      _flushScrollSave();
    } else {
      // 页面恢复可见：检查内容区 opacity 残留
      var c = document.getElementById('app');
      if (c && c.style.opacity === '0') {
        c.style.opacity = '';
        c.style.transition = '';
      }
      // 检查 swipe-slider 高度异常（0 高度 = 白屏；残留固定 height = 底部空白/内容截断）
      try {
        var slider = c && c.querySelector('.swipe-slider');
        var centerPage = slider && slider.querySelector('.center-page');
        if (slider && centerPage) {
          if (centerPage.offsetHeight > 0) {
            // 统一走 _syncSliderHeight：写 min-height、清 height
            _syncSliderHeight(slider, centerPage);
          } else {
            // 中页尚未布局（冷启动白屏）：退回容器/视口高度兜底，避免 height:0 裁切内容
            var _fbH = (c && c.offsetHeight) || window.innerHeight || 0;
            if (_fbH > 0) slider.style.minHeight = _fbH + 'px';
          }
        }
      } catch(e) {}
    }
  });
  window.addEventListener('pagehide', _flushScrollSave);

  // ── 暴露 API ──
  window.CXBible = {
    pendingScrollSection: null, // 搜索跳转：渲染后需要滚到的经节
    pendingSearchQuery: null,  // 搜索跳转：用于高亮的关键词
    init: init,
    ensureHistory: function() {
      if (!_initDone) {
        console.log('[CXBible] ensureHistory: init not yet done, loading history now');
        loadHistory();
        console.log('[CXBible] ensureHistory: ' + _history.length + ' entries' + (_history[0] ? ', latest=bible/' + _history[0].bookIndex + '/' + _history[0].chapter : ''));
      }
    },
    refresh: function() {
      // 语言切换后重新渲染当前视图
      _t  = (window.CXI18n && window.CXI18n.t)  ? window.CXI18n.t.bind(window.CXI18n)  : function(k) { return k; };
      _tf = (window.CXI18n && window.CXI18n.tf) ? window.CXI18n.tf.bind(window.CXI18n) : function(k, v) { return k; };
      _stopTTSIfPlaying();
      if (_currentBook && _currentChapter) {
        renderBibleView(_currentBook, _currentChapter, true);
      } else {
        // 无当前阅读位置，跳转默认章节
        var latest = _history.length > 0 ? _history[0] : null;
        if (latest && latest.bookIndex && latest.chapter) {
          window.CXRouter && window.CXRouter.navigateReplace('bible/' + latest.bookIndex + '/' + latest.chapter);
        } else {
          window.CXRouter && window.CXRouter.navigateReplace('bible/1/1');
        }
      }
    },
    renderBibleView: renderBibleView,
    cleanupChapter: cleanupChapter,
    renderSettings: renderSettings,
    renderCharts: renderCharts,
    renderIllustrations: renderIllustrations,
    renderReadingPlan: renderReadingPlan,
    showBookDrawer: _showBookDrawer,
    navigateChapter: _navigateChapter,
    // 供外部（如字体大小调整、窗口尺寸变化）重新同步滑动容器高度，
    // 不重测会让 min-height 停留在旧字号/旧章节高度上，造成底部空白或内容截断
    remeasureSliderHeight: function() {
      var c = document.getElementById('app');
      var s = c && c.querySelector('.swipe-slider');
      if (!s) return false;
      _syncSliderHeight(s, s.querySelector('.center-page'));
      _clampScrollTo(window.scrollY || 0);
      return true;
    },
    getToggles: function() { return _toggles; },
    setToggle: function(key, val) {
      if (key in _toggles) { _toggles[key] = !!val; saveToggles(); }
    },
    getActiveVersions: function() { return _activeVersions.slice(); },
    getAvailableVersions: function() { return _availableVersions.slice(); },
    getPrimaryLang: getPrimaryLang,
    loadVersionBookData: loadVersionBookData,
    clearVersionCache: clearVersionCache,
    clearBookDataCache: clearBookDataCache,

    // 语言版本顺序管理（顺序即显示顺序，第 1 位为主版本/主语言）
    moveVersion: function(fromIndex, toIndex) {
      if (fromIndex < 0 || toIndex < 0) return false;
      if (fromIndex >= _activeVersions.length || toIndex >= _activeVersions.length) return false;
      var item = _activeVersions.splice(fromIndex, 1)[0];
      _activeVersions.splice(toIndex, 0, item);
      _syncLangOrder();
      saveActiveVersions();
      _onPrimaryOrderChanged();
      return true;
    },
    addActiveVersion: function(lang) {
      if (!lang || _activeVersions.indexOf(lang) !== -1) return false;
      _activeVersions.push(lang);
      _syncLangOrder();
      saveActiveVersions();
      return true;
    },
    removeActiveVersion: function(lang) {
      if (_activeVersions.length <= 1) return false; // 至少保留一个版本
      var idx = _activeVersions.indexOf(lang);
      if (idx === -1) return false;
      _activeVersions.splice(idx, 1);
      // KJV 移除时连带移除依赖它的原文版本
      if (lang === 'en-kjv') {
        _activeVersions = _activeVersions.filter(function(l) {
          return l !== 'he-orig' && l !== 'he-el';
        });
      }
      _syncLangOrder();
      saveActiveVersions();
      _onPrimaryOrderChanged();
      return true;
    },
    setActiveVersions: function(order) {
      if (!Array.isArray(order) || !order.length) return false;
      _activeVersions = order.slice();
      _syncLangOrder();
      saveActiveVersions();
      _onPrimaryOrderChanged();
      return true;
    },
    // 显式设置主版本（置顶并同步主语言）
    setPrimaryVersion: function(lang) {
      var idx = _activeVersions.indexOf(lang);
      if (idx === -1) return false;
      if (idx > 0) {
        var item = _activeVersions.splice(idx, 1)[0];
        _activeVersions.unshift(item);
        _syncLangOrder();
        saveActiveVersions();
      }
      _onPrimaryOrderChanged();
      return true;
    },
    showVerseDetail: _showDetailOverlay,
    getLatestHistory: function() {
      return _history.length > 0 ? _history[0] : null;
    },
    getCurrentBook: function() { return _currentBook; },
    getCurrentChapter: function() { return _currentChapter; },

    // 收藏桥接接口（供 highlight.js 等外部模块调用）
    addFavoriteBySection: function(section, flag) {
      var sec = parseInt(section, 10);
      var fl = parseInt(flag, 10) || 0;
      var meta = getBookMeta(_currentBook);
      var bookName = meta ? meta.name : '';
      if (!_isFavorite(_currentBook, _currentChapter, sec, fl)) {
        var vt = '';
        var ve = document.querySelector('.bible-verse[data-section="' + sec + '"][data-flag="' + fl + '"]');
        if (ve) vt = _getVerseText(ve);
        _addFavorite(_currentBook, bookName, _currentChapter, sec, fl, vt);
        _updateFavoriteMarks();
      }
    },
    isFavoriteBySection: function(section, flag) {
      var sec = parseInt(section, 10);
      var fl = parseInt(flag, 10) || 0;
      return _isFavorite(_currentBook, _currentChapter, sec, fl);
    },
    showToast: function(msg) { _showToast(msg); }
  };

  // 挂载更多菜单到 CX.showMore
  window.CX = window.CX || {};
  window.CX.showMore = showMore;
  window.CX._toggleMorePanel = _toggleMorePanel;

  // 自动初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
