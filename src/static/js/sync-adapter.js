// 只同步用户阅读数据。缓存、设备设置、旧备份及同步凭据不在白名单内。
(function (win) {
    'use strict';

    var HISTORY = 'bible_history';
    var FAVORITES = 'bible_favorites';
    var PLANS = 'cx_reading_plans';
    var ACTIVE = 'cx_reading_plan_active';
    var HISTORY_LIMIT = 50;
    var planDays = { one: 364, two: 728, four: 121, six: 182 };
    var chapters = [50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150, 31, 12, 8,
        66, 52, 5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4, 28, 16, 24, 21, 28, 16, 16, 13, 6, 6, 4,
        4, 5, 3, 6, 4, 3, 1, 13, 5, 5, 3, 5, 1, 1, 1, 22];
    var notes;

    function noteStore() {
        if (!notes) {
            var lf = win.localforage;
            if (!lf) throw new Error('划线笔记存储组件未加载');
            notes = lf.createInstance({ name: 'cx', storeName: 'highlights', driver: [lf.INDEXEDDB, lf.LOCALSTORAGE] });
        }
        return notes;
    }

    function object(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }
    function fields(value, allowed) {
        return object(value) && Object.keys(value).every(function (k) { return allowed.includes(k); });
    }
    function integer(value, min, max) {
        return Number.isSafeInteger(value) && value >= min && value <= max;
    }
    function text(value, max) { return typeof value === 'string' && value.length <= max; }
    function id(value) {
        return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)
            && value !== 'constructor' && value !== 'prototype';
    }
    function chapter(book, num) {
        return integer(book, 1, chapters.length) && integer(num, 1, chapters[book - 1]);
    }
    function date(value) {
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
            && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    }
    function iso(value) {
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
            && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === (value.length === 20 ? value.slice(0, -1) + '.000Z' : value);
    }
    function pageKey(page) {
        // 与 CXHighlight.getPageKey 一致，不能把任意远端路径当作 IndexedDB 键。
        var verse = /^\/bible\/([1-9]\d?)_([1-9]\d{0,2})\.htm$/.exec(page);
        if (verse) return chapter(+verse[1], +verse[2]);
        var plan = /^\/reading-plan\/([\w-]+)_([1-9]\d{0,2})\.htm$/.exec(page);
        return !!plan && id(plan[1]) && +plan[2] <= 728;
    }
    function historyKey(v) { return 'history:' + v.bookIndex + ':' + v.chapter; }
    function favoriteKey(v) {
        return 'favorite:' + v.bookIndex + ':' + v.chapter + ':' + (v.section || 0) + ':' + (v.sectionFlag || 0);
    }

    function valid(key, v) {
        if (typeof key !== 'string' || key.length > 200) return false;
        if (key === 'activePlan') return id(v);
        var parts = key.split(':');
        switch (parts[0]) {
        case 'history':
            return fields(v, ['bookIndex', 'chapter', 'time']) && chapter(v.bookIndex, v.chapter)
                && integer(v.time, 1, 8640000000000000) && key === historyKey(v);
        case 'favorite':
            return fields(v, ['bookIndex', 'chapter', 'time', 'bookName', 'section', 'sectionFlag', 'verseText'])
                && chapter(v.bookIndex, v.chapter) && integer(v.time, 1, 8640000000000000)
                && (v.bookName === undefined || text(v.bookName, 256))
                && (v.verseText === undefined || text(v.verseText, 65536))
                && (v.section === undefined || integer(v.section, 0, 176))
                && (v.sectionFlag === undefined || integer(v.sectionFlag, 0, 2)) && key === favoriteKey(v);
        case 'highlight':
            return parts.length === 3 && pageKey(parts[1]) && fields(v, ['id', 'start', 'end', 'text', 'prefix',
                'suffix', 'color', 'underline', 'note', 'timestamp']) && id(v.id) && parts[2] === v.id
                && integer(v.start, 0, 10000000) && integer(v.end, v.start + 1, 10000000)
                && text(v.text, 262144) && v.text.length > 0 && integer(v.timestamp, 1, 8640000000000000)
                && [null, 'note', 'yellow', 'green', 'blue', 'pink'].includes(v.color)
                && (v.underline === undefined || typeof v.underline === 'boolean')
                && (v.note === undefined || text(v.note, 524288))
                && (v.prefix === undefined || text(v.prefix, 64)) && (v.suffix === undefined || text(v.suffix, 64));
        case 'plan':
            return fields(v, ['id', 'type', 'planIds', 'year', 'startDate', 'createdAt'])
                && id(v.id) && key === 'plan:' + v.id && Object.keys(planDays).includes(v.type)
                && Array.isArray(v.planIds) && v.planIds.length === 1 && v.planIds[0] === v.type
                && integer(v.year, 100, 9999) && (v.createdAt === undefined || iso(v.createdAt))
                && (v.startDate === undefined || (date(v.startDate) && +v.startDate.slice(0, 4) === v.year));
        case 'progress':
            return parts.length === 3 && id(parts[1]) && /^[1-9]\d{0,2}$/.test(parts[2]) && +parts[2] <= 728
                && fields(v, ['at']) && iso(v.at);
        default: return false;
        }
    }

    function timestamp(key, value) {
        if (key === 'activePlan') return 0;
        return value.time || value.timestamp || Date.parse(value.at || value.createdAt) || 0;
    }

    // 共享层在发布快照前把移除的记录转为删除标记，避免下一台设备又传回过期数据。
    function normalize(next) {
        var result = Object.assign(Object.create(null), next);
        var history = [];
        Object.keys(next).forEach(function (key) {
            if (key.startsWith('history:')) history.push(key);
            if (key.startsWith('progress:')) {
                var parts = key.split(':'), plan = next['plan:' + parts[1]];
                if (!plan) delete result[key];
                else if (+parts[2] > planDays[plan.type]) throw new Error('超出读经计划天数：' + key);
            }
        });
        history.sort(function (a, b) { return next[b].time - next[a].time || (a < b ? -1 : 1); });
        history.slice(HISTORY_LIMIT).forEach(function (key) { delete result[key]; });
        if (!next['plan:' + next.activePlan]) delete result.activePlan;
        return result;
    }

    function list(key) {
        var raw = win.localStorage.getItem(key);
        var items = raw === null ? [] : JSON.parse(raw);
        if (!Array.isArray(items)) throw new Error('本地阅读数据格式异常：' + key);
        return items;
    }

    function normalizePage(path) {
        return path.replace(/^\/(?:android_asset\/public|public)(?=\/)/, '').replace(/\.html$/, '.htm');
    }

    async function read() {
        var records = Object.create(null);
        function add(key, value) {
            if (!valid(key, value) || key in records) throw new Error('本地阅读记录无效或重复：' + key);
            records[key] = value;
        }
        list(HISTORY).forEach(function (item) { add(historyKey(item), item); });
        list(FAVORITES).forEach(function (item) { add(favoriteKey(item), item); });
        list(PLANS).forEach(function (plan) {
            var completed = plan.completed === undefined ? {} : plan.completed;
            if (!object(completed)) throw new Error('读经进度格式异常');
            delete plan.completed;
            add('plan:' + plan.id, plan);
            Object.keys(completed).forEach(function (day) { add('progress:' + plan.id + ':' + day, completed[day]); });
        });
        var active = win.localStorage.getItem(ACTIVE);
        if (active && records['plan:' + active]) add('activePlan', active);

        // 旧笔记由 highlight.js 迁移；迁移未成功时不能把空库误报为全删。
        if (win.localStorage.getItem('cx_hl_migrated') !== '2' &&
                (win.localStorage.getItem('cx_highlights') || win.localStorage.getItem('cx_highlights_bak'))) {
            throw new Error('划线笔记尚未迁移完成，请稍后再试');
        }
        var pages = new Map();
        await noteStore().iterate(function (items, path) {
            var page = normalizePage(path);
            if (!pageKey(page)) return;
            if (!Array.isArray(items)) throw new Error('划线笔记格式异常：' + page);
            // 与阅读器一致，非空的规范页优先于旧 APK 路径和 .html 副本。
            if (items.length && (path === page || !pages.has(page))) pages.set(page, items);
        });
        pages.forEach(function (items, page) {
            items.forEach(function (item) { add('highlight:' + page + ':' + item.id, item); });
        });
        return records;
    }

    function saveList(key, items) {
        if (items.length) win.localStorage.setItem(key, JSON.stringify(items));
        else win.localStorage.removeItem(key);
    }

    // 比较白名单内的扁平对象（仅 planIds 是数组），忽略 JSON 属性顺序。
    function same(a, b) {
        if (a === b) return true;
        if (!object(a) || !object(b)) return false;
        var keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every(function (k) {
            return k === 'planIds' ? a[k][0] === b[k][0] : a[k] === b[k];
        });
    }

    async function write(next, previous) {
        var changed = new Set(), pages = new Map();
        var keys = Object.keys(next);
        // 写入前校验完整快照；仅以白名单内的固定键和规范页定位物理存储。
        new Set(keys.concat(Object.keys(previous))).forEach(function (key) {
            if ((key in next && !valid(key, next[key])) || (key in previous && !valid(key, previous[key]))) {
                throw new Error('同步阅读记录无效：' + key);
            }
            if (same(next[key], previous[key])) return;
            var parts = key.split(':');
            if (parts[0] === 'highlight') pages.set(parts[1], []);
            else changed.add(parts[0]);
        });
        function entries(type) {
            return keys.filter(function (key) { return key.startsWith(type + ':'); })
                .map(function (key) { return next[key]; });
        }
        function newest(a, b) { return b.time - a.time; }
        if (changed.has('history')) saveList(HISTORY, entries('history').sort(newest).slice(0, HISTORY_LIMIT));
        if (changed.has('favorite')) saveList(FAVORITES, entries('favorite').sort(newest));
        if (changed.has('plan') || changed.has('progress')) {
            var plans = new Map();
            entries('plan').forEach(function (plan) {
                plans.set(plan.id, Object.assign({}, plan, { completed: {} }));
            });
            keys.forEach(function (key) {
                if (!key.startsWith('progress:')) return;
                var parts = key.split(':'), plan = plans.get(parts[1]);
                // 并发删除的计划不因另一设备上的新增进度而复活。
                if (plan) plan.completed[parts[2]] = next[key];
            });
            saveList(PLANS, Array.from(plans.values()).sort(function (a, b) {
                return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
            }));
        }
        var active = next.activePlan && next['plan:' + next.activePlan] ? next.activePlan : undefined;
        if (active !== previous.activePlan) {
            if (active) win.localStorage.setItem(ACTIVE, active);
            else win.localStorage.removeItem(ACTIVE);
        }
        if (!pages.size) return;
        keys.forEach(function (key) {
            if (!key.startsWith('highlight:')) return;
            var items = pages.get(key.split(':')[1]);
            if (items) items.push(next[key]);
        });
        var store = noteStore();
        // 串行等待，确保共享层回滚时没有尚未完成的写入。删空页时也清理会被自愈恢复的旧副本。
        for (var pair of pages) {
            var page = pair[0], marks = pair[1];
            if (marks.length) {
                await store.setItem(page, marks.sort(function (a, b) { return a.timestamp - b.timestamp; }));
                pages.delete(page);
            }
        }
        if (pages.size) {
            for (var path of await store.keys()) {
                if (pages.has(normalizePage(path))) await store.removeItem(path);
            }
        }
    }

    win.CX = win.CX || {};
    win.CX.syncConfig = {
        appId: 'bible', label: '圣经', description: '同步阅读历史、收藏、划线笔记、读经计划和每日进度。',
        read: read, valid: valid, normalize: normalize, write: write, timestamp: timestamp
    };
})(window);
