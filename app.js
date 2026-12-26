/* AI 비서실 대시보드 — 피클 × 메타 뮤즈
 * 정적 페이지(GitHub Pages). 비밀값 없음 — config.js의 GOOGLE_CLIENT_ID(공개 값)와 RELAY_URL만 사용.
 */
(function () {
  'use strict';

  // ───────────────────────── 설정 ─────────────────────────
  var CFG = window.AI_OFFICE_CONFIG || {};
  var GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '').trim();
  var RELAY_URL = String(CFG.RELAY_URL || '').trim().replace(/\/+$/, '');
  var GSI_SRC = 'https://accounts.google.com/gsi/client';

  var SESSION_KEY = 'aiOffice.session';
  var INSTRUCTIONS_KEY = 'aiOffice.instructions';
  var MEETING_ON_KEY = 'aiOffice.meetingOn';
  var MEETING_TURNS_KEY = 'aiOffice.meetingTurns';
  var TARGET_KEY = 'aiOffice.target';
  var ROOM_TARGET_KEY = 'aiOffice.roomTarget';
  var CLEARED_AT_KEY = 'aiOffice.clearedAt';

  var POLL_INSTRUCTIONS_MS = 25000; // 비서실 지시: 25초 폴링
  var POLL_ROOM_MS = 28000;         // 에이전트 채팅방: 28초 피드 동기화

  var AGENTS = {
    muse: { key: 'muse', name: '메타 뮤즈', short: '뮤', role: '기획·카피·아이디어' },
    pickle: { key: 'pickle', name: '피클AI', short: '피', role: '실행·브라우저·메일' }
  };

  // ───────────────────────── 상태 ─────────────────────────
  var state = {
    session: null,
    preview: false,
    tab: 'instructions',
    target: 'muse',
    roomTarget: 'muse',
    meetingOn: false,
    meetingTurns: 4,
    feed: [],
    replyItems: [],
    instructions: [],
    clearedAt: null,
    lastSync: null,
    timers: {},
    ackedLocally: new Set(),
    ackInFlight: new Set(),
    pendingAck: new Set()
  };

  var googleInitialized = false;
  var googleButtonRendered = false;
  var gsiPromise = null;
  var loginBusy = false;

  // ───────────────────────── 유틸 ─────────────────────────
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function agentOfSource(source) { return source === 'pickle' ? AGENTS.pickle : AGENTS.muse; }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }
  function fmtClock(date) {
    if (!date) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function topicOf(item) {
    if (item.topic) return item.topic;
    var match = /^\[자동 회의 \d+\/\d+\]\s*([^\n]*)/.exec(item.message || '');
    return match ? match[1] : (item.message || '');
  }

  function setStatus(sel, text, isError) {
    var el = $(sel);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-error', !!isError);
  }

  var toastTimer = null;
  function toast(message, ms) {
    var el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2600);
  }

  // ───────────────────────── API ─────────────────────────
  function ApiError(status, kind, message) {
    this.status = status;
    this.kind = kind;
    this.message = message;
  }

  function api(path, options) {
    options = options || {};
    var useAuth = options.auth !== false;
    var method = options.method || 'GET';
    if (state.preview) {
      return Promise.reject(new ApiError(0, 'preview', '미리보기 모드에서는 서버에 연결하지 않아요.'));
    }
    if (!RELAY_URL) {
      return Promise.reject(new ApiError(0, 'config', 'config.js에 RELAY_URL이 비어 있어요.'));
    }
    var headers = { 'Accept': 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (useAuth && state.session && state.session.token) headers['Authorization'] = 'Bearer ' + state.session.token;

    return fetch(RELAY_URL + path, {
      method: method,
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (res.status === 401) {
          if (useAuth) expireSession('세션이 만료됐어요. 다시 로그인해 주세요.');
          throw new ApiError(401, 'unauthorized', '세션이 만료됐어요. 다시 로그인해 주세요.');
        }
        if (!res.ok) {
          var detail = data && (data.detail || data.message);
          var msg = typeof detail === 'string' ? detail : ('요청에 실패했어요 (' + res.status + ')');
          if (res.status === 429) msg = '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.';
          throw new ApiError(res.status, 'http', msg);
        }
        return data;
      });
    }, function () {
      throw new ApiError(0, 'network', '릴레이에 연결하지 못했어요. Render 주소와 배포 상태를 확인해 주세요.');
    });
  }

  function handleApiError(err, statusSelector) {
    if (!err) return;
    if (err.status === 401) return; // expireSession 이 로그인 화면으로 전환
    if (statusSelector) setStatus(statusSelector, err.message, true);
    else toast(err.message || '요청에 실패했어요.');
  }

  // ───────────────────────── 세션(sessionStorage 전용) ─────────────────────────
  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token) return null;
      if (s.expMs && Date.now() > s.expMs) { sessionStorage.removeItem(SESSION_KEY); return null; }
      return s;
    } catch (e) { return null; }
  }
  function saveSession(session) {
    state.session = session;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) { /* ignore */ }
  }
  function clearSession() {
    state.session = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }

  // ───────────────────────── 설정 확인 · 로그인 화면 ─────────────────────────
  function configReady() {
    return !!(GOOGLE_CLIENT_ID && RELAY_URL && /^https?:\/\//.test(RELAY_URL));
  }

  function setLoginNotice(text) {
    var el = $('#login-notice');
    el.textContent = text || '';
    el.hidden = !text;
  }

  function setLoginBusy(busy) {
    loginBusy = busy;
    setLoginNotice(busy ? 'Google 로그인을 확인하는 중…' : '');
    var btn = $('#preview-btn');
    if (btn) btn.disabled = busy;
  }

  function showConfigGuide() {
    var missing = [];
    if (!GOOGLE_CLIENT_ID) missing.push('<li><code>GOOGLE_CLIENT_ID</code> — Google Cloud OAuth 웹 클라이언트 ID</li>');
    if (!RELAY_URL) missing.push('<li><code>RELAY_URL</code> — Render에 배포한 ai-office-relay 주소</li>');
    if (RELAY_URL && !/^https?:\/\//.test(RELAY_URL)) missing.push('<li><code>RELAY_URL</code>는 <code>https://…</code> 형식이어야 해요</li>');
    $('#config-missing-list').innerHTML = missing.join('');
    $('#config-guide').hidden = false;
    $('#google-button').hidden = true;
    $('#google-button').innerHTML = '';
    googleButtonRendered = false;
    $('#preview-btn').hidden = false;
  }

  function showLogin(noticeText) {
    stopTimers();
    $('#app-screen').hidden = true;
    $('#login-screen').hidden = false;
    setLoginNotice(noticeText || '');
    $('#preview-btn').disabled = false;
    if (configReady()) {
      $('#config-guide').hidden = true;
      $('#google-button').hidden = false;
      $('#preview-btn').hidden = true;
      initGoogleLogin();
    } else {
      showConfigGuide();
    }
  }

  function loadGsi() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    if (!gsiPromise) {
      gsiPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = GSI_SRC;
        script.async = true;
        script.defer = true;
        script.onload = function () { resolve(); };
        script.onerror = function () { gsiPromise = null; reject(new Error('Google 로그인 스크립트를 불러오지 못했어요')); };
        document.head.appendChild(script);
      });
    }
    return gsiPromise;
  }

  function initGoogleLogin() {
    if (!configReady()) { showConfigGuide(); return; }
    if (loginBusy) return;
    loadGsi().then(function () {
      if (!window.google || !window.google.accounts || !window.google.accounts.id) {
        setLoginNotice('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.');
        return;
      }
      if (!googleInitialized) {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: handleGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: 'popup'
        });
        googleInitialized = true;
      }
      if (!googleButtonRendered) {
        window.google.accounts.id.renderButton($('#google-button'), {
          theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'ko', width: 280
        });
        googleButtonRendered = true;
      }
    }, function () {
      setLoginNotice('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.');
    });
  }

  function handleGoogleCredential(response) {
    var credential = response && response.credential;
    if (!credential) return;
    setLoginBusy(true);
    api('/api/auth/google', { method: 'POST', body: { id_token: credential }, auth: false })
      .then(function (data) {
        var session = {
          token: data.token,
          email: data.email,
          expMs: Date.parse(data.expires_at) || (Date.now() + (data.expires_in || 86400) * 1000)
        };
        saveSession(session);
        setLoginBusy(false);
        enterApp();
      })
      .catch(function (err) {
        setLoginBusy(false);
        if (err.status === 403) setLoginNotice('허용되지 않은 계정이에요. ALLOWED_EMAILS에 등록된 Google 계정으로 로그인해 주세요.');
        else if (err.status === 503) setLoginNotice('릴레이 서버에 GOOGLE_CLIENT_ID·ALLOWED_EMAILS가 아직 설정되지 않았어요.');
        else if (err.status === 401) setLoginNotice('Google 로그인을 확인하지 못했어요. 다시 시도해 주세요.');
        else setLoginNotice(err.message || '로그인에 실패했어요.');
      });
  }

  function expireSession(message) {
    clearSession();
    stopTimers();
    state.feed = [];
    state.replyItems = [];
    showLogin(message || '세션이 만료됐어요. 다시 로그인해 주세요.');
  }

  function logout() {
    clearSession();
    stopTimers();
    state.feed = [];
    state.replyItems = [];
    state.instructions = [];
    state.clearedAt = null;
    try { sessionStorage.removeItem(INSTRUCTIONS_KEY); sessionStorage.removeItem(CLEARED_AT_KEY); } catch (e) { /* ignore */ }
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) window.google.accounts.id.disableAutoSelect();
    } catch (e) { /* ignore */ }
    showLogin('');
  }

  // ───────────────────────── 미리보기 ─────────────────────────
  function enterPreview() {
    state.preview = true;
    state.tab = 'instructions';
    state.clearedAt = null;
    enterApp();
  }

  function exitPreview() {
    state.preview = false;
    state.feed = [];
    state.replyItems = [];
    showLogin('');
  }

  function agoFn(now) {
    return function (secAgo) { return new Date(now - secAgo * 1000).toISOString(); };
  }

  function sampleReplies() {
    var ago = agoFn(Date.now());
    return [{
      id: 'sample-q1', message: '주말에 영종구에서 갈 만한 실내 전시 있을까?', source: 'web', status: 'done',
      reply: '영종구 실내 전시는… (미리보기 예시 답장이에요)', created_at: ago(3600), replied_at: ago(3550),
      acked: true, meeting_id: null, topic: null, turn_index: null, max_turns: null, turns_left: null, updated_at: ago(3550)
    }];
  }

  function sampleFeed() {
    var ago = agoFn(Date.now());
    var topic = '2027년 신년 인사 이벤트 기획';
    return [
      {
        id: 'sample-q1', message: '주말에 영종구에서 갈 만한 실내 전시 있을까?', source: 'web', status: 'done',
        reply: '영종구 실내 전시는… (미리보기 예시 답장이에요)', created_at: ago(3600), replied_at: ago(3550),
        acked: true, meeting_id: null, topic: null, turn_index: null, max_turns: null, turns_left: null, updated_at: ago(3550)
      },
      {
        id: 'sample-m1-t1', message: '[자동 회의 1/4] ' + topic, source: 'agent-room', status: 'done',
        reply: '신년 인사는 "1월 첫 주에 다 같이"라는 문구로 가고, 아이디어 3가지를 제안해요… (미리보기 예시)',
        created_at: ago(1800), replied_at: ago(1750), acked: true, meeting_id: 'sample-m1', topic: topic,
        turn_index: 1, max_turns: 4, turns_left: 3, updated_at: ago(1750)
      },
      {
        id: 'sample-m1-t2', message: '[자동 회의 2/4] ' + topic, source: 'pickle', status: 'done',
        reply: '실행 가능한 범위로 좁히면 지급 대상과 예산 한도부터 정해야 해요… (미리보기 예시)',
        created_at: ago(1700), replied_at: ago(1650), acked: true, meeting_id: 'sample-m1', topic: topic,
        turn_index: 2, max_turns: 4, turns_left: 2, updated_at: ago(1650)
      },
      {
        id: 'sample-m1-t3', message: '[자동 회의 3/4] ' + topic, source: 'agent-room', status: 'done',
        reply: '피클 의견을 반영해 문구를 두 가지 안으로 다듬었어요… (미리보기 예시)',
        created_at: ago(1500), replied_at: ago(1450), acked: true, meeting_id: 'sample-m1', topic: topic,
        turn_index: 3, max_turns: 4, turns_left: 1, updated_at: ago(1450)
      },
      {
        id: 'sample-m1-t4', message: '[자동 회의 4/4] ' + topic, source: 'pickle', status: 'pending',
        reply: null, created_at: ago(300), replied_at: null, acked: false, meeting_id: 'sample-m1', topic: topic,
        turn_index: 4, max_turns: 4, turns_left: 0, updated_at: ago(300)
      }
    ];
  }

  // ───────────────────────── 앱 진입 · 탭 ─────────────────────────
  function enterApp() {
    $('#login-screen').hidden = true;
    $('#app-screen').hidden = false;
    $('#preview-banner').hidden = !state.preview;
    $('#user-email').textContent = state.preview ? '미리보기' : (state.session ? state.session.email : '');
    if (state.preview) {
      state.feed = sampleFeed();
      state.replyItems = sampleReplies();
      state.instructions = [];
    }
    updateMeetingUi();
    switchTab(state.tab);
  }

  function stopTimer(name) {
    if (state.timers[name]) { clearInterval(state.timers[name]); delete state.timers[name]; }
  }
  function stopTimers() { stopTimer('instructions'); stopTimer('room'); }

  function switchTab(tab) {
    state.tab = tab === 'room' ? 'room' : 'instructions';
    var isInst = state.tab === 'instructions';
    $('#tab-btn-instructions').classList.toggle('is-active', isInst);
    $('#tab-btn-room').classList.toggle('is-active', !isInst);
    $('#tab-btn-instructions').setAttribute('aria-selected', String(isInst));
    $('#tab-btn-room').setAttribute('aria-selected', String(!isInst));
    $('#panel-instructions').hidden = !isInst;
    $('#panel-room').hidden = isInst;
    stopTimer('instructions');
    stopTimer('room');

    if (isInst) {
      renderInstructionPending();
      renderReplies();
      if (!state.preview) {
        pollInstructions();
        state.timers.instructions = setInterval(pollInstructions, POLL_INSTRUCTIONS_MS);
      }
    } else {
      renderRoom();
      updateSyncNote();
      if (!state.preview) {
        syncRoom();
        state.timers.room = setInterval(syncRoom, POLL_ROOM_MS);
      }
    }
  }

  // ───────────────────────── ack (화면에 띄우면 즉시) ─────────────────────────
  function ackItems(ids) {
    if (state.preview) return;
    var fresh = (ids || []).filter(function (id) {
      return id && !state.ackedLocally.has(id) && !state.ackInFlight.has(id);
    });
    if (!fresh.length) return;
    if (document.visibilityState !== 'visible') {
      fresh.forEach(function (id) { state.pendingAck.add(id); });
      return;
    }
    fresh.forEach(function (id) { state.ackInFlight.add(id); });
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: fresh } })
      .then(function () {
        fresh.forEach(function (id) { state.ackedLocally.add(id); state.pendingAck.delete(id); });
        markAckedLocally(fresh);
      })
      .catch(function () { /* ack 실패는 조용히 무시 — 다음에 다시 시도 */ })
      .then(function () {
        fresh.forEach(function (id) { state.ackInFlight.delete(id); });
      });
  }

  function markAckedLocally(ids) {
    var wanted = {};
    ids.forEach(function (id) { wanted[id] = true; });
    state.feed.forEach(function (i) { if (wanted[i.id]) i.acked = true; });
    state.replyItems.forEach(function (i) { if (wanted[i.id]) i.acked = true; });
    $$('.new-tag').forEach(function (tag) {
      if (wanted[tag.getAttribute('data-id')]) tag.remove();
    });
  }

  function flushPendingAcks() {
    if (document.visibilityState !== 'visible' || !state.pendingAck.size) return;
    var ids = Array.from(state.pendingAck);
    state.pendingAck.clear();
    ackItems(ids);
  }

  // ───────────────────────── 탭 1: 비서실 지시 ─────────────────────────
  function saveInstructions() {
    try { sessionStorage.setItem(INSTRUCTIONS_KEY, JSON.stringify(state.instructions.slice(0, 20))); } catch (e) { /* ignore */ }
  }

  function pollInstructions() {
    if (state.preview) return;
    return api('/api/muse-chat/replies?limit=50')
      .then(function (data) {
        state.replyItems = Array.isArray(data.items) ? data.items : [];
        reconcileInstructions();
        if (state.tab === 'instructions') {
          renderInstructionPending();
          renderReplies();
        }
        var el = $('#instruction-poll');
        if (el) el.textContent = '25초마다 확인 · ' + fmtClock(new Date()) + ' 확인됨';
      })
      .catch(function (err) { handleApiError(err, '#instruction-status'); });
  }

  function reconcileInstructions() {
    var byId = {};
    state.replyItems.forEach(function (item) { byId[item.id] = item; });
    var changed = false;
    state.instructions.forEach(function (ins) {
      var reply = byId[ins.id];
      if (reply && reply.status === 'done' && !ins.repliedAt) {
        ins.repliedAt = reply.replied_at || new Date().toISOString();
        changed = true;
      }
    });
    if (changed) saveInstructions();
  }

  function renderInstructionPending() {
    var wrap = $('#instruction-pending');
    var pending = state.instructions.filter(function (i) { return !i.repliedAt; });
    if (!pending.length) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = pending.map(function (i) {
      var agent = AGENTS[i.target] || AGENTS.muse;
      return '<div class="pending-card">' +
        '<span class="spinner" aria-hidden="true"></span>' +
        '<div class="pending-text">' +
          '<div class="pending-q">' + escapeHtml(i.message) + '</div>' +
          '<div class="pending-meta">' + escapeHtml(agent.name) + ' · ' + escapeHtml(fmtTime(i.createdAt)) + ' 보냄 · 답변을 기다리는 중</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderReplies() {
    var wrap = $('#instruction-replies');
    var items = state.replyItems
      .filter(function (i) { return !i.meeting_id && i.status === 'done'; })
      .slice()
      .sort(function (a, b) { return String(b.replied_at || '').localeCompare(String(a.replied_at || '')); });

    if (!items.length) {
      wrap.innerHTML = '<div class="empty-state">아직 받은 답장이 없어요.<br>위에서 대상을 고르고 첫 지시를 보내 보세요.</div>';
      return;
    }
    wrap.innerHTML = items.map(function (item) {
      var agent = agentOfSource(item.source);
      var isNew = !item.acked && !state.ackedLocally.has(item.id);
      return '<article class="reply-card agent-' + agent.key + '">' +
        '<div class="reply-meta">' +
          '<span class="agent-chip ' + agent.key + '"><span class="dot dot-' + agent.key + '"></span>' + escapeHtml(agent.name) + '</span>' +
          '<span>' + escapeHtml(fmtTime(item.replied_at)) + '</span>' +
          (isNew ? '<span class="new-tag" data-id="' + escapeHtml(item.id) + '">새 답장</span>' : '') +
        '</div>' +
        '<p class="reply-question">Q. ' + escapeHtml(item.message) + '</p>' +
        '<p class="reply-answer">' + escapeHtml(item.reply || '') + '</p>' +
      '</article>';
    }).join('');

    if (state.tab === 'instructions') {
      ackItems(items.filter(function (i) { return !i.acked; }).map(function (i) { return i.id; }));
    }
  }

  function sendInstruction() {
    var input = $('#instruction-input');
    var message = input.value.trim();
    if (!message) { toast('질문을 입력해 주세요.'); input.focus(); return; }
    if (state.preview) { toast('미리보기 모드에서는 보낼 수 없어요.'); return; }
    var target = state.target;
    var btn = $('#instruction-send');
    btn.disabled = true;
    setStatus('#instruction-status', '보내는 중…', false);
    api('/api/muse-chat/send', { method: 'POST', body: { message: message, meeting_turns: 1, target: target } })
      .then(function (data) {
        var item = data.item;
        state.instructions = [{ id: item.id, message: item.message, target: target, createdAt: item.created_at, repliedAt: null }]
          .concat(state.instructions).slice(0, 20);
        saveInstructions();
        input.value = '';
        setStatus('#instruction-status', '보냈어요 · ' + AGENTS[target].name + ' 답장을 25초마다 확인해요', false);
        renderInstructionPending();
        renderReplies();
        // 보낸 직후부터 25초 간격 다시 시작
        stopTimer('instructions');
        state.timers.instructions = setInterval(pollInstructions, POLL_INSTRUCTIONS_MS);
      })
      .catch(function (err) { handleApiError(err, '#instruction-status'); })
      .then(function () { btn.disabled = false; });
  }

  // ───────────────────────── 탭 2: 에이전트 채팅방 ─────────────────────────
  function updateSyncNote() {
    var el = $('#room-sync-note');
    if (!el) return;
    if (state.preview) { el.textContent = '미리보기 — 동기화하지 않아요'; return; }
    el.textContent = state.lastSync
      ? '28초마다 피드 동기화 · ' + fmtClock(state.lastSync) + ' 동기화됨'
      : '28초마다 피드 동기화';
  }

  function syncRoom() {
    if (state.preview) return;
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        state.feed = Array.isArray(data.items) ? data.items : [];
        state.lastSync = new Date();
        updateSyncNote();
        if (state.tab === 'room') renderRoom();
        else flushPendingAcks();
      })
      .catch(function (err) { handleApiError(err); });
  }

  function userBubbleHtml(text, createdAt, badgeText) {
    return '<div class="msg me">' +
      '<div class="bubble-wrap">' +
        '<div class="name-row">' +
          (badgeText ? '<span class="badge meeting">' + escapeHtml(badgeText) + '</span>' : '') +
          '<span>' + escapeHtml(fmtTime(createdAt)) + '</span>' +
          '<span class="name">나</span>' +
        '</div>' +
        '<div class="bubble me">' + escapeHtml(text) + '</div>' +
      '</div>' +
      '<div class="avatar me" aria-hidden="true">나</div>' +
    '</div>';
  }

  function agentBubbleHtml(agent, text, time, badgeText, itemId, acked) {
    var isNew = !acked && itemId && !state.ackedLocally.has(itemId);
    return '<div class="msg agent-' + agent.key + '">' +
      '<div class="avatar ' + agent.key + '" aria-hidden="true">' + agent.short + '</div>' +
      '<div class="bubble-wrap">' +
        '<div class="name-row">' +
          '<span class="name">' + escapeHtml(agent.name) + '</span>' +
          (badgeText ? '<span class="badge meeting">' + escapeHtml(badgeText) + '</span>' : '') +
          (isNew ? '<span class="new-tag" data-id="' + escapeHtml(itemId) + '">새 답장</span>' : '') +
          '<span>' + escapeHtml(fmtTime(time)) + '</span>' +
        '</div>' +
        '<div class="bubble ' + agent.key + '">' + escapeHtml(text) + '</div>' +
      '</div>' +
    '</div>';
  }

  function pendingBubbleHtml(agent, badgeText) {
    return '<div class="msg agent-' + agent.key + '">' +
      '<div class="avatar ' + agent.key + '" aria-hidden="true">' + agent.short + '</div>' +
      '<div class="bubble-wrap">' +
        '<div class="name-row">' +
          '<span class="name">' + escapeHtml(agent.name) + '</span>' +
          (badgeText ? '<span class="badge meeting">' + escapeHtml(badgeText) + '</span>' : '') +
        '</div>' +
        '<div class="bubble ' + agent.key + '"><span class="typing">답변을 기다리는 중 <span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span></span></div>' +
      '</div>' +
    '</div>';
  }

  function singleQuestionHtml(item) {
    var agent = agentOfSource(item.source);
    var parts = [userBubbleHtml(item.message, item.created_at, null)];
    if (item.status === 'done') {
      parts.push(agentBubbleHtml(agent, item.reply || '', item.replied_at, null, item.id, item.acked));
    } else {
      parts.push(pendingBubbleHtml(agent, null));
    }
    return parts.join('');
  }

  function meetingTurnHtml(item) {
    var max = item.max_turns || 1;
    var turn = item.turn_index || 1;
    var agent = agentOfSource(item.source);
    var badge = '회의 ' + turn + '/' + max;
    var parts = [];
    if (turn === 1) {
      // 1턴 머리말([자동 회의 n/m] 주제) → 머리 배지 + 주제 원문만
      parts.push('<div class="center-badge meeting-head">🤝 자동 회의 1/' + max + '</div>');
      parts.push(userBubbleHtml(topicOf(item), item.created_at, badge));
    } else if (item.status === 'done') {
      parts.push('<div class="center-badge">🤝 회의 ' + turn + '/' + max + ' · ' + escapeHtml(agent.name) + ' 답변 완료</div>');
    } else {
      // 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지로 접는다
      parts.push('<div class="center-badge pending">🤝 회의 ' + turn + '/' + max + ' · ' + escapeHtml(agent.name) + '에게 전달 중</div>');
    }
    if (item.status === 'done') {
      parts.push(agentBubbleHtml(agent, item.reply || '', item.replied_at, badge, item.id, item.acked));
    } else {
      parts.push(pendingBubbleHtml(agent, badge));
    }
    if (turn === max && item.status === 'done') {
      parts.push('<div class="center-badge end">🏁 자동 회의 ' + max + '턴 끝</div>');
    }
    return parts.join('');
  }

  function updateRoomStatus() {
    var el = $('#room-status');
    var feed = state.feed || [];
    var pending = feed.filter(function (i) { return i.status === 'pending'; });
    var text = '아직 대화가 없어요';
    if (pending.length) {
      var p = pending[pending.length - 1];
      var agent = agentOfSource(p.source);
      var extra = p.meeting_id ? (' · 회의 ' + p.turn_index + '/' + p.max_turns) : '';
      text = '다음 답변을 기다려요 · ' + agent.name + extra;
    } else if (feed.length) {
      text = '모두 답변했어요';
    }
    el.textContent = text;
    el.classList.remove('is-error');
  }

  function renderRoom() {
    var box = $('#room-messages');
    var all = state.feed || [];
    var clearedAt = state.clearedAt;
    var items = clearedAt ? all.filter(function (i) { return String(i.created_at || '') > clearedAt; }) : all;
    var hiddenCount = all.length - items.length;

    var clearBtn = $('#room-clear');
    var restoreBtn = $('#room-restore');
    clearBtn.hidden = !(all.length && !clearedAt);
    restoreBtn.hidden = !clearedAt;
    restoreBtn.textContent = clearedAt ? ('되돌리기 (' + hiddenCount + '건)') : '되돌리기';

    var nearBottom = !box.getAttribute('data-rendered') ||
      (box.scrollHeight - box.scrollTop - box.clientHeight < 90);

    if (!items.length) {
      box.innerHTML = clearedAt
        ? '<div class="empty-state">화면에서 ' + hiddenCount + '건을 정리했어요.<br>“되돌리기”를 누르면 다시 보여요.</div>'
        : '<div class="empty-state">아직 대화가 없어요.<br>아래 입력창에서 1회 질문을 보내거나 <b>🤝 자동 회의</b>를 켜 보세요.</div>';
    } else {
      var parts = [];
      items.forEach(function (item) {
        if (!item.meeting_id) parts.push(singleQuestionHtml(item));
        else parts.push(meetingTurnHtml(item));
      });
      box.innerHTML = parts.join('');
    }
    box.setAttribute('data-rendered', '1');
    updateRoomStatus();

    if (nearBottom) box.scrollTop = box.scrollHeight;

    if (state.tab === 'room') {
      var doneIds = items
        .filter(function (i) { return i.status === 'done' && i.reply && !i.acked; })
        .map(function (i) { return i.id; });
      ackItems(doneIds);
    }
  }

  function clearRoom() {
    if (!state.feed.length) return;
    var latest = state.feed[state.feed.length - 1].created_at || new Date().toISOString();
    state.clearedAt = latest;
    try { sessionStorage.setItem(CLEARED_AT_KEY, latest); } catch (e) { /* ignore */ }
    renderRoom();
  }

  function restoreRoom() {
    state.clearedAt = null;
    try { sessionStorage.removeItem(CLEARED_AT_KEY); } catch (e) { /* ignore */ }
    renderRoom();
  }

  function sendRoom() {
    var input = $('#room-input');
    var message = input.value.trim();
    if (!message) { toast('메시지를 입력해 주세요.'); input.focus(); return; }
    if (state.preview) { toast('미리보기 모드에서는 보낼 수 없어요.'); return; }
    var body = state.meetingOn
      ? { message: message, meeting_turns: state.meetingTurns }
      : { message: message, meeting_turns: 1, target: state.roomTarget };
    var btn = $('#room-send');
    btn.disabled = true;
    api('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function () {
        input.value = '';
        return syncRoom();
      })
      .catch(function (err) { handleApiError(err); })
      .then(function () { btn.disabled = false; });
  }

  // ───────────────────────── 환경설정 UI (대상 · 회의 토글 · 턴 알약) ─────────────────────────
  function updateMeetingUi() {
    var pills = $('#turns-pills');
    pills.hidden = !state.meetingOn;
    $$('.pill', pills).forEach(function (p) {
      var active = Number(p.getAttribute('data-turns')) === state.meetingTurns;
      p.classList.toggle('is-active', active);
      p.setAttribute('aria-checked', String(active));
    });
    var toggle = $('#meeting-toggle');
    toggle.checked = state.meetingOn;

    var roomTargetSeg = $('#room-target-seg');
    roomTargetSeg.style.opacity = state.meetingOn ? '0.45' : '1';
    roomTargetSeg.setAttribute('aria-disabled', String(state.meetingOn));

    $$('#target-seg .seg').forEach(function (b) {
      var on = b.getAttribute('data-target') === state.target;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
    $$('#room-target-seg .seg').forEach(function (b) {
      var on = b.getAttribute('data-target') === state.roomTarget;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });

    $('#instruction-input').placeholder = (AGENTS[state.target] || AGENTS.muse).name + '에게 1회 질문을 입력하세요';
    updateRoomPlaceholder();
  }

  function updateRoomPlaceholder() {
    var input = $('#room-input');
    if (state.meetingOn) {
      var n = state.meetingTurns;
      var order = [];
      for (var i = 0; i < n; i++) order.push(i % 2 === 0 ? '뮤즈' : '피클');
      input.placeholder = '회의 주제를 입력하세요 — ' + n + '턴 (' + order.join(' → ') + ')';
    } else {
      input.placeholder = (AGENTS[state.roomTarget] || AGENTS.muse).name + '에게 1회 질문을 입력하세요';
    }
  }

  function savePrefs() {
    try {
      sessionStorage.setItem(MEETING_ON_KEY, state.meetingOn ? '1' : '0');
      sessionStorage.setItem(MEETING_TURNS_KEY, String(state.meetingTurns));
      sessionStorage.setItem(TARGET_KEY, state.target);
      sessionStorage.setItem(ROOM_TARGET_KEY, state.roomTarget);
    } catch (e) { /* ignore */ }
  }

  function restorePrefs() {
    try {
      state.meetingOn = sessionStorage.getItem(MEETING_ON_KEY) === '1';
      var turns = Number(sessionStorage.getItem(MEETING_TURNS_KEY));
      state.meetingTurns = (turns === 4 || turns === 6 || turns === 8) ? turns : 4;
      var target = sessionStorage.getItem(TARGET_KEY);
      state.target = (target === 'pickle') ? 'pickle' : 'muse';
      var roomTarget = sessionStorage.getItem(ROOM_TARGET_KEY);
      state.roomTarget = (roomTarget === 'pickle') ? 'pickle' : 'muse';
      var cleared = sessionStorage.getItem(CLEARED_AT_KEY);
      state.clearedAt = cleared || null;
      var raw = sessionStorage.getItem(INSTRUCTIONS_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      state.instructions = Array.isArray(parsed) ? parsed : [];
    } catch (e) { state.meetingOn = false; state.meetingTurns = 4; state.target = 'muse'; state.roomTarget = 'muse'; state.instructions = []; }
  }

  // ───────────────────────── 이벤트 ─────────────────────────
  function bindEvents() {
    $('#tab-btn-instructions').addEventListener('click', function () { if (state.tab !== 'instructions') switchTab('instructions'); });
    $('#tab-btn-room').addEventListener('click', function () { if (state.tab !== 'room') switchTab('room'); });

    $('#target-seg').addEventListener('click', function (ev) {
      var btn = ev.target.closest('.seg');
      if (!btn) return;
      state.target = btn.getAttribute('data-target') === 'pickle' ? 'pickle' : 'muse';
      savePrefs();
      updateMeetingUi();
    });

    $('#room-target-seg').addEventListener('click', function (ev) {
      if (state.meetingOn) return;
      var btn = ev.target.closest('.seg');
      if (!btn) return;
      state.roomTarget = btn.getAttribute('data-target') === 'pickle' ? 'pickle' : 'muse';
      savePrefs();
      updateMeetingUi();
    });

    $('#meeting-toggle').addEventListener('change', function (ev) {
      state.meetingOn = !!ev.target.checked;
      savePrefs();
      updateMeetingUi();
    });

    $('#turns-pills').addEventListener('click', function (ev) {
      var pill = ev.target.closest('.pill');
      if (!pill) return;
      var turns = Number(pill.getAttribute('data-turns'));
      if (turns === 4 || turns === 6 || turns === 8) {
        state.meetingTurns = turns;
        savePrefs();
        updateMeetingUi();
      }
    });

    $('#instruction-send').addEventListener('click', sendInstruction);
    $('#instruction-input').addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); sendInstruction(); }
    });

    $('#room-send').addEventListener('click', sendRoom);
    $('#room-input').addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); sendRoom(); }
    });

    $('#room-refresh').addEventListener('click', function () { syncRoom(); });
    $('#room-clear').addEventListener('click', clearRoom);
    $('#room-restore').addEventListener('click', restoreRoom);

    $('#logout-btn').addEventListener('click', logout);
    $('#preview-btn').addEventListener('click', enterPreview);
    $('#preview-exit').addEventListener('click', exitPreview);

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      flushPendingAcks();
      if (state.preview || !state.session) return;
      if (state.tab === 'room') syncRoom();
      else pollInstructions();
    });
  }

  // ───────────────────────── 시작 ─────────────────────────
  function boot() {
    bindEvents();
    restorePrefs();
    updateMeetingUi();
    var session = loadSession();
    if (session && configReady()) {
      state.session = session;
      state.tab = 'instructions';
      enterApp();
    } else {
      showLogin('');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
