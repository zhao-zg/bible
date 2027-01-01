const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = file => readFileSync(path.join(__dirname, '../src/static', file), 'utf8');
const html = source('index.html');
const controls = html.slice(html.indexOf('<div class="speech-dialog-mask"'), html.indexOf('</select>', html.indexOf('id="rateSelect"')) + 9);
const renderer = source('js/bible-renderer.js');
const initSpeech = renderer.match(/^  function _initBibleSpeech\(meta, chapter\) \{[\s\S]+?^  \}/m)[0];

// 用播放器替身验证适配层只发控制命令，不依赖 Web Speech、插件或计时器推进进度。
function page(t, chapter) {
  const dom = new JSDOM(`<div class="swipe-slider">
    <div class="swipe-page"><div class="bible-reading">${verse('en-kjv', 'Previous')}</div></div>
    <div class="swipe-page center-page"><div class="bible-reading">${chapter}</div></div>
    <div class="swipe-page">${verse('zh-rcv', '下一章')}</div></div>${controls}</div></div>`,
  { url: 'https://example.org/', runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  const stack = [], calls = [];
  const by = id => w.document.getElementById(id);
  const emit = (id, event) => by(id).dispatchEvent(new w.Event(event, { bubbles: true }));
  w.CX = { backStack: { push: cb => stack.push(cb), remove: cb => {
    const i = stack.indexOf(cb);
    assert.notEqual(i, -1);
    stack.splice(i, 1);
  } } };
  w.CXI18n = { getLang: () => 'fr-FR' };
  let callbacks, state, options;
  function change(next, reason) { state = next; callbacks.onState(state, reason); }
  w.SharedTTS = {
    getDiagnostics: async () => ({ runtime: {} }),
    whenReady: cb => { cb({ supported: true }); return () => {}; },
    getNative: () => null,
    buildDocument(segments, lang) {
      let text = '';
      for (const s of segments) {
        text += s.separator || '';
        s.start = text.length;
        text += s.text;
        s.end = text.length;
      }
      return { text, segments, lang };
    },
    estimateSeconds: () => 100,
    formatTime: seconds => String(seconds),
    create(events) {
      callbacks = events;
      state = 'idle';
      return {
        getState: () => state,
        getProgress: () => null,
        play(data) { options = data; calls.push('play'); change('playing'); },
        pause() { calls.push('pause'); change('paused'); },
        resume() { calls.push('resume'); change('playing'); },
        stop() { calls.push('stop'); change('idle', 'stopped'); },
        seek: pct => calls.push(`seek:${pct}`),
        setRate: rate => calls.push(`rate:${rate}`),
        setLoop: loop => calls.push(`loop:${loop}`),
        destroy() { calls.push('destroy'); state = 'idle'; }
      };
    }
  };
  w.eval(source('js/speech.js'));
  const init = () => w.eval(`(${initSpeech})({name: '约翰福音'}, 1)`);
  init();
  return { w, by, emit, stack, calls, init, change, api: w.CXSpeech,
    play: () => by('playPauseBtn').click(), options: () => options, events: () => callbacks };
}

function verse(version, text) {
  return `<div class="bible-verse"><span class="verse-num">99下</span>
    <div class="bible-verse-lang primary" data-lang="${version}">${text}<sup class="fn-ref">注</sup><sup class="xref-ref">串</sup><sup class="sn-ref">G42</sup><sup class="morph-ref">H01</sup></div>
    <div class="bible-verse-lang secondary">副译本</div></div>`;
}

for (const [version, lang, text] of [
  ['zh-rcv', 'zh-CN', '起初，神创造诸天与地。'], ['zh-hant-cuv', 'zh-TW', '起初，神創造天地。'],
  ['en-kjv', 'en-US', "In the beginning, God's Word."], ['en-darby', 'en-US', 'Light!'],
  ['ko-rcv', 'ko-KR', '태초에 하나님께서 하늘들과 땅을 창조하셨다.'],
  ['he-orig', 'he-IL', 'בְּרֵאשִׁית'], ['he-el', 'el-GR', 'Ἐν ἀρχῇ']
]) {
  test(`primary ${version} overrides UI and side pages; retains punctuation and script`, t => {
    const p = page(t, `<div class="bible-title">第一章</div>${verse(version, text)}
      <div class="bible-verse"><span class="verse-num">3</span><div class="bible-verse-lang secondary">副译本下半节</div></div>`);
    p.play();
    const doc = p.options().document;
    assert.equal(doc.lang, lang);
    assert.equal(doc.text, '第一章。' + text);
    assert.deepEqual(Array.from(doc.segments, s => s.lang), ['zh-CN', lang]);
    assert.ok(doc.segments[1].anchor.matches('.center-page .bible-verse'));
  });
}

test('mixed metadata, references, outline and verse share anchors without changing DOM', t => {
  const p = page(t, `<div class="bible-title">约翰 John 1</div>
    <div class="bible-metadata-item">著者<span>요한</span>（旁注）</div>
    <div class="bible-theme-text">参<span class="scripture-ref" data-refs="约1:1,约1:2">约一</span></div>
    <div class="bible-outline-item">生命<span class="scripture-ref" data-refs="约1:3">—约一3</span></div>
    ${verse('en-rcv', 'In the beginning (note) was the Word.')}`);
  const root = p.w.document.querySelector('.center-page');
  const before = root.innerHTML;
  p.play();
  const doc = p.options().document;
  assert.equal(doc.text, '约翰 John 1. 著者요한. 参约翰福音一章一节至二节。生命。In the beginning was the Word.');
  assert.deepEqual(Array.from(doc.segments, s => s.lang), ['zh-CN', 'en-US', 'zh-CN', 'ko-KR', 'zh-CN', 'zh-CN', 'en-US']);
  assert.equal(doc.segments[0].anchor, doc.segments[1].anchor);
  assert.equal(root.innerHTML, before);
});

test('disjoint references stay separate and Psalms 110–119 retain the tens digit', t => {
  const p = page(t, `<div class="bible-theme-text"><span class="scripture-ref" data-refs="诗119:1,诗119:4,诗119:5,诗119:110">诗一一九</span></div>`);
  p.play();
  assert.equal(p.options().document.text, '诗篇一百一十九篇一节，诗篇一百一十九篇四节至五节，诗篇一百一十九篇一百一十节');
});

test('back and close only dismiss; toolbar cancels; paused controls never replay', t => {
  const p = page(t, verse('ko-rcv', '태초에.') + verse('ko-rcv', '하나님.'));
  const { api, by, emit, stack, calls } = p;
  assert.equal(api.getDiagnostics, p.w.SharedTTS.getDiagnostics);
  api.toggle();
  assert.equal(stack.length, 1);
  assert.ok(by('speechDialogMask').classList.contains('show'));
  by('progressBar').value = '60';
  emit('progressBar', 'input'); emit('progressBar', 'change');
  assert.deepEqual(calls, []);
  p.play();
  assert.equal(p.options().percent, 60);
  stack.pop()();
  assert.ok(!by('speechDialog').classList.contains('show'));
  assert.ok(api.isSpeaking());
  api.toggle();
  by('speechDialogClose').click();
  assert.equal(stack.length, 0);
  api.toggle(); p.play();
  assert.ok(api.isSpeaking());
  assert.equal(by('playPauseBtn').getAttribute('aria-label'), '播放');
  by('progressBar').value = '75';
  emit('progressBar', 'input'); emit('progressBar', 'mouseup'); emit('progressBar', 'change');
  by('rateSelect').value = '1.5'; emit('rateSelect', 'change');
  by('loopBtn').click();
  assert.equal(p.w.localStorage.speechRate, '1.5');
  assert.equal(p.w.localStorage.speechLoop, '1');
  assert.deepEqual(calls, ['play', 'pause', 'seek:75', 'rate:1.5', 'loop:true']);
  p.play();
  const anchor = p.options().document.segments[1].anchor;
  p.events().onProgress({ segmentIndex: 1, percent: 80, posMs: 8000, totalMs: 10000 });
  assert.equal(by('speechTime').textContent, '8 / 10');
  assert.ok(anchor.classList.contains('cx-tts-active'));
  api.toggle();
  assert.deepEqual(calls.slice(-2), ['resume', 'stop']);
  assert.equal(stack.length, 0);
  assert.ok(!api.isSpeaking());
  assert.ok(!anchor.classList.contains('cx-tts-active'));
});

test('chapter replacement cancels readiness and removes stale controls; terminal events reset the dialog', t => {
  const p = page(t, verse('zh-cuv', '天地。'));
  let cancelled = false;
  const ready = p.w.SharedTTS.whenReady;
  p.w.SharedTTS.whenReady = () => () => { cancelled = true; };
  p.init();
  assert.ok(p.by('playPauseBtn').disabled);
  p.w.SharedTTS.whenReady = ready;
  p.init();
  assert.ok(cancelled);
  p.api.toggle(); p.play();
  p.change('idle', 'finished');
  assert.equal(p.stack.length, 0);
  p.play(); p.change('idle', 'error'); p.events().onError('缺少语音');
  assert.equal(p.by('speechTime').textContent, '缺少语音');
  assert.equal(p.stack.length, 1);
  p.play();
  p.w.dispatchEvent(new p.w.Event('hashchange'));
  p.play();
  assert.equal(p.stack.length, 0);
  assert.ok(!p.api.isSpeaking());
  assert.deepEqual(p.calls, ['destroy', 'destroy', 'play', 'play', 'play', 'destroy']);
});

test('navigateReplace leaves no player or active readiness listener when switching to a reading plan', t => {
  const p = page(t, verse('en-kjv', 'In the beginning.'));
  const w = p.w;
  w.scrollTo = () => {};
  w.fetch = () => new Promise(() => {});
  w.BK = { shouldAllowNetworkRequest: () => false };
  w.eval(renderer);
  w.eval(source('js/router.js'));
  let rendered = false;
  w.CXReadingPlan = { render() { rendered = true; assert.equal(p.api.isSpeaking(), false); } };
  let ready;
  w.SharedTTS.whenReady = fn => { ready = fn; fn({ supported: true }); return () => {}; };
  p.init(); p.api.toggle(); p.play(); p.play();
  w.CXRouter.navigateReplace('reading-plan');
  ready({ supported: true });
  p.play();
  assert.ok(rendered);
  assert.equal(p.stack.length, 0);
  assert.ok(p.by('playPauseBtn').disabled);
  assert.deepEqual(p.calls, ['destroy', 'play', 'pause', 'destroy']);
});
