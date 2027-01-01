/* Bible Reader：章节文稿、按节高亮及弹窗。播放会话由 SharedTTS 管理。 */
(function () {
  'use strict';

  var tts = window.SharedTTS;
  var current = null;
  var backHandler = null;
  var hideTimer = null;

  function byId(id) { return document.getElementById(id); }

  var books = {
    '创': '创世记', '出': '出埃及记', '利': '利未记', '民': '民数记',
    '申': '申命记', '书': '约书亚记', '士': '士师记', '得': '路得记',
    '撒上': '撒母耳记上', '撒下': '撒母耳记下',
    '王上': '列王纪上', '王下': '列王纪下',
    '代上': '历代志上', '代下': '历代志下',
    '拉': '以斯拉记', '尼': '尼希米记', '斯': '以斯帖记',
    '伯': '约伯记', '诗': '诗篇', '箴': '箴言', '传': '传道书',
    '歌': '雅歌', '赛': '以赛亚书', '耶': '耶利米书',
    '哀': '耶利米哀歌', '结': '以西结书', '但': '但以理书',
    '何': '何西阿书', '珥': '约珥书', '摩': '阿摩司书',
    '俄': '俄巴底亚书', '拿': '约拿书', '弥': '弥迦书',
    '鸿': '那鸿书', '哈': '哈巴谷书', '番': '西番雅书',
    '该': '哈该书', '亚': '撒迦利亚书', '玛': '玛拉基书',
    '太': '马太福音', '可': '马可福音', '路': '路加福音',
    '约': '约翰福音', '徒': '使徒行传', '罗': '罗马书',
    '林前': '哥林多前书', '林后': '哥林多后书',
    '加': '加拉太书', '弗': '以弗所书', '腓': '腓立比书',
    '西': '歌罗西书',
    '帖前': '帖撒罗尼迦前书', '帖后': '帖撒罗尼迦后书',
    '提前': '提摩太前书', '提后': '提摩太后书',
    '门': '腓利门书', '来': '希伯来书', '雅': '雅各书',
    '彼前': '彼得前书', '彼后': '彼得后书',
    '约壹': '约翰壹书', '约贰': '约翰贰书', '约叁': '约翰叁书',
    '犹': '犹大书', '启': '启示录', '多': '提多书'
  };

  function numberCN(n) {
    var d = '零一二三四五六七八九';
    if (n < 10) return d[n];
    if (n < 100) return (n < 20 ? '' : d[Math.floor(n / 10)]) + '十' + (n % 10 ? d[n % 10] : '');
    var r = n % 100;
    return d[Math.floor(n / 100)] + '百' + (r ? (r < 10 ? '零' : r < 20 ? '一' : '') + numberCN(r) : '');
  }

  function expandDataRefs(refs) {
    var items = refs.split(',').map(function (item) { return item.trim(); }).filter(Boolean);
    var result = [];
    var pattern = /^([^\d:]{1,3})(\d+):(\d+)([上下]?)$/;
    for (var i = 0; i < items.length; i++) {
      var ref = pattern.exec(items[i]);
      if (!ref) { result.push(items[i]); continue; }
      var text = (books[ref[1]] || ref[1]) + numberCN(+ref[2]) + (ref[1] === '诗' ? '篇' : '章');
      if (+ref[3]) {
        text += numberCN(+ref[3]) + '节' + ref[4];
        // 只有连续经节才构成范围；不能把「一节、四节」读成「一节至四节」。
        var last = ref;
        while (i + 1 < items.length) {
          var next = pattern.exec(items[i + 1]);
          if (!next || next[1] !== ref[1] || next[2] !== ref[2] || +next[3] !== +last[3] + 1) break;
          last = next;
          i++;
        }
        if (last !== ref) text += '至' + numberCN(+last[3]) + '节' + last[4];
      }
      result.push(text);
    }
    return result.join('，');
  }

  function extract(el) {
    // 只在副本中展开引用，避免改写正文、搜索标记或注解的事件绑定。
    var clone = el.cloneNode(true);
    clone.querySelectorAll('button, .scripture-content, .verse-line, .bible-fav-btn, .bible-verse-lang.secondary, .verse-num, .bible-outline-inline, .bible-outline-inline-group, .fn-ref, .xref-ref, .sn-ref, .morph-ref').forEach(function (node) { node.remove(); });
    var outline = el.closest('.outline-section, .outline-item, .bible-outline-item');
    clone.querySelectorAll('.scripture-ref').forEach(function (ref) {
      var label = ref.textContent.trim();
      var refs = ref.getAttribute('data-refs');
      if (!refs || /^[（(]/.test(label) || (outline && /^[—─-]/.test(label))) ref.remove();
      else ref.textContent = expandDataRefs(refs);
    });
    if (clone.matches('.scripture-block-static')) {
      clone.querySelectorAll('sup').forEach(function (node) { node.remove(); });
      var refs = clone.getAttribute('data-refs');
      if (refs) clone.textContent = expandDataRefs(refs) + ' ' + clone.textContent.replace(/^[^\t]*\t/, '');
    }
    return clone.textContent.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  }

  function versionLanguage(version, text, fallback) {
    if (!version) return fallback;
    if (/^zh-(hant|tw)/i.test(version)) return 'zh-TW';
    var code = version.split('-')[0].toLowerCase();
    if (code === 'he') return /[\u0370-\u03ff\u1f00-\u1fff]/.test(text) ? 'el-GR' : 'he-IL';
    return ({ zh: 'zh-CN', en: 'en-US', ko: 'ko-KR' })[code] || code;
  }

  // 书介、主题和标题可能混排；数字与标点随相邻文字，分段不增删字符。
  function metadataRuns(text, chinese) {
    var runs = [];
    var pattern = /[\u3400-\u9fff]|[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]|[a-zA-Z]/g;
    var match, lang, start = 0;
    while ((match = pattern.exec(text))) {
      var code = match[0].charCodeAt(0);
      var next = code < 128 ? 'en-US' : (code >= 0x3400 && code <= 0x9fff ? chinese : 'ko-KR');
      if (lang && lang !== next) {
        runs.push({ text: text.slice(start, match.index), lang: lang });
        start = match.index;
      }
      lang = next;
    }
    runs.push({ text: text.slice(start), lang: lang || chinese });
    return runs;
  }

  function buildChapter(options) {
    var fallback = options.lang || 'zh-CN';
    var parts = [], primaryLang;
    options.getElements().forEach(function (entry) {
      var el = entry.el;
      var primary = el.querySelector('.bible-verse-lang.primary');
      if (!primary && el.querySelector('.bible-verse-lang.secondary')) return; // 缺主译本的半节
      var text = extract(primary || el);
      if (!text) return;
      var runs;
      if (primary || el.matches('.bible-verse, .bible-verse-lang')) {
        var lang = versionLanguage((primary || el).getAttribute('data-lang'), text, entry.lang || primaryLang || fallback);
        if (!primaryLang) primaryLang = lang;
        runs = [{ text: text, lang: lang }];
      } else if (el.matches('.bible-title, .bible-metadata-item, .bible-theme-text, .bible-outline-item')) {
        runs = metadataRuns(text, fallback === 'zh-TW' ? fallback : 'zh-CN');
      } else {
        runs = [{ text: text, lang: entry.lang || fallback }];
      }
      runs.forEach(function (run, i) {
        var previous = parts[parts.length - 1];
        var separator = '';
        if (!i && previous) {
          if (/[。！？；.!?;][”’"']?$/.test(previous.text)) separator = /^zh/.test(previous.lang) ? '' : ' ';
          else separator = /^zh/.test(previous.lang) ? '。' : '. ';
        }
        parts.push({ text: run.text, lang: run.lang, anchor: el, separator: separator });
      });
    });
    return tts.buildDocument(parts, primaryLang || fallback);
  }

  function removeBack(handler) {
    var stack = window.CX && window.CX.backStack;
    if (handler && stack) {
      if (stack.remove) stack.remove(handler);
      else stack.pop();
    }
  }

  function hideDialog() {
    clearTimeout(hideTimer);
    ['speechDialog', 'speechDialogMask'].forEach(function (id) {
      if (byId(id)) byId(id).classList.remove('show');
    });
    removeBack(backHandler);
    backHandler = null;
  }

  function showDialog() {
    if (!byId('speechDialog')) return;
    byId('speechDialog').classList.add('show');
    if (byId('speechDialogMask')) byId('speechDialogMask').classList.add('show');
    if (!backHandler && window.CX && window.CX.backStack) {
      backHandler = function () { backHandler = null; hideDialog(); };
      window.CX.backStack.push(backHandler);
    }
  }

  function resetAutoHide() {
    clearTimeout(hideTimer);
    if (byId('speechDialog').classList.contains('show')) hideTimer = setTimeout(hideDialog, 5000);
  }

  function batteryDialog(plugin) {
    if (!window.CX || !window.CX.openDialog) return;
    var dialog = window.CX.openDialog({ id: 'cxSpeechBattery',
      html: '<div class="cx-dialog"><div class="cx-dialog-title">允许后台朗读</div>' +
      '<div class="cx-dialog-desc">息屏或切换 App 时，电池优化可能中断朗读。<br>点击“立即开启”后，请在系统弹框中选择“允许”。' +
      '<br><small>若未出现弹框，可在 App 详情页的电池选项中手动设置。</small></div>' +
      '<div class="cx-dialog-actions"><button class="cx-dialog-cancel">稍后再说</button>' +
      '<button class="cx-dialog-confirm">立即开启</button></div></div>' });
    if (!dialog) return;
    dialog.mask.querySelector('.cx-dialog-cancel').onclick = dialog.close;
    dialog.mask.querySelector('.cx-dialog-confirm').onclick = function () {
      dialog.close();
      plugin.requestIgnoreBatteryOptimization().catch(function () {});
    };
    return dialog.close;
  }

  function init(options) {
    if (!options || typeof options.getElements !== 'function') return;
    if (current) current.dispose();
    var dialog = byId('speechDialog'), play = byId('playPauseBtn'), loop = byId('loopBtn');
    var rate = byId('rateSelect'), time = byId('speechTime'), bar = byId('progressBar');
    if (!dialog || !play || !rate || !time || !bar) return;
    var controller = new AbortController();
    var listener = { signal: controller.signal };
    var doc, highlighted, closeBattery, seeking = false;
    var countedNative = false;
    var looping = localStorage.getItem('speechLoop') === '1';
    rate.value = localStorage.getItem('speechRate') || '1';
    var player = tts.create({
      onState: renderState,
      onProgress: function (progress) {
        reportUsage(player.getState() === 'playing' && progress.engine === 'native');
        if (!doc || seeking) return;
        bar.value = String(progress.percent);
        renderTime(progress.posMs / 1000, progress.totalMs / 1000);
        var segment = doc.segments[progress.segmentIndex];
        highlight(segment && segment.anchor);
      },
      onError: function (message) {
        clearTimeout(hideTimer);
        time.textContent = message;
        showDialog();
      },
      onNotice: function (message) {
        if (window.CXBible && window.CXBible.showToast) window.CXBible.showToast(message);
      }
    });

    function highlight(el) {
      if (highlighted === el) return;
      if (highlighted) highlighted.classList.remove('cx-tts-active');
      highlighted = el;
      if (el) {
        el.classList.add('cx-tts-active');
        if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

    function renderTime(position, duration) {
      time.textContent = tts.formatTime(position) + ' / ' + tts.formatTime(duration);
    }

    function reset() {
      if (closeBattery) closeBattery();
      closeBattery = doc = null;
      seeking = false;
      highlight(null);
      bar.value = '0';
      renderTime(0, 0);
      hideDialog();
    }

    function reportUsage(active) {
      if (countedNative === active) return;
      countedNative = active;
      if (window.CXUsage && window.CXUsage.setSpeechPlaying) window.CXUsage.setSpeechPlaying(active);
    }

    function renderState(state, reason) {
      var playing = state === 'playing';
      var playIcon = play.querySelector('.play-icon'), pauseIcon = play.querySelector('.pause-icon');
      if (playIcon) playIcon.style.display = playing ? 'none' : 'inline';
      if (pauseIcon) pauseIcon.style.display = playing ? 'inline' : 'none';
      play.setAttribute('aria-label', playing ? '暂停' : '播放');
      dialog.classList.toggle('cxs-playing', playing);
      // 首次 play 的状态先于首个进度事件；resume 则可能没有新进度。
      var progress = playing && player.getProgress();
      if (!playing || progress) reportUsage(playing && progress.engine === 'native');
      if (state === 'idle' && reason) reset();
    }

    function renderLoop() {
      if (!loop) return;
      loop.classList.toggle('active', looping);
      loop.textContent = looping ? '🔂' : '①';
      loop.title = looping ? '循环播放当前页面（已开启）' : '只播放当前页面';
      loop.setAttribute('aria-label', loop.title);
    }

    function preview() {
      if (!doc) doc = buildChapter(options);
      var total = tts.estimateSeconds(doc.text, Number(rate.value) || 1);
      renderTime(total * Number(bar.value) / 100, total);
    }

    function commitSeek() {
      if (!seeking) return; // 一次拖动可能同时触发 change 和 touchend / mouseup
      seeking = false;
      if (player.getState() === 'idle') preview();
      else player.seek(Number(bar.value));
    }

    function checkBattery(chapter) {
      var plugin = tts.getNative();
      if (!plugin || !plugin.isBatteryOptimizationIgnored || !plugin.requestIgnoreBatteryOptimization) return;
      plugin.isBatteryOptimizationIgnored().then(function (result) {
        if (doc === chapter && !result.ignored) closeBattery = batteryDialog(plugin);
      }).catch(function () {});
    }

    play.addEventListener('click', function () {
      if (player.getState() === 'paused') return player.resume();
      if (player.getState() === 'playing') return player.pause();
      if (!doc) doc = buildChapter(options);
      if (!doc.text) { doc = null; time.textContent = '暂无可朗读内容'; return; }
      checkBattery(doc);
      player.play({ document: doc, rate: Number(rate.value) || 1, loop: looping,
        percent: Number(bar.value), title: options.title || document.title || '朗读', artist: options.artist || '' });
    }, listener);
    rate.addEventListener('change', function () {
      localStorage.setItem('speechRate', rate.value);
      if (player.getState() !== 'idle') player.setRate(Number(rate.value));
      else if (doc) preview();
    }, listener);
    if (loop) loop.addEventListener('click', function () {
      looping = !looping;
      localStorage.setItem('speechLoop', looping ? '1' : '0');
      renderLoop();
      if (player.getState() !== 'idle') player.setLoop(looping);
    }, listener);
    bar.addEventListener('input', function () { seeking = true; preview(); resetAutoHide(); }, listener);
    bar.addEventListener('change', commitSeek, listener);
    bar.addEventListener('mouseup', commitSeek, listener);
    bar.addEventListener('touchend', commitSeek, listener);
    bar.addEventListener('touchcancel', function () { seeking = false; }, listener);
    dialog.addEventListener('click', resetAutoHide, listener);
    dialog.addEventListener('touchstart', resetAutoHide, { passive: true, signal: controller.signal });
    ['speechDialogClose', 'speechDialogMask'].forEach(function (id) {
      if (byId(id)) byId(id).addEventListener('click', hideDialog, listener);
    });
    window.addEventListener('hashchange', dispose, listener);
    window.addEventListener('beforeunload', dispose, listener);

    function dispose() {
      if (!current || current.dispose !== dispose) return;
      controller.abort();
      cancelReady();
      player.destroy();
      play.disabled = true;
      renderState('idle', 'stopped');
      current = null;
    }

    current = { player: player, dispose: dispose, reset: reset };
    renderLoop();
    renderState('idle');
    bar.value = '0';
    renderTime(0, 0);
    play.disabled = true;
    var cancelReady = tts.whenReady(function (engine) {
      if (!current || current.dispose !== dispose) return;
      play.disabled = !engine.supported;
      if (!engine.supported) time.textContent = engine.isNative ? '朗读插件未就绪' : '朗读暂不可用';
    });
  }

  function isSpeaking() { return !!current && current.player.getState() !== 'idle'; }
  function cancel() {
    if (isSpeaking()) current.player.stop();
    else if (current) current.reset();
    else hideDialog();
  }

  window.CXSpeech = {
    init: init,
    destroy: function () { if (current) current.dispose(); },
    cancel: cancel,
    isSpeaking: isSpeaking,
    toggle: function () {
      var dialog = byId('speechDialog');
      if (!dialog || !dialog.classList.contains('show')) showDialog();
      else if (isSpeaking()) cancel();
      else hideDialog();
    },
    getDiagnostics: tts.getDiagnostics
  };
})();
