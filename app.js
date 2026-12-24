(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Nastavenia
  // ---------------------------------------------------------------------------
  var NAMES = ['Pisi', 'Pato', 'Damo', 'Patkopalsa', 'Kipi', 'Maxx', 'Eik', 'Matopago', 'Matoush', 'Sajmer'];
  var ADMINS = ['Damo', 'Matopago'];
  function isAdmin() { return ADMINS.indexOf(state.user) >= 0; }
  var COOLDOWN_MS = 24 * 60 * 60 * 1000;
  var COOLDOWN_MSG = 'Hlas môžeš zmeniť len raz za 24 hodín.';
  var LS_USER = 'dibacs-user';
  var CFG = window.APP_CONFIG || {};
  var MEDALS = ['#f5c542', '#c7ced8', '#cd7f32'];
  var TIERS = [
    { min: 9, label: '9–10', cls: 's5' },
    { min: 7, label: '7–8', cls: 's4' },
    { min: 5, label: '5–6', cls: 's3' },
    { min: 3, label: '3–4', cls: 's2' },
    { min: 1, label: '1–2', cls: 's1' }
  ];

  function UserError(msg) { this.message = msg; this.name = 'UserError'; }
  UserError.prototype = Object.create(Error.prototype);

  // ---------------------------------------------------------------------------
  // Stav
  // ---------------------------------------------------------------------------
  var state = {
    user: loadUser(),
    actions: [],
    votes: [],
    loading: true,
    error: null,
    tab: 'overview',
    sort: 'new',
    query: '',
    pending: null,      // { id, score } – čaká na potvrdenie hlasu
    busy: false,
    detailId: null,
    detailModal: null
  };
  var api = null;
  var stats = new Map();

  function loadUser() {
    try { var u = localStorage.getItem(LS_USER); return NAMES.indexOf(u) >= 0 ? u : null; } catch (e) { return null; }
  }
  function saveUser(u) {
    try { if (u) localStorage.setItem(LS_USER, u); else localStorage.removeItem(LS_USER); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Pomocné funkcie
  // ---------------------------------------------------------------------------
  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }
  function debounce(fn, ms) {
    var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); };
  }
  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function safeUrl(u) {
    if (typeof u !== 'string') return null;
    if (/^https:\/\//i.test(u)) return u;
    if (/^data:image\/(jpeg|png|webp|gif);base64,/i.test(u)) return u; // len demo režim
    return null;
  }
  function fmtAvg(avg) { return avg === null ? '–' : avg.toFixed(1).replace('.', ','); }
  function plVotes(n) { return n === 1 ? '1 hlas' : (n >= 2 && n <= 4 ? n + ' hlasy' : n + ' hlasov'); }
  function tierOf(avg) {
    var r = Math.round(avg);
    for (var i = 0; i < TIERS.length; i++) if (r >= TIERS[i].min) return TIERS[i];
    return TIERS[TIERS.length - 1];
  }
  function cooldownLeft(v) {
    if (!v || !v.updated_at) return 0;
    return Math.max(0, Date.parse(v.updated_at) + COOLDOWN_MS - Date.now());
  }
  function fmtLeft(ms) {
    var total = Math.ceil(ms / 60000), hh = Math.floor(total / 60), mm = total % 60;
    return hh > 0 ? hh + ' h ' + mm + ' min' : mm + ' min';
  }
  function errMsg(e) {
    if (e instanceof UserError) return e.message;
    console.error(e);
    return 'Niečo sa pokazilo. Skús to znova.';
  }
  function toast(msg, type) {
    var t = h('div', { class: 'toast' + (type === 'error' ? ' error' : '') }, msg);
    document.getElementById('toasts').append(t);
    setTimeout(function () { t.remove(); }, type === 'error' ? 4200 : 2400);
  }

  // ---------------------------------------------------------------------------
  // Zmenšenie fotky v prehliadači
  // ---------------------------------------------------------------------------
  function loadImg(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { res(img); setTimeout(function () { URL.revokeObjectURL(url); }, 1000); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('decode')); };
      img.src = url;
    });
  }
  function resizeImage(file, max, quality) {
    max = max || 900; quality = quality || 0.82;
    var p = window.createImageBitmap
      ? createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return loadImg(file); })
      : loadImg(file);
    return p.then(function (src) {
      var w0 = src.width, h0 = src.height;
      var scale = Math.min(1, max / Math.max(w0, h0));
      var w = Math.max(1, Math.round(w0 * scale)), hh = Math.max(1, Math.round(h0 * scale));
      var c = document.createElement('canvas'); c.width = w; c.height = hh;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, hh);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, w, hh);
      if (src.close) src.close();
      return new Promise(function (res, rej) {
        c.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob')); }, 'image/jpeg', quality);
      });
    });
  }
  function blobToDataURL(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsDataURL(blob);
    });
  }

  // ---------------------------------------------------------------------------
  // Dáta: Supabase (ostré) alebo localStorage (demo)
  // ---------------------------------------------------------------------------
  function supabaseBackend() {
    if (!window.supabase || !window.supabase.createClient) throw new UserError('Nepodarilo sa načítať knižnicu Supabase. Obnov stránku.');
    var sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    var bucket = CFG.BUCKET || 'photos';
    function chk(r) { if (r.error) throw r.error; return r.data; }
    return {
      mode: 'live',
      load: function () {
        return Promise.all([
          sb.from('actions').select('id,title,date_label,photo_url,photo_by,added_by,created_at').order('created_at', { ascending: false }),
          sb.from('votes').select('action_id,voter,score,created_at,updated_at')
        ]).then(function (r) { return { actions: chk(r[0]), votes: chk(r[1]) }; });
      },
      addAction: function (row) { return sb.from('actions').insert(row).then(chk); },
      setPhoto: function (id, url, by) { return sb.from('actions').update({ photo_url: url, photo_by: by }).eq('id', id).then(chk); },
      deleteAction: function (id) { return sb.from('actions').delete().eq('id', id).then(chk); },
      vote: function (actionId, voter, score) {
        return sb.from('votes').upsert({ action_id: actionId, voter: voter, score: score }, { onConflict: 'action_id,voter' })
          .then(function (r) {
            if (r.error) { if (/cooldown/i.test(r.error.message || '')) throw new UserError(COOLDOWN_MSG); throw r.error; }
          });
      },
      uploadPhoto: function (blob) {
        var path = new Date().getFullYear() + '/' + uid() + '.jpg';
        return sb.storage.from(bucket).upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false })
          .then(function (r) {
            if (r.error) throw r.error;
            return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
          });
      },
      subscribe: function (fn) {
        sb.channel('dibacs-live')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'actions' }, fn)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'votes' }, fn)
          .subscribe();
        setInterval(function () { if (!document.hidden) fn(); }, 30000); // poistka, keby realtime vypadol
      }
    };
  }

  function localBackend() {
    var KEY = 'dibacs-demo-v1';
    var listeners = [];
    function ago(days) { return new Date(Date.now() - days * 86400000).toISOString(); }
    function seed() {
      var a1 = uid(), a2 = uid(), a3 = uid();
      return {
        actions: [
          { id: a1, title: 'Silvester na chate', date_label: 'December 2025', photo_url: null, photo_by: null, added_by: 'Damo', created_at: ago(5) },
          { id: a2, title: 'Splav Hrona', date_label: 'Leto 2025', photo_url: null, photo_by: null, added_by: 'Pato', created_at: ago(4) },
          { id: a3, title: 'Nočná grilovačka', date_label: 'August 2024', photo_url: null, photo_by: null, added_by: 'Kipi', created_at: ago(3) }
        ],
        votes: [
          [a1, 'Pisi', 9], [a1, 'Pato', 10], [a1, 'Kipi', 8], [a1, 'Maxx', 9],
          [a2, 'Pato', 7], [a2, 'Eik', 8], [a2, 'Sajmer', 6],
          [a3, 'Kipi', 5], [a3, 'Matoush', 6]
        ].map(function (v) { return { action_id: v[0], voter: v[1], score: v[2], created_at: ago(2), updated_at: ago(2) }; })
      };
    }
    function read() {
      try { var d = JSON.parse(localStorage.getItem(KEY)); if (d && d.actions && d.votes) return d; } catch (e) { /* ignore */ }
      var s = seed(); write(s, true); return s;
    }
    function write(d, silent) {
      try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { throw new UserError('Úložisko prehliadača je plné.'); }
      if (!silent) listeners.forEach(function (f) { f(); });
    }
    window.addEventListener('storage', function (e) { if (e.key === KEY) listeners.forEach(function (f) { f(); }); });
    return {
      mode: 'demo',
      load: function () { return Promise.resolve(read()).then(function (d) { return { actions: d.actions.slice(), votes: d.votes.slice() }; }); },
      addAction: function (row) {
        return Promise.resolve().then(function () {
          var d = read(); d.actions.push(Object.assign({ id: uid(), created_at: new Date().toISOString() }, row)); write(d, true);
        });
      },
      setPhoto: function (id, url, by) {
        return Promise.resolve().then(function () {
          var d = read(); d.actions.forEach(function (a) { if (a.id === id) { a.photo_url = url; a.photo_by = by; } }); write(d, true);
        });
      },
      deleteAction: function (id) {
        return Promise.resolve().then(function () {
          var d = read();
          d.actions = d.actions.filter(function (a) { return a.id !== id; });
          d.votes = d.votes.filter(function (v) { return v.action_id !== id; });
          write(d, true);
        });
      },
      vote: function (actionId, voter, score) {
        return Promise.resolve().then(function () {
          var d = read(), now = new Date().toISOString();
          var v = d.votes.filter(function (x) { return x.action_id === actionId && x.voter === voter; })[0];
          if (v) {
            if (v.score === score) return;
            if (cooldownLeft(v) > 0) throw new UserError(COOLDOWN_MSG);
            v.score = score; v.updated_at = now;
          } else {
            d.votes.push({ action_id: actionId, voter: voter, score: score, created_at: now, updated_at: now });
          }
          write(d, true);
        });
      },
      uploadPhoto: function (blob) { return blobToDataURL(blob); },
      subscribe: function (fn) { listeners.push(fn); }
    };
  }

  // ---------------------------------------------------------------------------
  // Výpočty
  // ---------------------------------------------------------------------------
  function computeStats() {
    var by = new Map();
    state.actions.forEach(function (a) { by.set(a.id, { a: a, votes: [], sum: 0, count: 0, avg: null, mine: null }); });
    state.votes.forEach(function (v) {
      var s = by.get(v.action_id); if (!s) return;
      s.votes.push(v); s.sum += v.score;
    });
    by.forEach(function (s) {
      s.count = s.votes.length;
      s.avg = s.count ? s.sum / s.count : null;
      s.mine = state.user ? (s.votes.filter(function (v) { return v.voter === state.user; })[0] || null) : null;
    });
    return by;
  }
  function cmpBest(x, y) {
    var ax = x.avg === null ? -1 : x.avg, ay = y.avg === null ? -1 : y.avg;
    if (ay !== ax) return ay - ax;
    if (y.count !== x.count) return y.count - x.count;
    return Date.parse(x.a.created_at) - Date.parse(y.a.created_at);
  }
  function cmpNew(x, y) { return Date.parse(y.a.created_at) - Date.parse(x.a.created_at); }
  function all() { return Array.from(stats.values()); }

  // ---------------------------------------------------------------------------
  // Komponenty
  // ---------------------------------------------------------------------------
  function crown(color) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 28 24'); s.setAttribute('class', 'crown'); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M3 7.5l5.6 5L14 3l5.4 9.5L25 7.5l-2.4 11.2H5.4z');
    p.setAttribute('stroke', 'rgba(0,0,0,.35)'); p.setAttribute('stroke-width', '1'); p.setAttribute('stroke-linejoin', 'round');
    p.style.fill = color;
    var b = document.createElementNS(ns, 'rect');
    b.setAttribute('x', '5.4'); b.setAttribute('y', '19.8'); b.setAttribute('width', '17.2'); b.setAttribute('height', '2.6'); b.setAttribute('rx', '1.1');
    b.style.fill = color;
    s.append(p, b);
    return s;
  }

  function scoreBadge(avg, size) {
    if (avg === null) return h('span', { class: 'score none' + (size ? ' ' + size : '') }, 'bez hlasov');
    return h('span', { class: 'score ' + tierOf(avg).cls + (size ? ' ' + size : ''), title: 'Priemer ' + fmtAvg(avg) + ' / 10' }, fmtAvg(avg));
  }

  function thumb(a, size) {
    var cls = 'thumb' + (size ? ' ' + size : '');
    var url = safeUrl(a.photo_url);
    if (url) {
      var img = h('img', { src: url, alt: a.title, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
      var box = h('div', { class: cls }, img);
      img.addEventListener('error', function () {
        img.replaceWith(h('div', { class: 'thumb-broken' }, 'Obrázok sa nenačítal'));
      }, { once: true });
      return box;
    }
    return h('button', {
      class: cls + ' missing', type: 'button', title: 'Doplň fotku', 'aria-label': 'Doplň fotku k akcii ' + a.title,
      onclick: function (e) { e.stopPropagation(); requireUser(function () { openPhotoDialog(a.id); }); }
    }, h('span', { class: 'bang', 'aria-hidden': 'true' }, '!'), h('span', { class: 'missing-label' }, 'Doplň fotku'));
  }

  function voteWidget(s) {
    var a = s.a;
    var wrap = h('div', { class: 'vote' });
    if (!state.user) {
      wrap.append(h('button', {
        class: 'vote-locked', type: 'button',
        onclick: function (e) { e.stopPropagation(); openNamePicker(); }
      }, 'Vyber si meno a môžeš hlasovať'));
      return wrap;
    }
    var mine = s.mine, left = cooldownLeft(mine);
    var pend = state.pending && state.pending.id === a.id ? state.pending.score : null;
    var row = h('div', { class: 'vote-row', role: 'group', 'aria-label': 'Hodnotenie od 1 do 10' });
    for (var n = 1; n <= 10; n++) {
      (function (n) {
        var isMine = !!(mine && mine.score === n);
        row.append(h('button', {
          type: 'button',
          class: 'vbtn' + (isMine ? ' mine' : '') + (pend === n ? ' pend' : ''),
          disabled: (mine && left > 0) || state.busy,
          'aria-pressed': String(isMine),
          'aria-label': n + ' z 10',
          onclick: function (e) {
            e.stopPropagation();
            if (isMine) return;
            state.pending = { id: a.id, score: n };
            render();
          }
        }, String(n)));
      })(n);
    }
    wrap.append(row);
    if (pend !== null) {
      wrap.append(h('div', { class: 'vote-confirm', onclick: function (e) { e.stopPropagation(); } },
        h('span', { class: 'q' }, (mine ? 'Zmeniť hlas na ' : 'Dať ') + pend + '/10?'),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: function () { state.pending = null; render(); } }, 'Zrušiť'),
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', disabled: state.busy, onclick: function () { submitVote(a.id, pend); } }, 'Potvrdiť'),
        h('span', { class: 'hint' }, 'Potom ho 24 hodín nezmeníš.')
      ));
    } else if (mine) {
      var note = h('div', { class: 'vote-note' }, 'Tvoj hlas: ', h('b', {}, mine.score + '/10'), ' · ');
      note.append(left > 0 ? 'zmeniť môžeš o ' + fmtLeft(left) : 'môžeš ho zmeniť');
      wrap.append(note);
    }
    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  function render() {
    stats = computeStats();
    renderHeader();
    document.getElementById('view-overview').hidden = state.tab !== 'overview';
    document.getElementById('view-tiers').hidden = state.tab !== 'tiers';
    document.querySelectorAll('.tab').forEach(function (t) { t.setAttribute('aria-selected', String(t.dataset.tab === state.tab)); });
    document.querySelectorAll('#sort button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.sort === state.sort)); });

    var top = document.getElementById('top10'), grid = document.getElementById('grid'), tiers = document.getElementById('tiers');
    if (state.loading || state.error) {
      var msg = state.error || 'Načítavam…';
      top.replaceChildren(h('li', { class: 'empty-box' }, msg));
      grid.replaceChildren(h('div', { class: 'empty-box' }, msg));
      tiers.replaceChildren(h('div', { class: 'empty-box' }, msg));
      document.getElementById('all-count').textContent = '';
      return;
    }
    renderTop(top);
    renderGrid(grid);
    renderTiers(tiers);
    fillDetail();
  }

  function renderHeader() {
    var chip = document.getElementById('user-chip');
    chip.replaceChildren();
    if (state.user) {
      chip.className = 'user-chip';
      chip.setAttribute('aria-label', 'Prihlásený: ' + state.user + '. Zmeniť meno');
      chip.append(h('span', { class: 'avatar', 'aria-hidden': 'true' }, state.user.slice(0, 2).toUpperCase()),
        h('span', { class: 'uname' }, state.user),
        isAdmin() ? h('span', { class: 'admin-tag' }, 'admin') : null);
    } else {
      chip.className = 'user-chip empty';
      chip.setAttribute('aria-label', 'Vybrať meno');
      chip.append(h('span', { class: 'avatar', 'aria-hidden': 'true' }, '?'), h('span', { class: 'uname' }, 'Vyber meno'));
    }
  }

  function renderTop(el) {
    var list = all().filter(function (s) { return s.count > 0; }).sort(cmpBest).slice(0, 10);
    if (!list.length) {
      el.replaceChildren(h('li', { class: 'empty-box' }, 'Zatiaľ nikto nehlasoval.'));
      return;
    }
    el.replaceChildren.apply(el, list.map(function (s, i) {
      var rank = i + 1, a = s.a;
      var rk = h('div', { class: 'rank', 'aria-label': rank + '. miesto' });
      if (rank <= 3) rk.append(crown(MEDALS[rank - 1]), h('span', { class: 'rank-num' }, rank));
      else if (rank === 4) rk.append(h('span', { class: 'potato', 'aria-hidden': 'true' }, '🥔'), h('span', { class: 'rank-num' }, rank));
      else rk.append(h('span', { class: 'rank-big' }, rank));
      return h('li', {
        class: 'top-row r' + rank, tabindex: '0',
        onclick: function () { openDetail(a.id); },
        onkeydown: function (e) { if (e.key === 'Enter' && e.target === e.currentTarget) openDetail(a.id); }
      },
        rk,
        thumb(a, 'sm'),
        h('div', { class: 'top-main' },
          h('div', { class: 'top-title' }, a.title),
          h('div', { class: 'top-meta' }, a.date_label + ' · ' + plVotes(s.count))),
        scoreBadge(s.avg));
    }));
  }

  function renderGrid(el) {
    var q = norm(state.query.trim());
    var list = all();
    document.getElementById('all-count').textContent = list.length ? String(list.length) : '';
    if (q) list = list.filter(function (s) { return norm(s.a.title).indexOf(q) >= 0; });
    if (state.sort === 'best') list.sort(cmpBest);
    else if (state.sort === 'nophoto') list = list.filter(function (s) { return !safeUrl(s.a.photo_url); }).sort(cmpNew);
    else list.sort(cmpNew);

    if (!list.length) {
      var msg;
      if (!state.actions.length) msg = 'Zatiaľ tu nie sú žiadne akcie.';
      else if (q) msg = 'Nič sa nenašlo.';
      else if (state.sort === 'nophoto') msg = 'Všetky akcie majú fotku.';
      else msg = 'Nič tu nie je.';
      var box = h('div', { class: 'empty-box', style: 'grid-column:1/-1' }, msg);
      if (!state.actions.length) box.append(h('br'), h('button', { class: 'btn btn-primary', type: 'button', onclick: openAddDialog }, '+ Pridať prvú akciu'));
      el.replaceChildren(box);
      return;
    }
    el.replaceChildren.apply(el, list.map(card));
  }

  function card(s) {
    var a = s.a;
    var th = thumb(a, '');
    if (safeUrl(a.photo_url)) th.addEventListener('click', function () { openDetail(a.id); });
    return h('article', { class: 'card' },
      th,
      h('div', { class: 'card-body' },
        h('div', { class: 'card-top' },
          h('div', { class: 'card-info' },
            h('button', { type: 'button', class: 'card-title', onclick: function () { openDetail(a.id); } }, a.title),
            h('div', { class: 'card-meta' }, a.date_label + ' · hlasovalo ' + s.count + '/' + NAMES.length)),
          scoreBadge(s.avg)),
        voteWidget(s)));
  }

  function renderTiers(el) {
    var voted = all().filter(function (s) { return s.count > 0; }).sort(cmpBest);
    var unvoted = all().filter(function (s) { return s.count === 0; }).sort(cmpNew);
    var rows = TIERS.map(function (t) {
      var items = voted.filter(function (s) { return tierOf(s.avg) === t; });
      return h('div', { class: 'tier' },
        h('div', { class: 'tier-label ' + t.cls }, t.label, h('small', {}, 'bodov')),
        h('div', { class: 'tier-items' }, items.length ? items.map(tile) : h('span', { class: 'tier-empty' }, '—')));
    });
    if (unvoted.length) {
      rows.push(h('div', { class: 'tier' },
        h('div', { class: 'tier-label none' }, 'Bez', h('br'), 'hlasov'),
        h('div', { class: 'tier-items' }, unvoted.map(tile))));
    }
    el.replaceChildren.apply(el, rows);
  }

  function tile(s) {
    var a = s.a;
    var th = thumb(a, 'sm');
    if (s.avg !== null) th.append(h('span', { class: 'tile-score ' + tierOf(s.avg).cls }, fmtAvg(s.avg)));
    return h('div', {
      class: 'tile', role: 'button', tabindex: '0', 'aria-label': a.title,
      onclick: function () { openDetail(a.id); },
      onkeydown: function (e) { if (e.key === 'Enter' && e.target === e.currentTarget) openDetail(a.id); }
    }, th, h('div', { class: 'tile-name' }, a.title));
  }

  // ---------------------------------------------------------------------------
  // Modálne okná
  // ---------------------------------------------------------------------------
  function topOverlay() { var l = document.querySelectorAll('.overlay'); return l[l.length - 1]; }

  function openModal(title, build, opts) {
    opts = opts || {};
    var overlay = h('div', { class: 'overlay' });
    var body = h('div', { class: 'dialog-body' });
    var titleEl = h('h3', {}, title);
    var closed = false;
    function close() {
      if (closed) return; closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (!document.querySelector('.overlay')) document.body.style.overflow = '';
      if (opts.onClose) opts.onClose();
    }
    function onKey(e) { if (e.key === 'Escape' && topOverlay() === overlay) { e.preventDefault(); close(); } }
    overlay.append(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'dialog-head' }, titleEl, h('button', { class: 'x', type: 'button', 'aria-label': 'Zavrieť', onclick: close }, '×')),
      body));
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    document.getElementById('modal-root').append(overlay);
    document.body.style.overflow = 'hidden';
    var m = { close: close, body: body, titleEl: titleEl };
    build(body, m);
    return m;
  }

  function confirmDialog(title, text, okLabel) {
    return new Promise(function (resolve) {
      var answered = false;
      openModal(title, function (body, m) {
        body.append(h('p', { class: 'muted-p' }, text),
          h('div', { class: 'actions-row' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: function () { answered = true; m.close(); resolve(false); } }, 'Zrušiť'),
            h('button', { class: 'btn btn-danger-solid', type: 'button', onclick: function () { answered = true; m.close(); resolve(true); } }, okLabel)));
      }, { onClose: function () { if (!answered) resolve(false); } });
    });
  }

  function requireUser(then) {
    if (state.user) then(); else openNamePicker(then);
  }

  function openNamePicker(after) {
    openModal('Kto si?', function (body, m) {
      body.append(h('p', { class: 'muted-p' }, 'Bidacs Movement – vyber svoje meno. Bez mena môžeš len pozerať.'));
      body.append(h('div', { class: 'names' }, NAMES.map(function (n) {
        return h('button', {
          type: 'button', class: 'name-btn' + (n === state.user ? ' active' : ''),
          onclick: function () {
            var changed = n !== state.user;
            state.user = n; saveUser(n); state.pending = null;
            m.close(); render();
            if (changed) toast('Teraz si: ' + n);
            if (after) after();
          }
        }, n);
      })));
      body.append(h('div', { class: 'actions-row' },
        state.user ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: function () { state.user = null; saveUser(null); state.pending = null; m.close(); render(); } }, 'Odhlásiť') : null,
        h('button', { class: 'btn', type: 'button', onclick: m.close }, state.user ? 'Zavrieť' : 'Len pozerám')));
    });
  }

  function field(label, input) {
    var id = input.id || ('f' + uid());
    input.id = id;
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  }

  function photoPicker() {
    var mode = 'file', file = null, previewUrl = null;
    var segFile = h('button', { type: 'button', 'aria-pressed': 'true' }, 'Nahrať fotku');
    var segUrl = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Vložiť odkaz');
    var fid = 'pp-' + uid();
    var fileInput = h('input', { type: 'file', accept: 'image/*', id: fid, class: 'sr-only' });
    var dropMain = h('span', { class: 'pp-drop-main' }, 'Vybrať fotku');
    var drop = h('label', { class: 'pp-drop', for: fid }, dropMain, h('span', { class: 'pp-drop-sub' }, 'z galérie alebo z počítača · automaticky sa zmenší'));
    var filePane = h('div', {}, fileInput, drop);
    var urlInput = h('input', { type: 'url', class: 'input', placeholder: 'https://…', inputmode: 'url', autocomplete: 'off', 'aria-label': 'Odkaz na obrázok' });
    var urlPane = h('div', { hidden: true }, urlInput);
    var preview = h('div', { class: 'pp-preview', hidden: true });
    var el = h('div', { class: 'pp' }, h('div', { class: 'seg' }, segFile, segUrl), filePane, urlPane, preview);

    function setMode(m) {
      mode = m;
      segFile.setAttribute('aria-pressed', String(m === 'file'));
      segUrl.setAttribute('aria-pressed', String(m === 'url'));
      filePane.hidden = m !== 'file'; urlPane.hidden = m !== 'url';
      if (m === 'url') setTimeout(function () { urlInput.focus(); }, 0);
      showPreview();
    }
    function setFile(f) {
      file = f || null;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = file ? URL.createObjectURL(file) : null;
      dropMain.textContent = file ? file.name : 'Vybrať fotku';
      showPreview();
    }
    function showPreview() {
      var src = null;
      if (mode === 'file') src = previewUrl;
      else { var u = urlInput.value.trim(); if (/^https:\/\/\S+$/i.test(u)) src = u; }
      preview.replaceChildren(); preview.hidden = !src;
      if (src) {
        var img = h('img', { src: src, alt: 'Náhľad', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', function () {
          preview.replaceChildren(h('div', { class: 'pp-bad' }, mode === 'url' ? 'Z tohto odkazu sa obrázok nenačítal.' : 'Túto fotku prehliadač nevie zobraziť – skús JPG alebo PNG.'));
        });
        preview.append(img);
      }
    }
    segFile.addEventListener('click', function () { setMode('file'); });
    segUrl.addEventListener('click', function () { setMode('url'); });
    fileInput.addEventListener('change', function () { setFile(fileInput.files && fileInput.files[0]); });
    urlInput.addEventListener('input', debounce(showPreview, 350));
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]);
    });

    return {
      el: el,
      setDisabled: function (d) { el.classList.toggle('disabled', d); },
      validate: function () {
        if (mode === 'file') {
          if (!file) return 'Vyber fotku (alebo začiarkni, že ju nemáš).';
          if (file.type && !/^image\//.test(file.type)) return 'Vybraný súbor nie je obrázok.';
          return null;
        }
        var u = urlInput.value.trim();
        if (!u) return 'Vlož odkaz na obrázok (alebo začiarkni, že fotku nemáš).';
        if (!/^https:\/\/\S+$/i.test(u)) return 'Odkaz musí začínať https://';
        return null;
      },
      getUrl: function () {
        if (mode === 'url') return Promise.resolve(urlInput.value.trim());
        return resizeImage(file).catch(function () {
          throw new UserError('Túto fotku sa nepodarilo spracovať. Skús JPG alebo PNG.');
        }).then(function (blob) {
          return api.uploadPhoto(blob).catch(function (e) {
            console.error(e); throw new UserError('Fotku sa nepodarilo nahrať. Skús to znova.');
          });
        });
      }
    };
  }

  function openAddDialog() {
    if (!state.user) { openNamePicker(openAddDialog); return; }
    openModal('Nová akcia', function (body, m) {
      var title = h('input', { class: 'input', maxlength: '80', autocomplete: 'off', placeholder: 'napr. Silvester na chate' });
      var date = h('input', { class: 'input', maxlength: '30', autocomplete: 'off', placeholder: 'napr. Leto 2024 alebo August 2023' });
      var pp = photoPicker();
      var noPhoto = h('input', { type: 'checkbox' });
      noPhoto.addEventListener('change', function () { pp.setDisabled(noPhoto.checked); });
      var err = h('div', { class: 'form-error', role: 'alert' });
      var submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Pridať akciu');
      var form = h('form', { class: 'form', novalidate: true },
        field('Názov akcie', title),
        field('Orientačný dátum', date),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Miniatúra'), pp.el),
        h('label', { class: 'check' }, noPhoto, h('span', {}, 'Nemám fotku, nech ju doplní niekto iný')),
        err,
        h('div', { class: 'actions-row' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: m.close }, 'Zrušiť'), submit));

      function fail(msg, el) { err.textContent = msg; if (el) el.focus(); }
      form.addEventListener('submit', function (e) {
        e.preventDefault(); err.textContent = '';
        var t = title.value.trim(), d = date.value.trim();
        if (!t) return fail('Vyplň názov akcie.', title);
        if (!d) return fail('Vyplň orientačný dátum.', date);
        if (!noPhoto.checked) { var pe = pp.validate(); if (pe) return fail(pe); }
        submit.disabled = true; submit.textContent = 'Ukladám…';
        var who = state.user;
        (noPhoto.checked ? Promise.resolve(null) : pp.getUrl())
          .then(function (url) {
            return api.addAction({ title: t, date_label: d, photo_url: url, photo_by: url ? who : null, added_by: who });
          })
          .then(function () { m.close(); toast('Akcia pridaná'); state.sort = 'new'; return refresh(); })
          .catch(function (ex) { fail(errMsg(ex)); submit.disabled = false; submit.textContent = 'Pridať akciu'; });
      });
      body.append(form);
      setTimeout(function () { title.focus(); }, 60);
    });
  }

  function openPhotoDialog(id) {
    var s = stats.get(id); if (!s) return;
    var a = s.a, had = !!safeUrl(a.photo_url);
    openModal(had ? 'Zmeniť fotku' : 'Doplniť fotku', function (body, m) {
      var pp = photoPicker();
      var err = h('div', { class: 'form-error', role: 'alert' });
      var save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Uložiť fotku');
      save.addEventListener('click', function () {
        err.textContent = '';
        var pe = pp.validate(); if (pe) { err.textContent = pe; return; }
        save.disabled = true; save.textContent = 'Ukladám…';
        pp.getUrl()
          .then(function (url) { return api.setPhoto(id, url, state.user); })
          .then(function () { m.close(); toast('Fotka uložená'); return refresh(); })
          .catch(function (ex) { err.textContent = errMsg(ex); save.disabled = false; save.textContent = 'Uložiť fotku'; });
      });
      body.append(h('p', { class: 'muted-p' }, a.title + ' · ' + a.date_label), pp.el, err,
        h('div', { class: 'actions-row' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: m.close }, 'Zrušiť'), save));
    });
  }

  function openDetail(id) {
    if (state.detailModal) state.detailModal.close();
    state.detailId = id;
    state.detailModal = openModal('', function () {}, { onClose: function () { state.detailId = null; state.detailModal = null; } });
    fillDetail();
  }

  function fillDetail() {
    var m = state.detailModal; if (!m) return;
    var s = stats.get(state.detailId);
    if (!s) { m.close(); return; }
    var a = s.a;
    m.titleEl.textContent = a.title;

    var byVoter = {};
    s.votes.forEach(function (v) { byVoter[v.voter] = v; });
    var order = NAMES.slice().sort(function (x, y) {
      var vx = byVoter[x], vy = byVoter[y];
      if (vx && vy) return vy.score - vx.score;
      if (vx) return -1; if (vy) return 1; return 0;
    });
    var voters = h('ul', { class: 'voters' }, order.map(function (n) {
      var v = byVoter[n];
      return h('li', { class: 'voter' + (v ? '' : ' none') + (n === state.user ? ' me' : '') },
        h('span', {}, n),
        v ? h('span', { class: 'score ' + tierOf(v.score).cls }, String(v.score)) : h('span', {}, '—'));
    }));

    var actions = h('div', { class: 'detail-actions' });
    var left = h('div', { class: 'actions-row' });
    if (safeUrl(a.photo_url)) left.append(h('button', { class: 'btn btn-sm', type: 'button', onclick: function () { requireUser(function () { openPhotoDialog(a.id); }); } }, 'Zmeniť fotku'));
    else left.append(h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: function () { requireUser(function () { openPhotoDialog(a.id); }); } }, 'Doplniť fotku'));
    actions.append(left);
    if (isAdmin()) {
      actions.append(h('button', {
        class: 'btn btn-sm btn-danger', type: 'button',
        onclick: function () {
          confirmDialog('Zmazať akciu?', '„' + a.title + '“ sa zmaže aj so všetkými hlasmi. Nedá sa to vrátiť.', 'Zmazať')
            .then(function (ok) {
              if (!ok) return;
              return api.deleteAction(a.id).then(function () {
                if (state.detailModal) state.detailModal.close();
                toast('Akcia zmazaná');
                return refresh();
              });
            })
            .catch(function (ex) { toast(errMsg(ex), 'error'); });
        }
      }, 'Zmazať akciu'));
    }

    var photoBy = safeUrl(a.photo_url) && a.photo_by ? ' · fotka: ' + a.photo_by : '';
    m.body.replaceChildren(
      h('div', { class: 'detail-photo' }, thumb(a, '')),
      h('div', { class: 'detail-head' },
        h('div', {},
          h('div', { class: 'detail-date' }, a.date_label),
          h('div', { class: 'detail-sub' }, 'Pridal(a): ' + (a.added_by || '—') + photoBy + ' · ' + plVotes(s.count))),
        scoreBadge(s.avg, 'lg')),
      voteWidget(s),
      h('h4', { class: 'sub-h' }, 'Kto ako hodnotil · ' + s.count + '/' + NAMES.length),
      voters,
      actions);
  }

  // ---------------------------------------------------------------------------
  // Akcie
  // ---------------------------------------------------------------------------
  function submitVote(id, score) {
    if (!state.user) { openNamePicker(); return; }
    state.busy = true; render();
    api.vote(id, state.user, score)
      .then(function () { state.pending = null; toast('Hlas uložený: ' + score + '/10'); return refresh(); })
      .catch(function (ex) { toast(errMsg(ex), 'error'); state.pending = null; return refresh(); })
      .then(function () { state.busy = false; render(); });
  }

  var refreshing = null, again = false;
  function refresh() {
    if (refreshing) { again = true; return refreshing; }
    refreshing = api.load()
      .then(function (d) { state.actions = d.actions || []; state.votes = d.votes || []; state.error = null; })
      .catch(function (e) {
        console.error(e);
        if (!state.actions.length) state.error = 'Nepodarilo sa načítať dáta. Skontroluj pripojenie a obnov stránku.';
        else toast('Spojenie vypadlo, skúšam znova…', 'error');
      })
      .then(function () {
        state.loading = false; refreshing = null; render();
        if (again) { again = false; return refresh(); }
      });
    return refreshing;
  }

  // ---------------------------------------------------------------------------
  // Easter egg – občas dole vyskočí mini oznam (hneď sa ukáže s ?egg v adrese)
  // ---------------------------------------------------------------------------
  function showEgg() {
    if (document.querySelector('.egg')) return;
    var egg = h('button', { class: 'egg', type: 'button', 'aria-label': 'Bidacs Documentary Coming 2027. Zavrieť oznam', onclick: hide },
      h('span', { class: 'egg-rec', 'aria-hidden': 'true' }),
      h('span', { class: 'egg-title' }, 'Bidacs Documentary'),
      h('span', { class: 'egg-sub' }, 'Coming 2027'));
    function hide() {
      egg.classList.add('out');
      setTimeout(function () { egg.remove(); }, 350);
    }
    document.body.append(egg);
    setTimeout(hide, 7000);
  }
  function scheduleEgg(minSec, maxSec) {
    setTimeout(function () {
      // neruší pri otvorenom okne, rozpísanom hlase ani na skrytej karte
      if (document.hidden || document.querySelector('.overlay') || state.pending) { scheduleEgg(20, 40); return; }
      showEgg();
      scheduleEgg(180, 420);
    }, (minSec + Math.random() * (maxSec - minSec)) * 1000);
  }

  // ---------------------------------------------------------------------------
  // Štart
  // ---------------------------------------------------------------------------
  function init() {
    if (/[?&]egg\b/.test(location.search)) showEgg();
    scheduleEgg(25, 70);
    document.getElementById('user-chip').addEventListener('click', function () { openNamePicker(); });
    document.getElementById('add-btn').addEventListener('click', openAddDialog);
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { state.tab = t.dataset.tab; render(); window.scrollTo({ top: 0 }); });
    });
    document.querySelectorAll('#sort button').forEach(function (b) {
      b.addEventListener('click', function () { state.sort = b.dataset.sort; render(); });
    });
    document.getElementById('search').addEventListener('input', debounce(function (e) { state.query = e.target.value; render(); }, 120));

    try {
      api = (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY) ? supabaseBackend() : localBackend();
    } catch (e) {
      state.loading = false; state.error = errMsg(e); render(); return;
    }
    if (api.mode === 'demo') document.getElementById('demo-banner').hidden = false;

    render();
    var slow = setTimeout(function () {
      if (state.loading) { state.loading = false; state.error = 'Načítanie trvá príliš dlho. Skontroluj pripojenie a obnov stránku.'; render(); }
    }, 10000);
    refresh().then(function () { clearTimeout(slow); });
    api.subscribe(debounce(refresh, 250));
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    setInterval(function () { if (!document.hidden && !state.pending) render(); }, 60000);
    if (!state.user) openNamePicker();
  }

  init();
})();
