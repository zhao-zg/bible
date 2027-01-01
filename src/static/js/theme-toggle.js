/**
 * 主题切换和字体控制功能模块
 * 支持 5 种圣经主题切换和字体大小调整
 * 参考微圣经 UI 设计
 */

// ── 笔记备份/恢复守卫：防止升级或意外 reload 导致 cx_highlights 丢失 ─────────
(function() {
    'use strict';
    var NOTES_KEY   = 'cx_highlights';
    var BACKUP_KEY  = 'cx_highlights_bak';
    var BACKUP_TS_KEY = 'cx_highlights_bak_ts';

    // 已迁移到 IndexedDB：备份守卫置空，旧 localStorage 备份键无意义
    try {
        if (localStorage.getItem('cx_hl_migrated') === '1') {
            window.CX = window.CX || {};
            window.CX.notesGuard = { save: function() {} };
            return;
        }
    } catch(e) {}

    // 启动时：若主键为空但备份存在（30天内），静默恢复
    try {
        var current = localStorage.getItem(NOTES_KEY);
        var backup  = localStorage.getItem(BACKUP_KEY);
        var backupTs = parseInt(localStorage.getItem(BACKUP_TS_KEY) || '0', 10);
        var day30 = 30 * 24 * 60 * 60 * 1000;
        if ((!current || current === '{}' || current === '[]') &&
            backup && backup.length > 2 &&
            backupTs && (Date.now() - backupTs) < day30) {
            localStorage.setItem(NOTES_KEY, backup);
            console.log('[笔记守卫] 从备份恢复笔记，备份时间:', new Date(backupTs).toLocaleString());
        }
    } catch(e) {}

    // 当 app 切入后台时刷新备份（visibilitychange 比 beforeunload 在移动端更可靠）
    function saveNotesBackup() {
        try {
            var notes = localStorage.getItem(NOTES_KEY);
            if (notes && notes.length > 2 && notes !== '{}' && notes !== '[]') {
                localStorage.setItem(BACKUP_KEY, notes);
                localStorage.setItem(BACKUP_TS_KEY, Date.now().toString());
            }
        } catch(e) {}
    }

    document.addEventListener('visibilitychange', function() {
        if (document.hidden) saveNotesBackup();
    });
    window.addEventListener('beforeunload', saveNotesBackup);

    // 暴露给外部调用（如 clearAllCachesAndMemory 清除 cx_ 键时同步清备份）
    window.CX = window.CX || {};
    window.CX.notesGuard = { save: saveNotesBackup };
})();


// ── 错误日志收集器 ──────────────────────────────────────────────────────────
(function() {
    'use strict';
    var LOG_KEY     = 'cx_error_log';
    var LOG_VER_KEY = 'cx_error_log_ver';
    var MAX_ENTRIES = 40;

    function getCurrentVersion() {
        try {
            return localStorage.getItem('cx_apk_version') ||
                   localStorage.getItem('cx_pwa_version') || '';
        } catch(e) { return ''; }
    }

    function clearStaleErrorLog() {
        try {
            var savedVer = localStorage.getItem(LOG_VER_KEY);
            if (!savedVer) return;
            var curVer = getCurrentVersion();
            if (curVer && curVer !== savedVer) {
                localStorage.removeItem(LOG_KEY);
                localStorage.removeItem(LOG_VER_KEY);
            }
        } catch(e) {}
    }
    clearStaleErrorLog();

    function appendLog(entry) {
        try {
            var arr = [];
            try { arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch(e) {}
            if (!Array.isArray(arr)) arr = [];
            if (arr.length === 0) {
                try { localStorage.setItem(LOG_VER_KEY, getCurrentVersion()); } catch(e) {}
            }
            arr.push(entry);
            if (arr.length > MAX_ENTRIES) arr = arr.slice(arr.length - MAX_ENTRIES);
            localStorage.setItem(LOG_KEY, JSON.stringify(arr));
        } catch(e) {}
    }

    var _origOnerror = window.onerror;
    window.onerror = function(msg, src, line, col, err) {
        var m = String(msg || '');
        if (m.indexOf('Script error') === 0) return false;
        appendLog({
            t: Date.now(),
            m: m.substring(0, 250),
            s: (src || '').replace(/^.*\//, '') + ':' + line
        });
        if (_origOnerror) return _origOnerror.apply(this, arguments);
        return false;
    };

    window.addEventListener('unhandledrejection', function(e) {
        var msg = '';
        try {
            msg = e.reason ? (e.reason.message || String(e.reason)) : 'unhandledrejection';
        } catch(ex) { msg = 'unhandledrejection'; }
        appendLog({ t: Date.now(), m: msg.substring(0, 250) });
    });

    window.CX = window.CX || {};
    window.CX.errorLog = {
        get:   function() { try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch(e) { return []; } },
        clear: function() { try { localStorage.removeItem(LOG_KEY); localStorage.removeItem(LOG_VER_KEY); } catch(e) {} }
    };
})();


// ── Native 崩溃日志收集（APK 专用）──────────────────────────────────────────
(function() {
    'use strict';
    var CRASH_KEY         = 'cx_native_crash';
    var CRASH_VERSION_KEY = 'cx_native_crash_ver';
    function fetchNativeCrash() {
        try {
            var p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CrashLog;
            if (!p || typeof p.getLastCrash !== 'function') return;
            p.getLastCrash().then(function(res) {
                if (res && res.log) {
                    var verLine = res.log.split('\n')[0] || '';
                    var verMatch = verLine.match(/^Version:\s*(.+)/);
                    var logVer = verMatch ? verMatch[1].trim() : '';
                    try {
                        localStorage.setItem(CRASH_KEY, res.log);
                        if (logVer) localStorage.setItem(CRASH_VERSION_KEY, logVer);
                    } catch(e) {}
                }
            }).catch(function() {});
        } catch(e) {}
    }
    function clearStaleVersionLog() {
        try {
            var storedCrashVer = localStorage.getItem(CRASH_VERSION_KEY);
            if (!storedCrashVer) return;
            var currentVer = localStorage.getItem('cx_apk_version') || '';
            if (currentVer && currentVer !== storedCrashVer) {
                localStorage.removeItem(CRASH_KEY);
                localStorage.removeItem(CRASH_VERSION_KEY);
            }
        } catch(e) {}
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() {
            clearStaleVersionLog();
            fetchNativeCrash();
        });
    } else {
        setTimeout(function() { clearStaleVersionLog(); fetchNativeCrash(); }, 0);
    }
    window.CX = window.CX || {};
    window.CX.nativeCrashLog = {
        get:   function() { try { return localStorage.getItem(CRASH_KEY) || ''; } catch(e) { return ''; } },
        clear: function() { try { localStorage.removeItem(CRASH_KEY); localStorage.removeItem(CRASH_VERSION_KEY); } catch(e) {} }
    };
})();


// ── CX.backStack：统一对话框/弹框返回键调度器 ──────────────────────────────
(function() {
    'use strict';
    window.CX = window.CX || {};
    var _stack = [];
    var _skipCount = 0;   // backStack.pop() 的 history.back() 产生的 popstate 跳过计数
    var _routerSkip = false; // router skipNext()：跳过 location.hash 赋值产生的虚假 popstate
    var _inCallback = false; // 正在执行 popstate 回调时为 true，防止回调内的 pop() 产生多余 history.back()
    window.addEventListener('popstate', function(e) {
        // backStack.push() 创建的 history 条目带有 { cxBack: true } state
        // location.hash 赋值（router navigate）的条目 state 为 null
        if (e.state && e.state.cxBack) {
            // 来自 backStack 条目的 popstate（history.back 触发）
            if (_skipCount > 0) { _skipCount--; return; }
            if (_stack.length > 0) {
                var fn = _stack.pop();
                if (fn) {
                    _inCallback = true;
                    try { fn(); } finally { _inCallback = false; }
                }
            }
        } else {
            // 非 backStack 条目：可能是 router navigate 的虚假 popstate，或常规导航
            if (_routerSkip) { _routerSkip = false; return; }
            // _skipCount > 0 说明是 pop()/clear() 主动调 history.back()/go() 产生的 popstate，跳过
            if (_skipCount > 0) { _skipCount--; return; }
            // _stack 非空说明从最后一个 cxBack 条目退回到了路由条目（state=null）
            // 此时应执行栈顶回调（如关闭弹窗），而非触发页面级 fallback
            if (_stack.length > 0) {
                var fn2 = _stack.pop();
                if (fn2) {
                    _inCallback = true;
                    try { fn2(); } finally { _inCallback = false; }
                }
            } else if (window.CX.backStack._fallback) {
                window.CX.backStack._fallback();
            }
        }
    });
    window.CX.backStack = {
        _fallback: null,
        push: function(fn) {
            _stack.push(fn);
            try { history.pushState({ cxBack: true }, ''); } catch(e) {}
        },
        pop: function(skipBack) {
            // 从 popstate 回调内部调用 pop()：history entry 已被 popstate 消耗，
            // 回调也已从 _stack 弹出，无需任何操作
            if (_inCallback) return;
            if (_stack.length > 0) {
                _stack.pop();
                _skipCount++;
                // 统一调用 history.back() 消耗 history 条目
                // _skipCount 会在 popstate 的 if 或 else 分支中被消耗
                // skipBack 参数保留向后兼容，不再区分行为
                try { history.back(); } catch(e) {}
            }
        },
        clear: function(count) {
            // 批量清理：一次性移除栈顶 count 条回调 + history.go(-count) 回退
            // 适用于 closeModal 等需要一次清空多层导航的场景
            // history.go(-n) 只产生 1 个 popstate，设 _skipCount=1 跳过即可
            if (_inCallback) return;
            var n = Math.min(count || 0, _stack.length);
            if (n <= 0) return;
            _stack.splice(-n, n);
            _skipCount++;
            try { history.go(-n); } catch(e) {}
        },
        remove: function(fn) {
            // 移除指定回调，不执行回调本身。
            // 同时用 replaceState 消耗对应的 cxBack 历史条目：
            // 将当前条目的 state 从 {cxBack:true} 替换为 null，
            // 既防止幽灵条目，又不触发 popstate/hashchange（不会导致路由重渲染）。
            if (_inCallback) return;
            var idx = _stack.lastIndexOf(fn);
            if (idx >= 0) {
                _stack.splice(idx, 1);
                try { history.replaceState(null, ''); } catch(e) {}
            }
        },
        size: function() { return _stack.length; },
        setFallback: function(fn) { this._fallback = fn; },
        skipNext: function() { _routerSkip = true; }
    };

    window.CX.lockOverlayScroll = function(overlay, onTapOverlay) {
        var _tsY = 0;
        var _lastTap = 0;
        // 标记当前手势是否已到达滚动边界并阻止过 preventDefault。
        // 在同一手势序列内一旦到达边界，后续 touchmove 持续阻止；
        // 但在新的 touchstart 时重置，确保新手势可以自由滑动。
        var _edgeLocked = false;
        function _onTouchStart(e) {
            if (e.touches && e.touches.length) _tsY = e.touches[0].clientY;
            _edgeLocked = false;
        }
        function _onTouchMove(e) {
            var el = e.target;
            var scrollable = null;
            while (el && el !== overlay) {
                var tag = (el.tagName || '').toLowerCase();
                var oy  = window.getComputedStyle(el).overflowY;
                if (((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) ||
                    (tag === 'textarea' && el.scrollHeight > el.clientHeight)) {
                    scrollable = el;
                    break;
                }
                el = el.parentElement;
            }
            if (scrollable) {
                var down  = e.touches[0].clientY < _tsY;
                var atTop = scrollable.scrollTop <= 0;
                var atBot = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
                if ((atTop && !down) || (atBot && down)) {
                    _edgeLocked = true;
                    e.preventDefault();
                } else if (_edgeLocked) {
                    // 手指已离开边界但仍在同一手势中，继续阻止以防滚动穿透
                    e.preventDefault();
                }
            } else {
                e.preventDefault();
            }
        }
        function _onTouchEnd(e) {
            if (e.target === overlay) {
                e.preventDefault(); // 阻止后续合成 click，避免遮罩关闭后误触底层按钮
                var now = Date.now();
                if (now - _lastTap < 350) return;
                _lastTap = now;
                if (onTapOverlay) onTapOverlay();
            }
        }
        overlay.addEventListener('touchstart', _onTouchStart, { passive: true });
        overlay.addEventListener('touchmove',  _onTouchMove,  { passive: false });
        overlay.addEventListener('touchend',   _onTouchEnd,   { passive: false });
        return function() {
            overlay.removeEventListener('touchstart', _onTouchStart);
            overlay.removeEventListener('touchmove',  _onTouchMove);
            overlay.removeEventListener('touchend',   _onTouchEnd);
        };
    };

    window.CX.openDialog = function(opts) {
        if (opts.id && document.getElementById(opts.id)) return null;
        var mask = document.createElement('div');
        if (opts.id) mask.id = opts.id;
        mask.className = opts.className || 'cx-dialog-mask';
        mask.innerHTML = opts.html || '';
        document.body.appendChild(mask);
        var _closed = false;
        var _lastTap = 0;
        function _destroy() {
            if (_closed) return; _closed = true;
            if (mask.parentNode) mask.parentNode.removeChild(mask);
            if (opts.onClose) opts.onClose();
        }
        var _bsCallback = function() { _destroy(); };
        window.CX.backStack.push(_bsCallback);
        function close() {
            _destroy();
            window.CX.backStack.remove(_bsCallback);
        }
        window.CX.lockOverlayScroll(mask, function() {
            if (!_closed) {
                var now = Date.now();
                if (now - _lastTap < 350) return;
                _lastTap = now;
                close();
            }
        });
        mask.addEventListener('touchend', function(e) {
            if (!_closed && e.target === mask) {
                e.preventDefault(); e.stopPropagation();
                var now = Date.now();
                if (now - _lastTap < 350) return;
                _lastTap = now;
                close();
            }
        }, { passive: false });
        mask.addEventListener('click', function(e) {
            if (!_closed && e.target === mask) {
                e.preventDefault(); e.stopPropagation();
                var now = Date.now();
                if (now - _lastTap < 350) return;
                _lastTap = now;
                close();
            }
        });
        return { mask: mask, close: close };
    };
})();


// ══════════════════════════════════════════════════════════════
// 主题切换和字体控制（5 种圣经主题）
// ══════════════════════════════════════════════════════════════
(function() {
    'use strict';

    // ── 5 种主题名称（按颜色深浅排列：白 → 黄 → 灰 → 黑）──
    var VALID_THEMES = ['gray-white', 'warm-yellow', 'light-yellow', 'dark-gray', 'night'];
    var DEFAULT_THEME = 'warm-yellow';

    // meta[name=theme-color] 对应色值（已修正：浅黄更黄，米黄更浅）
    var themeMetaColors = {
        'gray-white':   '#FAF8F5',
        'warm-yellow':  '#F6F3EB',
        'light-yellow': '#F6F0DA',
        'dark-gray':    '#3D3B38',
        'night':        '#1E1C1A'
    };

    // 深色主题列表（状态栏白色图标）
    var darkThemes = { 'dark-gray': true, 'night': true };

    // 字号 8 级：14, 16, 18, 20, 22, 24, 26, 28
    // CSS html 基准 18px，body font-size:1rem，JS 直接设 html.fontSize = 逻辑字号
    var fontSizes = [14, 16, 18, 20, 22, 24, 26, 28];
    var defaultSizeIndex = 2; // 18px
    var currentSizeIndex = defaultSizeIndex;

    var pageScrollLockCount = 0;

    // ── 内容显示开关状态（与 bible-renderer.js 共享 localStorage）──
    var _toggleKeys = ['showTheme', 'showIntro', 'showOutline', 'showVerseDivider'];
    var _toggleDefaults = {
        showTheme: true, showIntro: true, showOutline: true,
        showVerseDivider: true
    };

    function loadToggleStates() {
        try {
            var saved = JSON.parse(localStorage.getItem('bible_toggles') || '{}');
            Object.keys(saved).forEach(function(k) {
                if (k in _toggleDefaults) _toggleDefaults[k] = !!saved[k];
            });
        } catch(e) {}
    }
    function saveToggleStates() {
        try { localStorage.setItem('bible_toggles', JSON.stringify(_toggleDefaults)); } catch(e) {}
    }

    // ── localStorage 读写 ──
    function getStoredTheme() {
        try {
            var theme = localStorage.getItem('readingTheme');
            if (VALID_THEMES.indexOf(theme) !== -1) return theme;
            // 兼容旧版 cool/warm/dark
            var legacyMap = { cool: 'gray-white', warm: 'warm-yellow', dark: 'night' };
            if (legacyMap[theme]) {
                localStorage.setItem('readingTheme', legacyMap[theme]);
                return legacyMap[theme];
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    function getPreferredTheme() {
        var savedTheme = getStoredTheme();
        if (savedTheme) return savedTheme;
        try {
            return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark-gray' : DEFAULT_THEME;
        } catch (e) {
            return DEFAULT_THEME;
        }
    }

    function syncThemeColor(theme) {
        var color = themeMetaColors[theme] || themeMetaColors[DEFAULT_THEME];
        var metaThemeColor = document.querySelector('meta[name="theme-color"]');
        if (metaThemeColor) metaThemeColor.setAttribute('content', color);
        try {
            var sb = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
            if (sb) {
                sb.setBackgroundColor({ color: color });
                sb.setStyle({ style: darkThemes[theme] ? 'DARK' : 'LIGHT' });
            }
        } catch (e) {}
    }

    function lockPageScroll() {
        pageScrollLockCount += 1;
        document.documentElement.classList.add('cx-scroll-locked');
        document.body.classList.add('cx-scroll-locked');
    }

    function unlockPageScroll() {
        pageScrollLockCount = Math.max(0, pageScrollLockCount - 1);
        if (pageScrollLockCount === 0) {
            document.documentElement.classList.remove('cx-scroll-locked');
            document.body.classList.remove('cx-scroll-locked');
        }
    }

    // 暴露到 window.CX 供其他模块（如更多菜单）统一使用计数器机制
    window.CX.lockPageScroll = lockPageScroll;
    window.CX.unlockPageScroll = unlockPageScroll;

    // ── 初始化入口 ──
    function initDevConsole()  { window.CXDevConsole && window.CXDevConsole.init(); }
    function destroyDevConsole() { window.CXDevConsole && window.CXDevConsole.destroy(); }

    function initThemeToggle() {
        // 内页启动缓存检测
        (function() {
            var root = window.CX_ROOT || './';
            if (root === './') return;
            var isStandalone = window.navigator.standalone === true ||
                               window.matchMedia('(display-mode: standalone)').matches;
            var isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform &&
                                 window.Capacitor.isNativePlatform());
            if (!isStandalone || isCapacitor || !('caches' in window)) return;
            var storedVersion = null;
            try { storedVersion = localStorage.getItem('cx_pwa_version'); } catch(e) {}
            if (!storedVersion) {
                window.location.replace(root + 'index.html');
                return;
            }
            caches.keys().then(function(keys) {
                var hasCoreCache = keys.some(function(k) {
                    return k.indexOf('cx-data-') === 0 || k === 'cx-data' || k === 'cx-main' || k.indexOf('cx-main-') === 0;
                });
                if (!hasCoreCache) {
                    window.location.replace(root + 'index.html');
                }
            }).catch(function() {});
        })();

        // 创建遮罩层
        var overlay = document.createElement('div');
        overlay.className = 'theme-panel-overlay';
        overlay.id = 'themePanelOverlay';
        // 点击遮罩只关闭面板（不使用 toggle，防止快速双击导致重新打开）
        function _closeThemePanelIfOpen() {
            var p = document.getElementById('themePanel');
            if (p && p.classList.contains('show')) window.toggleThemePanel();
        }
        overlay.addEventListener('touchend', function(e) {
            e.preventDefault(); e.stopPropagation(); _closeThemePanelIfOpen();
        }, { passive: false });
        overlay.addEventListener('click', function(e) {
            e.preventDefault(); e.stopPropagation(); _closeThemePanelIfOpen();
        });
        document.body.appendChild(overlay);

        // 创建设置面板
        var panel = document.createElement('div');
        panel.className = 'theme-panel';
        panel.id = 'themePanel';
        panel.innerHTML = buildPanelHTML();
        document.body.appendChild(panel);

        window.CX.lockOverlayScroll(overlay, _closeThemePanelIfOpen);

        // 加载保存的主题
        var initialTheme = getPreferredTheme();
        document.documentElement.setAttribute('data-theme', initialTheme);
        updateThemeUI(initialTheme);
        syncThemeColor(initialTheme);

        // 加载保存的字体大小
        var savedSize = localStorage.getItem('globalFontSize');
        if (savedSize) {
            var savedIndex = fontSizes.indexOf(parseInt(savedSize));
            if (savedIndex !== -1) {
                currentSizeIndex = savedIndex;
            }
        }
        // 始终调用 applyFontSize 以确保 html fontSize 与逻辑字号一致
        applyFontSize(fontSizes[currentSizeIndex]);
        updateFontSizeUI();

        // 加载开关状态
        loadToggleStates();
        syncToggleUI();

        // 点击外部关闭面板
        document.addEventListener('click', function(e) {
            var p = document.getElementById('themePanel');
            var toolbar = document.getElementById('bottomToolbar');
            if (p && p.classList.contains('show') && !p.contains(e.target) && !(toolbar && toolbar.contains(e.target))) {
                if (e.target.closest && e.target.closest('.cx-dialog-mask')) return;
                var masks = document.querySelectorAll('.cx-dialog-mask');
                for (var i = 0; i < masks.length; i++) {
                    if (masks[i].contains(e.target)) return;
                }
                window.toggleThemePanel();
            }
        });

        // ESC 关闭面板
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                var p = document.getElementById('themePanel');
                if (p && p.classList.contains('show')) {
                    window.toggleThemePanel();
                }
            }
        });

        // 初始化操作区按钮
        initSettingsActions();

        // 开发者模式
        try { if (localStorage.getItem('cx_dev_mode') === '1') initDevConsole(); } catch(e) {}

        // 跟随系统深浅色
        if (window.matchMedia) {
            var themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
            var handleThemeQueryChange = function(event) {
                if (getStoredTheme()) return;
                var nextTheme = event.matches ? 'dark-gray' : DEFAULT_THEME;
                document.documentElement.setAttribute('data-theme', nextTheme);
                updateThemeUI(nextTheme);
                syncThemeColor(nextTheme);
            };
            if (typeof themeQuery.addEventListener === 'function') {
                themeQuery.addEventListener('change', handleThemeQueryChange);
            } else if (typeof themeQuery.addListener === 'function') {
                themeQuery.addListener(handleThemeQueryChange);
            }
        }
    }

    // ── 构建面板 HTML ──
    function buildPanelHTML() {
        var html = '';
        html += '<div class="theme-panel-header">';
        html += '  <div class="theme-panel-title">设置</div>';
        html += '  <button class="theme-panel-close" onclick="toggleThemePanel()" title="关闭">×</button>';
        html += '</div>';

        // 阅读主题（5 种色卡）
        html += '<div class="theme-section">';
        html += '  <div class="theme-section-title">阅读主题</div>';
        html += '  <div class="theme-options" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">';
        var themes = [
            { value: 'gray-white',   label: '灰白',   bg: '#FAF8F5', fg: '#3D2B1F' },
            { value: 'warm-yellow',  label: '米黄',   bg: '#F6F3EB', fg: '#3D2B1F' },
            { value: 'light-yellow', label: '浅黄',   bg: '#F6F0DA', fg: '#3D2B1F' },
            { value: 'dark-gray',    label: '深灰',   bg: '#3D3B38', fg: '#F0E8E0' },
            { value: 'night',        label: '黑夜',   bg: '#1E1C1A', fg: '#E0D8D0' }
        ];
        themes.forEach(function(t) {
            html += '<div class="theme-swatch-card" data-theme="' + t.value + '" '
                  + 'style="width:56px;height:36px;border-radius:8px;cursor:pointer;display:flex;'
                  + 'align-items:center;justify-content:center;font-size:14px;'
                  + 'background:' + t.bg + ';color:' + t.fg + ';border:2px solid transparent;'
                  + '-webkit-tap-highlight-color:transparent" '
                  + 'onclick="setTheme(\'' + t.value + '\')">'
                  + t.label + '</div>';
        });
        html += '  </div>';
        html += '</div>';

        // 字体大小（A→A 滑块，8 级）
        html += '<div class="theme-section">';
        html += '  <div class="theme-section-title">字体大小</div>';
        html += '  <div class="font-size-slider-container">';
        html += '    <span class="font-label-small">A</span>';
        html += '    <input type="range" class="font-size-slider" id="fontSizeSlider" '
              + '           min="0" max="7" step="1" value="' + defaultSizeIndex + '" '
              + '           oninput="handleFontSliderChange(this.value)">';
        html += '    <span class="font-label-large">A</span>';
        html += '    <span class="font-size-value" id="fontSizeDisplay">' + fontSizes[defaultSizeIndex] + 'px</span>';
        html += '  </div>';
        html += '</div>';


        // 语言版本管理（动态填充）
        html += '<div class="theme-section" id="cxLangVersionSection" style="display:none"></div>';

        html += '<div class="theme-section" style="padding-block:4px">';
        html += '  <button type="button" id="cxDataSync" class="more-menu-item" style="width:100%;border:0;background:transparent;justify-content:space-between">';
        html += '    数据与同步<span aria-hidden="true">›</span></button>';
        html += '</div>';

        // 版本信息
        html += '<div class="theme-section" style="text-align:center;padding:8px 0 4px">';
        html += '  <span id="versionInfoText" style="font-size:14px;color:var(--text-muted,#999)"></span>';
        html += '</div>';

        return html;
    }

    // ── 语言版本管理 UI ──
    function buildLangVersionUI() {
        var container = document.getElementById('cxLangVersionSection');
        if (!container) return;
        if (!window.CXBible || !window.CXBible.getAvailableVersions) return;

        var available = window.CXBible.getAvailableVersions();
        if (!available || !available.length) return;

        var active = window.CXBible.getActiveVersions();
        var _lt = (window.CXI18n && window.CXI18n.t) ? window.CXI18n.t.bind(window.CXI18n) : function(k) { return k; };

        var html = '<div class="theme-section-title">' + _lt('lang_versions_title') + '</div>';
        html += '<div style="font-size:13px;color:var(--text-muted,#999);padding:0 6px 8px;line-height:1.5">' + _lt('lang_primary_hint') + '</div>';
        html += '<div id="cxLangList"></div>';

        container.innerHTML = html;
        container.style.display = '';
        renderLangList();

        function getVerLabel(lang) {
            var key = 'version_' + lang.replace(/-/g, '_');
            var label = _lt(key);
            if (label === key) {
                for (var i = 0; i < available.length; i++) {
                    if (available[i].lang === lang) return available[i].label || lang;
                }
                return lang;
            }
            return label;
        }

        function renderLangList() {
            var listEl = document.getElementById('cxLangList');
            if (!listEl) return;
            active = window.CXBible.getActiveVersions();

            var h = '';
            // ── 激活版本（按顺序）──
            active.forEach(function(lang, idx) {
                var isPrimary = (idx === 0);
                var label = getVerLabel(lang);

                h += '<div class="cx-lang-row" data-lang="' + lang + '" style="display:flex;align-items:center;padding:9px 6px;border-bottom:1px solid var(--border,rgba(0,0,0,.06))">';
                h += '<span style="width:22px;text-align:center;font-size:14px;color:var(--text-muted,#999);font-weight:600;flex-shrink:0">' + (idx + 1) + '</span>';
                h += '<span style="flex:1;font-size:15px;color:var(--text,#333);padding-left:6px">' + label + '</span>';

                if (isPrimary) {
                    h += '<span style="font-size:14px;background:var(--brand,#8B4513);color:#fff;padding:2px 8px;border-radius:10px;flex-shrink:0;margin-right:4px">' + _lt('lang_version_primary') + '</span>';
                } else {
                    // 上移按钮（第 2 位可上移成为主版本/主语言）
                    var canUp = (idx > 0);
                    h += '<button class="cx-lang-move-btn" data-action="lang-move-up" data-lang="' + lang + '" data-idx="' + idx + '"'
                      + (canUp ? '' : ' disabled style="opacity:.3;cursor:not-allowed"')
                      + ' style="background:none;border:none;cursor:pointer;padding:4px 6px;font-size:16px;color:var(--text-muted,#666);-webkit-tap-highlight-color:transparent" title="' + _lt('lang_move_up') + '">↑</button>';
                    // 下移按钮
                    var canDown = (idx < active.length - 1);
                    h += '<button class="cx-lang-move-btn" data-action="lang-move-down" data-lang="' + lang + '" data-idx="' + idx + '"'
                      + (canDown ? '' : ' disabled style="opacity:.3;cursor:not-allowed"')
                      + ' style="background:none;border:none;cursor:pointer;padding:4px 6px;font-size:16px;color:var(--text-muted,#666);-webkit-tap-highlight-color:transparent" title="' + _lt('lang_move_down') + '">↓</button>';
                    // 停用按钮（至少保留一个激活版本）
                    var canDeactivate = (active.length > 1);
                    h += '<button class="cx-lang-act-btn" data-action="lang-deactivate" data-lang="' + lang + '"'
                      + (canDeactivate ? '' : ' disabled')
                      + ' style="background:none;border:1px solid var(--border,#ccc);border-radius:4px;cursor:pointer;padding:3px 8px;font-size:14px;color:var(--text-muted,#999);margin-left:4px;-webkit-tap-highlight-color:transparent'
                      + (canDeactivate ? '' : ';opacity:.3;cursor:not-allowed') + '">✕</button>';
                }
                h += '</div>';
            });

            // ── 可用但未激活的版本 ──
            var inactive = [];
            available.forEach(function(ver) {
                if (active.indexOf(ver.lang) === -1) {
                    // 分片已随构建内置（bible-versions.json bundled）或已下载 → 可直接激活
                    var installed = ver.bundled === true ||
                        !!(window.CXLanguagePack && window.CXLanguagePack.isInstalled(ver.lang));
                    inactive.push({ lang: ver.lang, installed: installed, bundled: ver.bundled === true });
                }
            });

            if (inactive.length > 0) {
                h += '<div style="padding:8px 6px 4px;font-size:14px;color:var(--text-muted,#999)">' + _lt('lang_display_order_hint') + '</div>';
                inactive.forEach(function(item) {
                    var label = getVerLabel(item.lang);
                    h += '<div class="cx-lang-row" style="display:flex;align-items:center;padding:9px 6px;border-bottom:1px solid var(--border,rgba(0,0,0,.06));opacity:.7">';
                    h += '<span style="width:22px;text-align:center;font-size:14px;color:var(--text-muted,#ccc);flex-shrink:0">–</span>';
                    h += '<span style="flex:1;font-size:15px;color:var(--text-muted,#999);padding-left:6px">' + label + '</span>';

                    if (item.installed) {
                        h += '<button class="cx-lang-act-btn" data-action="lang-activate" data-lang="' + item.lang + '"'
                          + ' style="background:var(--brand,#8B4513);color:#fff;border:none;border-radius:5px;cursor:pointer;padding:4px 12px;font-size:14px;font-weight:600;-webkit-tap-highlight-color:transparent">✓</button>';
                        // 随构建内置的版本不可删除（删了也不影响内置数据），不显示删除按钮
                        if (!item.bundled) {
                            h += '<button class="cx-lang-act-btn" data-action="lang-delete" data-lang="' + item.lang + '"'
                              + ' style="background:none;border:1px solid var(--border,#ccc);border-radius:4px;cursor:pointer;padding:3px 8px;font-size:14px;color:var(--text-muted,#999);margin-left:6px;-webkit-tap-highlight-color:transparent">🗑</button>';
                        }
                    } else {
                        if (navigator.onLine) {
                            h += '<button class="cx-lang-act-btn" data-action="lang-download" data-lang="' + item.lang + '"'
                              + ' style="background:var(--brand,#8B4513);color:#fff;border:none;border-radius:5px;cursor:pointer;padding:4px 12px;font-size:14px;font-weight:600;-webkit-tap-highlight-color:transparent">↓</button>';
                        } else {
                            h += '<span style="font-size:14px;color:var(--text-muted,#999)">' + _lt('lang_pack_no_network') + '</span>';
                        }
                    }
                    h += '</div>';
                });
            }

            listEl.innerHTML = h;
            bindLangEvents();
        }

        function bindLangEvents() {
            var listEl = document.getElementById('cxLangList');
            if (!listEl || listEl._langBound) return;
            listEl._langBound = true;

            listEl.addEventListener('click', function(e) {
                var btn = e.target.closest ? e.target.closest('[data-action]') : null;
                if (!btn) return;
                // 列表重绘会移除点击目标，避免冒泡后被误判为面板外部点击。
                e.stopPropagation();
                var action = btn.dataset.action;
                var lang = btn.dataset.lang;
                var idx = parseInt(btn.dataset.idx || '0');

                if (action === 'lang-move-up' && idx > 0) {
                    window.CXBible.moveVersion(idx, idx - 1);
                    renderLangList();
                    refreshReadingView();
                } else if (action === 'lang-move-down' && idx < active.length - 1) {
                    window.CXBible.moveVersion(idx, idx + 1);
                    renderLangList();
                    refreshReadingView();
                } else if (action === 'lang-activate') {
                    window.CXBible.addActiveVersion(lang);
                    renderLangList();
                    refreshReadingView();
                } else if (action === 'lang-deactivate') {
                    window.CXBible.removeActiveVersion(lang);
                    renderLangList();
                    refreshReadingView();
                } else if (action === 'lang-download') {
                    btn.disabled = true;
                    btn.textContent = '…';
                    if (window.CXLanguagePack) {
                        window.CXLanguagePack.download(lang, function(p) {
                            btn.textContent = p.percent + '%';
                        }).then(function() {
                            window.CXBible.addActiveVersion(lang);
                            renderLangList();
                            refreshReadingView();
                        }).catch(function() {
                            btn.disabled = false;
                            btn.textContent = '↓';
                        });
                    }
                } else if (action === 'lang-delete') {
                    if (window.CXLanguagePack && confirm(_lt('lang_pack_confirm_delete'))) {
                        window.CXLanguagePack.delete(lang).then(function() {
                            renderLangList();
                        }).catch(function() {});
                    }
                }
            });
        }

        function refreshReadingView() {
            // 按当前页面刷新，避免语言切换把用户从其它页面踢回正文页
            var body = document.body;
            if (body.classList.contains('cx-reading-plan-page')) {
                // 读经计划页：清语言缓存并重渲染当前天（保持计划/天次不变）
                try {
                    window.dispatchEvent(new CustomEvent('cx:primaryLangChanged', {
                        detail: { lang: localStorage.getItem('bible_primary_lang') }
                    }));
                } catch (e) {}
                return;
            }
            if (body.classList.contains('cx-bible-page')) {
                if (window.CXBible && window.CXBible.refresh) window.CXBible.refresh();
            }
            // 其它页面（书卷列表/统计等）：仅保存设置，不触发跳转
        }
    }

    // ── 初始化设置面板操作区 ──
    function initSettingsActions() {
        window.CX = window.CX || {};

        document.getElementById('cxDataSync').addEventListener('click', function() {
            if (!window.CX.sync || typeof window.CX.sync.show !== 'function') {
                window.alert('同步组件未加载，请刷新后重试。');
                return;
            }
            window.toggleThemePanel();
            window.CX.sync.show();
        });

        // 使用时长跟踪
        (function() {
            try {
                if (!localStorage.getItem('cx_first_use')) {
                    localStorage.setItem('cx_first_use', Date.now().toString());
                }
            } catch(e) {}
        })();


        // 语言版本管理（等待 CXBible 就绪后渲染）
        (function() {
            function tryBuildLangUI() {
                if (window.CXBible && window.CXBible.getAvailableVersions &&
                    window.CXBible.getAvailableVersions().length > 0) {
                    buildLangVersionUI();
                } else {
                    setTimeout(tryBuildLangUI, 500);
                }
            }
            tryBuildLangUI();
        })();

        // 版本信息
        updateVersionInfo();
    }



    // ── 版本信息 ──
    function updateVersionInfo() {
        var el = document.getElementById('versionInfoText');
        if (!el) return;
        var ver = '';
        try {
            ver = localStorage.getItem('cx_apk_version') || localStorage.getItem('cx_pwa_version') || '';
        } catch(e) {}
        if (!ver) {
            try {
                var vEl = document.querySelector('meta[name="app-version"]');
                if (vEl) ver = vEl.getAttribute('content') || '';
            } catch(e) {}
        }
        el.textContent = ver ? ('v' + ver) : '';
    }

    // ── 清除数据对话框 ──
    function showClearDialog(onConfirm) {
        var selected = 'regular';
        var dlg = window.CX.openDialog({
            id: 'cxClearDialogMask',
            html: [
                '<div class="cx-dialog">',
                '  <div class="cx-dialog-title">清除数据</div>',
                '  <div class="cx-dialog-desc">选择要清除的内容</div>',
                '  <div class="cx-dialog-opts">',
                '    <div class="cx-dialog-opt selected" data-val="regular">',
                '      <div class="cx-dialog-opt-icon">🧾</div>',
                '      <div class="cx-dialog-opt-body">',
                '        <div class="cx-dialog-opt-title">常规数据</div>',
                '        <div class="cx-dialog-opt-sub">离线缓存、阅读进度、字体语速设置<br>保留划线笔记</div>',
                '      </div>',
                '    </div>',
                '    <div class="cx-dialog-opt" data-val="notes">',
                '      <div class="cx-dialog-opt-icon">📝</div>',
                '      <div class="cx-dialog-opt-body">',
                '        <div class="cx-dialog-opt-title">划线笔记</div>',
                '        <div class="cx-dialog-opt-sub">仅清除所有划线和高亮<br>保留其他设置</div>',
                '      </div>',
                '    </div>',
                '  </div>',
                '  <div class="cx-dialog-actions">',
                '    <button class="cx-dialog-cancel" data-action="cancel">取消</button>',
                '    <button class="cx-dialog-confirm" data-action="confirm">确定清除</button>',
                '  </div>',
                '</div>'
            ].join('')
        });
        if (!dlg) return;

        dlg.mask.addEventListener('click', async function(e) {
            var t = e.target;
            var opt = t.closest ? t.closest('.cx-dialog-opt') : null;
            if (opt && opt.getAttribute('data-val')) {
                selected = opt.getAttribute('data-val');
                var opts = dlg.mask.querySelectorAll('.cx-dialog-opt');
                for (var i = 0; i < opts.length; i++) { opts[i].classList.remove('selected'); }
                opt.classList.add('selected');
                return;
            }
            if (t.getAttribute('data-action') === 'cancel') {
                dlg.close();
                return;
            }
            if (t.getAttribute('data-action') === 'confirm') {
                dlg.close();
                var statusEl = document.getElementById('actionStatus');
                if (statusEl) { statusEl.textContent = '🧹 正在清理中，请稍候...'; statusEl.className = 'cache-status'; }
                // 常规清理会移除本地读经计划，先重置同步基线，防止下次同步把清理当作远端删除。
                if (selected === 'regular') {
                    try {
                        localStorage.removeItem('stmn_sync_bible_initialized');
                        localStorage.removeItem('stmn_sync_bible_server');
                        await window.localforage.createInstance({ name: 'stmn_sync_bible', storeName: 'records' }).clear();
                    } catch (err) {
                        window.alert('无法清除同步记录，请检查本机存储后重试。');
                        return;
                    }
                }
                if (onConfirm) { onConfirm(selected); return; }
                // 内置实现（非主页）
                if (selected === 'notes') {
                    var doReload = function() {
                        try { localStorage.removeItem('cx_highlights'); } catch(e) {}
                        try { localStorage.removeItem('cx_highlights_bak'); } catch(e) {}
                        try { localStorage.removeItem('cx_highlights_bak_ts'); } catch(e) {}
                        try { localStorage.removeItem('cx_hl_migrated'); } catch(e) {}
                        if (statusEl) { statusEl.textContent = '✓ 划线笔记已清除，即将刷新...'; statusEl.className = 'cache-status success'; }
                        window.location.reload(true);
                    };
                    var clearP = (window.CXHighlight && window.CXHighlight.clearAllHighlightsForce)
                        ? window.CXHighlight.clearAllHighlightsForce()
                        : Promise.resolve();
                    clearP.then(doReload).catch(doReload);
                    return;
                }
                var steps = [];
                if ('serviceWorker' in navigator) {
                    steps.push(navigator.serviceWorker.getRegistrations().then(function(regs) {
                        return Promise.all(regs.map(function(r) { return r.unregister(); }));
                    }).catch(function() {}));
                }
                if ('caches' in window) {
                    steps.push(caches.keys().then(function(keys) {
                        return Promise.all(keys.map(function(k) { return caches.delete(k); }));
                    }).catch(function() {}));
                }
                try {
                    var theme = localStorage.getItem('readingTheme');
                    var fontSize = localStorage.getItem('globalFontSize');
                    var highlights = localStorage.getItem('cx_highlights');
                    var firstUse = localStorage.getItem('cx_first_use');
                    var activeMs = localStorage.getItem('bible_active_ms');
                    for (var i = localStorage.length - 1; i >= 0; i--) {
                        var k = localStorage.key(i); if (k) localStorage.removeItem(k);
                    }
                    if (theme)      localStorage.setItem('readingTheme', theme);
                    if (fontSize)   localStorage.setItem('globalFontSize', fontSize);
                    if (highlights) localStorage.setItem('cx_highlights', highlights);
                    if (firstUse)   localStorage.setItem('cx_first_use', firstUse);
                    if (activeMs)   localStorage.setItem('bible_active_ms', activeMs);
                } catch(ex) {}
                Promise.all(steps).then(function() {
                    try{window.history.replaceState(null,'',window.location.pathname);}catch(e){}
                    window.location.reload();
                });
            }
        });
    }
    window.CX = window.CX || {};
    window.CX.showClearDialog = showClearDialog;
    window.CX.showGuideDialog = showGuideDialog;
    window.CX.showFeedbackDialog = showFeedbackDialog;
    window.CX.showSponsorDialog = showSponsorDialog;


    // ── 使用说明对话框（圣经版）──
    function showGuideDialog() {
        var _guideSec = function(title, items) {
            var rows = items.map(function(it) {
                return '<div style="display:flex;gap:8px;padding:5px 0;align-items:flex-start">' +
                    '<span style="flex-shrink:0;width:20px;text-align:center">' + it[0] + '</span>' +
                    '<div style="flex:1;min-width:0"><span style="font-weight:500;color:var(--heading)">' + it[1] + '</span>' +
                    (it[2] ? '<div style="font-size:14px;color:var(--text-secondary);margin-top:2px;line-height:1.5">' + it[2] + '</div>' : '') +
                    '</div></div>';
            }).join('');
            return '<div style="margin-bottom:14px">' +
                '<div style="font-size:14px;font-weight:600;color:var(--brand);margin-bottom:8px;padding-bottom:5px;border-bottom:1px solid var(--border)">' + title + '</div>' +
                rows + '</div>';
        };

        var html = '<div class="cx-dialog" style="max-width:420px;padding:0;position:relative;max-height:80vh;display:flex;flex-direction:column">' +
            '<div style="padding:14px 16px 10px;font-size:16px;font-weight:600;color:var(--heading);flex-shrink:0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">' +
                '<span>📖 使用说明</span>' +
                '<button id="cxGuideClose" style="width:28px;height:28px;border-radius:50%;border:none;background:transparent;color:var(--text-secondary);cursor:pointer;font-size:16px;display:flex;align-items:center;justify-content:center" title="关闭">×</button>' +
            '</div>' +
            '<div style="flex:1;overflow-y:auto;padding:12px 16px 16px;line-height:1.6;font-size:14px;color:var(--text)">' +
                _guideSec('🎨 阅读设置', [
                    ['🌓', '主题切换', '灰白 / 米黄 / 浅黄 / 深灰 / 黑夜五种主题，未手动选择时跟随手机深浅色自动切换'],
                    ['🔤', '字体大小', '拖动滑块调节字号，设置自动保存，所有页面生效']
                ]) +
                _guideSec('📚 经文浏览', [
                    ['📖', '书卷导航', '双栏布局：左侧选书卷，右侧选章节，支持旧约/新约切换'],
                    ['📑', '浏览历史', '自动记录最近阅读的章节，方便快速回到上次阅读位置'],
                    ['🔍', '全文搜索', '输入关键词搜索经文和注解，点击结果直接跳转']
                ]) +
                _guideSec('🔊 朗读功能', [
                    ['▶️', '播放控制', '底部控制栏：播放 / 暂停、进度条拖动、时间显示'],
                    ['⏩', '变速朗读', '支持多档语速，朗读中也可随时切换'],
                    ['🔄', '循环播放', '点击循环按钮，反复朗读当前页面'],
                    ['💡', '朗读高亮', '朗读时自动高亮当前句子，跟随进度移动'],
                    ['📖', '经文朗读', '朗读时经文缩写自动读为完整书名'],
                    ['📱', '后台朗读', '支持锁屏和后台朗读，通知栏显示标题和控制按钮']
                ]) +
                _guideSec('📜 经文系统', [
                    ['✝️', '经文弹框', '点击经文引用，弹出窗口显示完整经文'],
                    ['🔗', '串珠经文', '弹框内点击串珠编号，展开相关经文'],
                    ['📌', '注脚查看', '弹框内点击注脚编号，展开对应注解内容'],
                    ['🔍', '自动识别', '正文中的中文经文引用自动识别为可点击链接']
                ]) +
                _guideSec('✏️ 划线笔记', [
                    ['🖍️', '添加划线', '长按选择文字即可添加高亮、颜色标记或下划线'],
                    ['🗑️', '删除标记', '点击已有划线，在弹出菜单中点击「删除」移除'],
                    ['📓', '添加笔记', '点击划线旁的 📝 图标，输入笔记内容'],
                    ['💾', '自动保存', '划线和笔记保存在本机，卸载应用前不会丢失']
                ]) +
                _guideSec('⚙️ 应用', [
                    ['🧭', '底部工具栏', '书卷导航、朗读、设置、目录、更多功能一键直达'],
                    ['↩️', '返回导航', '按返回键逐层回退：内容→目录→主页→退出'],
                    ['📍', '位置记忆', '自动记住每个章节的阅读位置，下次打开自动恢复'],
                    ['🔄', '检查更新', '设置中的「检查更新」可查看是否有新版本'],
                    ['📲', '安装桌面', '添加到手机桌面后像原生应用一样使用，支持离线打开']
                ]) +
            '</div>' +
            '</div>';

        var dlg = window.CX.openDialog({
            id: 'cxGuideDialogMask',
            html: html
        });
        if (!dlg) return;

        var closeBtn = document.getElementById('cxGuideClose');
        if (closeBtn) closeBtn.addEventListener('click', dlg.close);
    }

    // ══ 顾念微工：累计前台使用时长 + 定时开放（通用逻辑见 sponsor-core.js，三端同一份）═════════════
    window.CX = window.CX || {};
    if (!window.CX.sponsor) {
        window.CX.sponsor = window.CXSponsor.createSponsor({
            servers: function() { return window.CX_SERVERS || {}; },
            entryId: 'cxSponsorMenuItem',
            entryDisplay: 'flex',
            closeId: 'cxSponsorClose',
            activeKey: 'bible_active_ms',
            linkClass: 'cx-sponsor-link',
            linksClass: 'cx-sponsor-links',
            onOpen: function() { showSponsorDialog(); }
        });
        window.CX.activeTimeTracker = window.CX.sponsor.tracker;
        window.CX.isSponsorOpen = function() { return window.CX.sponsor.isOpen(); };
        window.CX.sponsorEntryVisible = function() { return window.CX.sponsor.entryVisible(); };
        window.CX.evaluateSponsor = function() { window.CX.sponsor.evaluate(); };
        window.CX.sponsor.start();
    } else {
        window.CX.evaluateSponsor();
    }

    // ── 赞助对话框（远程获取二维码图片）──
    function showSponsorDialog() {
        // 定时开放：非开放时段不弹窗（入口已隐藏，此处兜底直达调用）
        if (window.CX.isSponsorOpen && !window.CX.isSponsorOpen()) return;

        var sponsorCfg = window.CX_SPONSOR || {};
        var serverImages = (window.CX_SERVERS && window.CX_SERVERS.sponsorImages) || {};
        var wxQr = sponsorCfg.wxQr || serverImages.wx || null;
        var zfbQr = sponsorCfg.zfbQr || serverImages.zfb || null;
        var isDeferred = sponsorCfg._deferred;

        // 如果两个二维码都没有且非 deferred，降级显示文字
        var hasQr = !!(wxQr || zfbQr) || isDeferred;
        var defaultType = wxQr ? 'wx' : 'zfb';

        var bodyHtml;
        if (hasQr) {
            bodyHtml = [
                '  <div class="cx-sponsor-tabs">',
                wxQr ? '  <div class="cx-sponsor-tab active" data-type="wx" onclick="window.CX._switchSponsorTab(\'wx\')">微信</div>' : '',
                zfbQr ? '  <div class="cx-sponsor-tab' + (!wxQr ? ' active' : '') + '" data-type="zfb" onclick="window.CX._switchSponsorTab(\'zfb\')">支付宝</div>' : '',
                '  </div>',
                '  <div class="cx-sponsor-img-wrap">',
                '    <div class="cx-sponsor-loading" id="cxSponsorLoading">加载中…</div>',
                '    <img class="cx-sponsor-qr" id="cxSponsorQrImg" style="display:none" alt="二维码">',
                '  </div>'
            ].join('');
        } else {
            bodyHtml = '  <div style="padding:20px;text-align:center;color:var(--text-muted,#999);font-size:14px;line-height:1.8">感谢您的支持与关爱<br>愿神赐福与您</div>';
        }

        var dlg = window.CX.openDialog({
            id: 'cxSponsorMask',
            html: [
                '<div class="cx-sponsor-box">',
                '  <div class="cx-sponsor-close" id="cxSponsorClose">×</div>',
                '  <div class="cx-sponsor-title">❤️ 顾念微工</div>',
                '  <div class="cx-sponsor-desc">蒙福有余，可助这盏灯不灭 🌟</div>',
                bodyHtml,
                window.CX.sponsor.linksHtml(),
                '</div>'
            ].join('\n')
        });
        if (!dlg) return;

        dlg.mask.addEventListener('click', function(e) {
            if (e.target.id === 'cxSponsorClose') { dlg.close(); return; }
            var a = e.target.closest ? e.target.closest('.cx-sponsor-link') : null;
            if (a) {
                e.preventDefault();
                window.CX.sponsor.openLink(parseInt(a.getAttribute('data-idx'), 10));
            }
        });

        // 切换标签逻辑
        window.CX._switchSponsorTab = function(type) {
            var tabs = dlg.mask.querySelectorAll('.cx-sponsor-tab');
            for (var i = 0; i < tabs.length; i++) {
                tabs[i].classList.toggle('active', tabs[i].getAttribute('data-type') === type);
            }
            _loadQrImage(type);
        };

        // 加载二维码图片
        function _loadQrImage(type) {
            var cfg = window.CX_SPONSOR || {};
            var url = type === 'wx' ? (cfg.wxQr || wxQr) : (cfg.zfbQr || zfbQr);
            if (!url) return;
            wxQr = cfg.wxQr || wxQr;
            zfbQr = cfg.zfbQr || zfbQr;
            var loading = document.getElementById('cxSponsorLoading');
            var img = document.getElementById('cxSponsorQrImg');
            if (!img) return;
            img.style.display = 'none';
            if (loading) { loading.style.display = ''; loading.textContent = '加载中…'; }
            img.onload = function() {
                img.style.display = '';
                if (loading) loading.style.display = 'none';
            };
            img.onerror = function() {
                img.style.display = 'none';
                if (loading) loading.textContent = '二维码加载失败';
            };
            img.src = url;
        }

        // 初始加载默认二维码（deferred 时仅展示加载占位，等 fetch 完成后再加载图片）
        if (hasQr && !isDeferred) {
            _loadQrImage(defaultType);
        }

        // 暴露给 deferred 场景：fetch 完成后调用以加载二维码图片
        window.CX._loadSponsorQrImage = _loadQrImage;
    }

    // ── 反馈问题对话框 ──
    function showFeedbackDialog() {
        var PUSH_URLS = (window.CX_SERVERS && window.CX_SERVERS.push) || [];
        var MAX_LEN = 500;

        var dlg = window.CX.openDialog({
            id: 'cxFeedbackMask',
            html: [
                '<div class="cx-feedback-box">',
                '  <div class="cx-feedback-header">',
                '    <div class="cx-feedback-title">💬 反馈问题</div>',
                '    <button class="cx-feedback-close" id="cxFeedbackClose">×</button>',
                '  </div>',
                '  <div class="cx-feedback-body">',
                '    <textarea class="cx-feedback-textarea" id="cxFeedbackText" maxlength="' + MAX_LEN + '" placeholder="请描述您遇到的问题或建议…"></textarea>',
                '    <div class="cx-feedback-count" id="cxFeedbackCount">0/' + MAX_LEN + '</div>',
                '    <div class="cx-feedback-tip">⚠️ 请先确认已是最新版本，部分问题在新版中已修复。</div>',
                window.SharedTTS && window.SharedTTS.openDiagnostics ? '    <div class="cx-feedback-tip">朗读没声音？试试 <button type="button" id="cxFeedbackTtsDiagBtn" style="color:var(--brand);background:none;border:none;font:inherit;cursor:pointer">朗读诊断</button></div>' : '',
                '    <div class="cx-feedback-status" id="cxFeedbackStatus"></div>',
                '  </div>',
                '  <div class="cx-feedback-actions">',
                '    <button class="cx-feedback-cancel" id="cxFeedbackCancelBtn">取消</button>',
                '    <button class="cx-feedback-submit" id="cxFeedbackSubmitBtn">发送</button>',
                '  </div>',
                '</div>'
            ].join('')
        });
        if (!dlg) return;

        setTimeout(function() {
            var ta = document.getElementById('cxFeedbackText');
            if (ta) ta.focus();
        }, 100);

        var closeBtn = document.getElementById('cxFeedbackClose');
        if (closeBtn) closeBtn.addEventListener('click', dlg.close);

        var ttsDiagEntry = dlg.mask.querySelector('#cxFeedbackTtsDiagBtn');
        if (ttsDiagEntry) ttsDiagEntry.addEventListener('click', function() {
            window.SharedTTS.openDiagnostics(window.CX, 'cx');
        });

        var cancelBtn = document.getElementById('cxFeedbackCancelBtn');
        if (cancelBtn) cancelBtn.addEventListener('click', dlg.close);

        var textarea = document.getElementById('cxFeedbackText');
        var countEl = document.getElementById('cxFeedbackCount');
        if (textarea && countEl) {
            var _composing = false;
            function updateCount() { countEl.textContent = textarea.value.length + '/' + MAX_LEN; }
            textarea.addEventListener('compositionstart', function() { _composing = true; });
            textarea.addEventListener('compositionend', function() { _composing = false; updateCount(); });
            textarea.addEventListener('input', function() { if (!_composing) updateCount(); });
        }

        var submitBtn = document.getElementById('cxFeedbackSubmitBtn');
        var statusEl = document.getElementById('cxFeedbackStatus');
        if (submitBtn) {
            submitBtn.addEventListener('click', function() {
                var text = textarea ? textarea.value.trim() : '';
                if (!text) {
                    if (statusEl) { statusEl.textContent = '请输入反馈内容'; statusEl.className = 'cx-feedback-status error'; }
                    return;
                }
                submitBtn.disabled = true;
                submitBtn.textContent = '发送中…';
                if (statusEl) { statusEl.textContent = ''; statusEl.className = 'cx-feedback-status'; }

                // 收集设备信息
                var ua = navigator.userAgent || '';
                var platform = navigator.platform || '';
                var screenInfo = (screen.width || 0) + 'x' + (screen.height || 0);
                var appVer = '';
                try {
                    var vEl = document.querySelector('meta[name="app-version"]');
                    if (vEl) appVer = vEl.getAttribute('content') || '';
                    if (!appVer) appVer = localStorage.getItem('cx_apk_version') || localStorage.getItem('cx_pwa_version') || '';
                } catch(e) {}

                // 运行环境：APK / PWA / 浏览器
                var runEnv = '浏览器';
                try {
                    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
                        runEnv = 'APK';
                    } else if (window.navigator.standalone === true ||
                               (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)) {
                        runEnv = 'PWA';
                    }
                } catch(e) {}

                // 拆解 UA 字段
                function parseUA(uaStr) {
                    var lines = [];
                    // OS + 机型
                    var os = '';
                    var m;
                    if ((m = uaStr.match(/Android\s+([\d.]+)/i))) {
                        os = 'Android ' + m[1];
                        var dev = uaStr.match(/;\s*([^;()]+?)\s+Build\//i) ||
                                  uaStr.match(/;\s*([^;()]+?)\s*\)/i);
                        if (dev) {
                            var model = dev[1].trim();
                            if (!/^Android\s/i.test(model) && !/^Linux$/i.test(model)) {
                                os += ' / ' + model;
                            }
                        }
                    } else if ((m = uaStr.match(/iPhone OS ([\d_]+)/i))) {
                        os = 'iOS ' + m[1].replace(/_/g, '.');
                    } else if ((m = uaStr.match(/iPad.*OS ([\d_]+)/i))) {
                        os = 'iPadOS ' + m[1].replace(/_/g, '.');
                    } else if ((m = uaStr.match(/Windows NT ([\d.]+)/i))) {
                        var winMap = {'10.0':'10/11','6.3':'8.1','6.2':'8','6.1':'7'};
                        os = 'Windows ' + (winMap[m[1]] || m[1]);
                    } else if ((m = uaStr.match(/Mac OS X ([\d_]+)/i))) {
                        os = 'macOS ' + m[1].replace(/_/g, '.');
                    } else if (/Linux/i.test(uaStr)) {
                        os = 'Linux';
                    }
                    if (os) lines.push('系统: ' + os);
                    // 浏览器 / WebView
                    var browser = '';
                    if (/wv\)/.test(uaStr) || /; wv/.test(uaStr)) {
                        var wvVer = uaStr.match(/Chrome\/([\d.]+)/i);
                        browser = 'WebView (Chrome/' + (wvVer ? wvVer[1] : '?') + ')';
                    } else if ((m = uaStr.match(/Edg\/([\d.]+)/i))) {
                        browser = 'Edge ' + m[1];
                    } else if ((m = uaStr.match(/OPR\/([\d.]+)/i))) {
                        browser = 'Opera ' + m[1];
                    } else if ((m = uaStr.match(/Chrome\/([\d.]+)/i))) {
                        browser = 'Chrome ' + m[1];
                    } else if ((m = uaStr.match(/Firefox\/([\d.]+)/i))) {
                        browser = 'Firefox ' + m[1];
                    } else if ((m = uaStr.match(/Version\/([\d.]+).*Safari/i))) {
                        browser = 'Safari ' + m[1];
                    }
                    if (browser) lines.push('浏览器: ' + browser);
                    return lines;
                }
                var uaLines = parseUA(ua);

                function doSend(ip, region) {
                    var ipStr = region ? ip + ' (' + region + ')' : ip;
                    var deviceLines = [
                        'IP: ' + ipStr,
                        '环境: ' + runEnv,
                        '平台: ' + platform,
                        '屏幕: ' + screenInfo,
                        appVer ? '版本: ' + appVer : '',
                    ].concat(uaLines).filter(Boolean).join('\n');

                    var errorLog = (window.CX && window.CX.errorLog) ? window.CX.errorLog.get() : [];
                    var logLines = '';
                    if (errorLog.length > 0) {
                        var fmt = errorLog.slice(-12).map(function(e) {
                            var d = new Date(e.t);
                            var ts = (d.getMonth()+1) + '/' + d.getDate() + ' '
                                   + String(d.getHours()).padStart(2,'0') + ':'
                                   + String(d.getMinutes()).padStart(2,'0') + ':'
                                   + String(d.getSeconds()).padStart(2,'0');
                            return '[' + ts + '] ' + (e.s ? e.s + ' ' : '') + e.m;
                        }).join('\n');
                        logLines = '\n\n--- 错误日志 ---\n' + fmt;
                    }

                    var crashLog = (window.CX && window.CX.nativeCrashLog) ? window.CX.nativeCrashLog.get() : '';
                    if (crashLog) {
                        logLines += '\n\n--- 崩溃日志 ---\n' + crashLog.substring(0, 1200);
                    }

                    var content = text + '\n\n---\n' + deviceLines + logLines;

                    function tryPush(idx) {
                        if (idx >= PUSH_URLS.length) {
                            submitBtn.disabled = false;
                            submitBtn.textContent = '发送';
                            if (statusEl) { statusEl.textContent = '发送失败，请稍后重试'; statusEl.className = 'cx-feedback-status error'; }
                            return;
                        }
                        var ctrl = new AbortController();
                        var timer = setTimeout(function() { ctrl.abort(); }, 10000);
                        fetch(PUSH_URLS[idx], {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ title: '用户反馈', content: content }),
                            signal: ctrl.signal
                        })
                        .then(function(r) {
                            clearTimeout(timer);
                            if (!r.ok) throw new Error('HTTP ' + r.status);
                            return r.json();
                        })
                        .then(function() {
                            if (window.CX && window.CX.errorLog) window.CX.errorLog.clear();
                            if (window.CX && window.CX.nativeCrashLog) window.CX.nativeCrashLog.clear();
                            if (statusEl) { statusEl.textContent = '✓ 发送成功，感谢您的反馈！'; statusEl.className = 'cx-feedback-status success'; }
                            setTimeout(dlg.close, 1800);
                        })
                        .catch(function() { clearTimeout(timer); tryPush(idx + 1); });
                    }
                    tryPush(0);
                }

                // 获取真实 IP 及归属地（多级降级，每次最多等 5s）
                var _ip = window.CX_SERVERS && window.CX_SERVERS.ipApis;
                var IP_APIS = [
                    {
                        url: (_ip && _ip[0]) || '',
                        parse: function(t) {
                            var m = t.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
                            if (!m) return null;
                            var ip = m[1];
                            var rm = t.match(/来自于[：:]\s*(.+)/);
                            var region = rm ? rm[1].trim().replace(/\s+/g, ' ') : '';
                            return { ip: ip, region: region };
                        }
                    },
                    {
                        url: (_ip && _ip[1]) || '',
                        parse: function(t) {
                            try {
                                var d = JSON.parse(t);
                                var ip = d.ip || '';
                                var parts = [d.country, d.region, d.city].filter(Boolean);
                                return ip ? { ip: ip, region: parts.join(' ') } : null;
                            } catch(e) { return null; }
                        }
                    }
                ];
                function fetchIp(idx) {
                    if (idx >= IP_APIS.length) { doSend('未知', ''); return; }
                    var api = IP_APIS[idx];
                    var ctrl = new AbortController();
                    var timer = setTimeout(function() { ctrl.abort(); }, 5000);
                    fetch(api.url, { cache: 'no-cache', signal: ctrl.signal })
                        .then(function(r) { clearTimeout(timer); return r.text(); })
                        .then(function(t) {
                            var res = api.parse(t);
                            if (res && res.ip) { doSend(res.ip, res.region || ''); } else { fetchIp(idx + 1); }
                        })
                        .catch(function() { clearTimeout(timer); fetchIp(idx + 1); });
                }
                fetchIp(0);
            });
        }
    }

    // ── 面板开关 ──
    var _themePanelBackFn = null;
    function closeThemePanelInternal(panel, overlay) {
        panel.classList.remove('show');
        if (overlay) overlay.classList.remove('show');
        unlockPageScroll();
    }

    window.toggleThemePanel = function() {
        var panel = document.getElementById('themePanel');
        if (!panel) return;
        var overlay = document.getElementById('themePanelOverlay');
        var willShow = !panel.classList.contains('show');
        if (willShow) {
            panel.classList.add('show');
            if (overlay) overlay.classList.add('show');
            lockPageScroll();
            _themePanelBackFn = function() {
                closeThemePanelInternal(panel, overlay);
            };
            window.CX.backStack.push(_themePanelBackFn);
        } else {
            closeThemePanelInternal(panel, overlay);
            if (_themePanelBackFn && window.CX.backStack.remove) {
                window.CX.backStack.remove(_themePanelBackFn);
            } else {
                window.CX.backStack.pop();
            }
        }
    };

    // ── 设置主题 ──
    window.setTheme = function(theme) {
        if (VALID_THEMES.indexOf(theme) === -1) return;
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('readingTheme', theme); } catch (e) {}
        updateThemeUI(theme);
        syncThemeColor(theme);
    };

    // ── 更新主题 UI 选中状态 ──
    function updateThemeUI(theme) {
        // 旧版 .theme-option 卡片
        document.querySelectorAll('.theme-option').forEach(function(option) {
            option.classList.toggle('active', option.getAttribute('data-theme') === theme);
        });
        // 新版 .theme-swatch-card 色卡
        document.querySelectorAll('.theme-swatch-card').forEach(function(card) {
            var isActive = card.getAttribute('data-theme') === theme;
            card.style.borderColor = isActive ? 'var(--brand, #8B4513)' : 'transparent';
        });
        // bible-renderer 的 .theme-swatch（如果存在）
        document.querySelectorAll('.theme-swatch').forEach(function(swatch) {
            swatch.classList.toggle('active', swatch.getAttribute('data-theme-value') === theme);
        });
    }

    // ── 字体大小 ──
    function applyFontSize(size) {
        document.documentElement.style.fontSize = size + 'px';
        try { localStorage.setItem('globalFontSize', size); } catch(e) {}
        // 字号变化会改变经文排版高度，必须重测滑动容器高度：
        // 缩小字号若不重测，容器 min-height 会停留在旧高度 → 下拉到底出现大片空白；
        // 放大字号若不重测，固定 height 场景会截断正文底部。
        var _remeasure = function() {
            try { if (window.CXBible && window.CXBible.remeasureSliderHeight) window.CXBible.remeasureSliderHeight(); } catch(e) {}
            try { if (window.CXReadingPlan && window.CXReadingPlan.remeasureHeight) window.CXReadingPlan.remeasureHeight(); } catch(e) {}
        };
        _remeasure();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_remeasure);
    }

    function updateFontSizeUI() {
        var size = fontSizes[currentSizeIndex];
        var display = document.getElementById('fontSizeDisplay');
        if (display) display.textContent = size + 'px';
        var slider = document.getElementById('fontSizeSlider');
        if (slider) slider.value = currentSizeIndex;
    }

    window.handleFontSliderChange = function(value) {
        var index = parseInt(value);
        if (index >= 0 && index < fontSizes.length) {
            currentSizeIndex = index;
            applyFontSize(fontSizes[currentSizeIndex]);
            updateFontSizeUI();
        }
    };

    window.decreaseFontSize = function() {
        if (currentSizeIndex > 0) {
            currentSizeIndex--;
            applyFontSize(fontSizes[currentSizeIndex]);
            updateFontSizeUI();
        }
    };

    window.increaseFontSize = function() {
        if (currentSizeIndex < fontSizes.length - 1) {
            currentSizeIndex++;
            applyFontSize(fontSizes[currentSizeIndex]);
            updateFontSizeUI();
        }
    };

    window.resetFontSize = function() {
        currentSizeIndex = defaultSizeIndex;
        applyFontSize(fontSizes[currentSizeIndex]);
        updateFontSizeUI();
    };

    // ── 开关状态同步 ──
    function syncToggleUI() {
        _toggleKeys.forEach(function(key) {
            var input = document.querySelector('[data-toggle="' + key + '"]');
            if (input) input.checked = _toggleDefaults[key];
        });
    }

    // ── 导出字体控制 ──
    window.CXFontControl = {
        decrease: decreaseFontSize,
        increase: increaseFontSize,
        reset: resetFontSize,
        apply: function() {
            try {
                var saved = localStorage.getItem('globalFontSize');
                if (saved) applyFontSize(saved);
            } catch(e) {}
        }
    };

    // ══════════════════════════════════════════
    //  window.CX 公开 API（供 bible-renderer.js 调用）
    // ══════════════════════════════════════════
    window.CX = window.CX || {};

    /** 切换主题 */
    window.CX.setTheme = function(themeName) {
        window.setTheme(themeName);
    };

    /** 设置字号（0-7 级） */
    window.CX.setFontSize = function(level) {
        var idx = Math.max(0, Math.min(fontSizes.length - 1, parseInt(level) || 0));
        currentSizeIndex = idx;
        applyFontSize(fontSizes[idx]);
        updateFontSizeUI();
    };

    /** 获取开关状态 */
    window.CX.getToggleState = function(key) {
        return key in _toggleDefaults ? _toggleDefaults[key] : true;
    };

    /** 设置开关状态 */
    window.CX.setToggleState = function(key, value) {
        if (key in _toggleDefaults) {
            _toggleDefaults[key] = !!value;
            saveToggleStates();
            // 同步 bible-renderer 的内部状态
            if (window.CXBible && window.CXBible.setToggle) {
                window.CXBible.setToggle(key, !!value);
            }
        }
    };

    /** 获取所有开关状态 */
    window.CX.getAllToggleStates = function() {
        var result = {};
        _toggleKeys.forEach(function(k) { result[k] = _toggleDefaults[k]; });
        return result;
    };

    /** 获取当前主题名 */
    window.CX.getCurrentTheme = function() {
        return document.documentElement.getAttribute('data-theme') || DEFAULT_THEME;
    };

    /** 获取可用主题列表 */
    window.CX.getAvailableThemes = function() {
        return VALID_THEMES.slice();
    };

    // DOM 加载完成后初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initThemeToggle);
    } else {
        initThemeToggle();
    }
})();
