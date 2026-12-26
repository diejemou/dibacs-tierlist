(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Nastavenia
  // ---------------------------------------------------------------------------
  var NAMES = ['Pisi', 'Pato', 'Damo', 'Patkopalsa', 'Kipi', 'Maxx', 'Eik', 'Matopago', 'Matoush', 'Sajmer'];
  var INITIALS = { Pisi: 'Pi', Pato: 'Pa', Damo: 'Da', Patkopalsa: 'PP', Kipi: 'Ki', Maxx: 'Mx', Eik: 'Ei', Matopago: 'Mp', Matoush: 'Ms', Sajmer: 'Sa' };
  var ADMINS = ['Damo', 'Matopago'];
  function isAdmin() { return ADMINS.indexOf(state.user) >= 0; }
  // Hlas sa dá opraviť do minúty, potom až po 2 hodinách (to isté stráži databáza)
  var GRACE_MS = 60 * 1000;
  var COOLDOWN_MS = 2 * 60 * 60 * 1000;
  var COOLDOWN_MSG = 'Minúta na opravu už prešla. Hlas zmeníš až 2 hodiny po hlasovaní.';
  var LS_USER = 'dibacs-user';
  var LS_KEY = 'dibacs-key';   // odtlačok hesla; dáta vydá databáza len s ním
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
  function LockedError() { this.message = 'locked'; this.name = 'LockedError'; }
  LockedError.prototype = Object.create(Error.prototype);

  // ---------------------------------------------------------------------------
  // Stav
  // ---------------------------------------------------------------------------
  var state = {
    user: loadUser(),
    actions: [],
    votes: [],
    profiles: {},       // meno -> odkaz na profilovku
    attendees: [],      // { action_id, person }
    photos: [],         // { id, action_id, url, thumb_url, added_by }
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
  var siteKey = null;
  try { siteKey = localStorage.getItem(LS_KEY); } catch (e) { /* ignore */ }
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
    return typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;
  }
  // Dátum píšeme voľne („12. 7. 2018“, „Leto 2024“, „august 2023“, „2019“); na radenie z neho vyčítame približný čas
  var MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  var SEASONS = [['silvest', 12, 31], ['vianoc', 12, 24], ['jar', 4, 15], ['let', 7, 15], ['jes', 10, 15], ['zim', 12, 15]];
  function eventTime(label) {
    var s = norm(label), m;
    if ((m = s.match(/(\d{1,2})\s*[.\/]\s*(\d{1,2})\s*[.\/]\s*((?:19|20)\d{2})/)) && +m[2] >= 1 && +m[2] <= 12) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
    if ((m = s.match(/((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})/))) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    var ym = s.match(/(?:^|\D)((?:19|20)\d{2})(?!\d)/);
    if (!ym) return null;
    var y = +ym[1], i;
    for (i = 0; i < MONTHS.length; i++) {
      if ((m = s.match(new RegExp('(?:(\\d{1,2})\\s*\\.?\\s*)?\\b' + MONTHS[i])))) return Date.UTC(y, i, m[1] ? +m[1] : 15);
    }
    for (i = 0; i < SEASONS.length; i++) if (new RegExp('\\b' + SEASONS[i][0]).test(s)) return Date.UTC(y, SEASONS[i][1] - 1, SEASONS[i][2]);
    if ((m = s.match(/(\d{1,2})\s*[.\/]\s*(?:19|20)\d{2}/)) && +m[1] >= 1 && +m[1] <= 12) return Date.UTC(y, +m[1] - 1, 15);
    return Date.UTC(y, 6, 1);
  }
  function guestList(text) {
    var seen = {};
    return String(text || '').split(/[,;\n]+/).map(function (x) { return x.trim(); }).filter(function (x) {
      var k = norm(x); if (!x || seen[k]) return false; seen[k] = true; return true;
    });
  }
  function fmtAvg(avg) { return avg === null ? '–' : avg.toFixed(1).replace('.', ','); }
  function plPhotos(n) { return n === 1 ? '1 fotka' : (n >= 2 && n <= 4 ? n + ' fotky' : n + ' fotiek'); }
  function plVotes(n) { return n === 1 ? '1 hlas' : (n >= 2 && n <= 4 ? n + ' hlasy' : n + ' hlasov'); }
  function tierOf(avg) {
    var r = Math.round(avg);
    for (var i = 0; i < TIERS.length; i++) if (r >= TIERS[i].min) return TIERS[i];
    return TIERS[TIERS.length - 1];
  }
  // Hodiny v telefóne môžu ísť zle, preto sa čas berie podľa servera
  var clockSkew = 0;
  function syncClock() {
    var t0 = Date.now();
    fetch('config.js', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      var t = Date.parse(r.headers.get('date')), t1 = Date.now();
      if (t && t1 - t0 < 5000) clockSkew = t + 500 - (t0 + t1) / 2;
    }).catch(function () { /* zostanú hodiny zariadenia */ });
  }
  function voteAge(v) { return Math.max(0, Date.now() + clockSkew - Date.parse(v.updated_at)); }
  function graceLeft(v) { return v ? Math.max(0, GRACE_MS - voteAge(v)) : 0; }
  function cooldownLeft(v) { return !v || graceLeft(v) > 0 ? 0 : Math.max(0, COOLDOWN_MS - voteAge(v)); }
  // Odpočet minúty na opravu; keď dobehne, hlas sa zamkne
  function graceTimer(v) { return h('b', { class: 'grace', 'data-at': v.updated_at }, Math.ceil(graceLeft(v) / 1000) + ' s'); }
  function tickGrace() {
    var els = document.querySelectorAll('.grace'), ended = false;
    els.forEach(function (el) {
      var left = graceLeft({ updated_at: el.dataset.at });
      if (left > 0) el.textContent = Math.ceil(left / 1000) + ' s'; else ended = true;
    });
    if (!ended || state.busy) return;
    var s = state.pending && stats.get(state.pending.id);
    if (s && cooldownLeft(s.mine) > 0) state.pending = null;
    render();
  }
  function fmtLeft(ms) {
    var total = Math.ceil(ms / 60000), hh = Math.floor(total / 60), mm = total % 60;
    return hh > 0 ? hh + ' h ' + mm + ' min' : mm + ' min';
  }
  // Zaseknutá požiadavka (slabý signál, uspatý mobil) nesmie zablokovať ďalšie
  function withTimeout(p, ms) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new UserError('Spojenie je pomalé alebo vypadlo. Skús to znova.')); }, ms);
      p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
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
  // Štvorcový výrez na profilovku: ťahaním sa posúva, posuvníkom približuje
  function avatarCropper(img) {
    var VIEW = 240, OUT = 256, w = img.width, hh = img.height;
    var base = VIEW / Math.min(w, hh), zoom = 1, cx = w / 2, cy = hh / 2, last = null;
    var canvas = h('canvas', { class: 'crop', width: VIEW * 2, height: VIEW * 2, role: 'img', 'aria-label': 'Výrez profilovky' });
    var range = h('input', { type: 'range', min: '1', max: '4', step: '0.01', value: '1', 'aria-label': 'Priblíženie' });
    function paint(c) {
      var half = VIEW / 2 / (base * zoom), ctx = c.getContext('2d');
      cx = Math.min(w - half, Math.max(half, cx)); cy = Math.min(hh - half, Math.max(half, cy));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, cx - half, cy - half, half * 2, half * 2, 0, 0, c.width, c.height);
    }
    canvas.addEventListener('pointerdown', function (e) { last = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', function (e) {
      if (!last) return;
      cx -= (e.clientX - last.x) / (base * zoom); cy -= (e.clientY - last.y) / (base * zoom);
      last = { x: e.clientX, y: e.clientY }; paint(canvas);
    });
    ['pointerup', 'pointercancel'].forEach(function (t) { canvas.addEventListener(t, function () { last = null; }); });
    range.addEventListener('input', function () { zoom = Number(range.value); paint(canvas); });
    paint(canvas);
    return {
      el: h('div', { class: 'crop-box' }, canvas, range, h('span', { class: 'muted-small' }, 'Fotku posúvaj ťahaním, posuvníkom priblížiš.')),
      toBlob: function () {
        var c = document.createElement('canvas'); c.width = c.height = OUT; paint(c);
        return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob')); }, 'image/jpeg', 0.85); });
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Dáta: Supabase
  // ---------------------------------------------------------------------------
  function supabaseBackend() {
    if (!window.supabase || !window.supabase.createClient) throw new UserError('Nepodarilo sa načítať knižnicu Supabase. Obnov stránku.');
    var sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: function (url, opts) {
        opts = Object.assign({}, opts);
        opts.headers = new Headers(opts.headers || {});
        if (siteKey) opts.headers.set('x-site-key', siteKey);
        return fetch(url, opts);
      } }
    });
    var bucket = CFG.BUCKET || 'photos';
    function chk(r) { if (r.error) throw r.error; return r.data; }
    return {
      check: function () { return sb.rpc('site_ok').then(chk); },
      load: function () {
        return Promise.all([
          sb.from('actions').select('id,title,date_label,description,guests,photo_url,photo_by,added_by,created_at').order('created_at', { ascending: false }),
          sb.from('votes').select('action_id,voter,score,created_at,updated_at'),
          sb.from('profiles').select('name,avatar_url'),
          sb.from('attendees').select('action_id,person'),
          sb.from('photos').select('id,action_id,url,thumb_url,added_by').order('created_at').order('pos'),
          sb.rpc('site_ok')
        ]).then(function (r) { if (chk(r[5]) !== true) throw new LockedError(); return { actions: chk(r[0]), votes: chk(r[1]), profiles: chk(r[2]), attendees: chk(r[3]), photos: chk(r[4]) }; });
      },
      setAvatar: function (name, url) { return sb.from('profiles').upsert({ name: name, avatar_url: url }, { onConflict: 'name' }).then(chk); },
      setAttendees: function (id, add, remove) {
        var jobs = [];
        if (add.length) jobs.push(sb.from('attendees').upsert(add.map(function (p) { return { action_id: id, person: p }; }), { onConflict: 'action_id,person', ignoreDuplicates: true }).then(chk));
        if (remove.length) jobs.push(sb.from('attendees').delete().eq('action_id', id).in('person', remove).then(chk));
        return Promise.all(jobs);
      },
      addAction: function (row) { return sb.from('actions').insert(row).then(chk); },
      updateAction: function (id, patch) { return sb.from('actions').update(patch).eq('id', id).then(chk); },
      addPhotos: function (id, list, by) {
        return sb.from('photos').insert(list.map(function (p, i) { return { action_id: id, url: p.url, thumb_url: p.thumb, added_by: by, pos: i }; })).then(chk);
      },
      deletePhoto: function (actionId, p) {
        return p.id ? sb.from('photos').delete().eq('id', p.id).then(chk)
          : sb.from('actions').update({ photo_url: null, photo_by: null }).eq('id', actionId).then(chk); // fotka zo staršej verzie
      },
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
        setInterval(function () { if (!document.hidden) fn(); }, 30000); // poistka, keby realtime vypadol
        try {
          sb.channel('dibacs-live')
            .on('broadcast', { event: 'changed' }, fn) // iba signál bez dát, dáta si stránka načíta s heslom
            .subscribe(function (status) { if (status === 'SUBSCRIBED') fn(); }); // aj po obnovení spojenia dotiahni, čo medzitým ušlo
        } catch (e) { console.error(e); }
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Výpočty
  // ---------------------------------------------------------------------------
  function computeStats() {
    var by = new Map();
    state.actions.forEach(function (a) { by.set(a.id, { a: a, time: eventTime(a.date_label), guests: guestList(a.guests), votes: [], sum: 0, count: 0, avg: null, mine: null, people: [], photos: safeUrl(a.photo_url) ? [{ id: null, url: a.photo_url, thumb: a.photo_url, by: a.photo_by }] : [] }); });
    state.photos.forEach(function (p) {
      var s = by.get(p.action_id), url = safeUrl(p.url);
      if (s && url) s.photos.push({ id: p.id, url: url, thumb: safeUrl(p.thumb_url) || url, by: p.added_by });
    });
    state.attendees.forEach(function (x) { var s = by.get(x.action_id); if (s) s.people.push(x.person); });
    state.votes.forEach(function (v) {
      var s = by.get(v.action_id); if (!s) return;
      s.votes.push(v); s.sum += v.score;
    });
    by.forEach(function (s) {
      s.people.sort(function (x, y) { return NAMES.indexOf(x) - NAMES.indexOf(y); });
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
  // najnovšie podľa dátumu akcie, nie podľa toho, kedy ju niekto pridal
  function cmpNew(x, y) { return (y.time || 0) - (x.time || 0) || Date.parse(y.a.created_at) - Date.parse(x.a.created_at); }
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

  function avatar(name, cls) {
    var el = h('span', { class: 'av' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true', style: '--h:' + NAMES.indexOf(name) * 36 }, INITIALS[name]);
    var url = safeUrl(state.profiles[name]);
    if (url) {
      var img = h('img', { src: url, alt: '', decoding: 'async', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', function () { img.remove(); }, { once: true });
      el.append(img);
    }
    return el;
  }

  // Profilovka bez mena; meno (a hlas) sa ukáže po ťuknutí alebo pri prejdení myšou
  function face(name, score, cls) {
    var label = name + (score ? ' · ' + score + '/10' : '');
    return h('button', {
      type: 'button', class: 'face' + (cls ? ' ' + cls : ''), title: label, 'aria-label': label,
      onclick: function (e) { e.stopPropagation(); toast(label); }
    }, avatar(name), score ? h('span', { class: 'face-score ' + tierOf(score).cls }, score) : null);
  }

  // Náhľad akcie: kto už hlasoval, od najvyššej známky
  function votersRow(s) {
    if (!s.count) return h('div', { class: 'people people-none' }, 'Zatiaľ nikto nehlasoval');
    var votes = s.votes.slice().sort(function (x, y) { return y.score - x.score || NAMES.indexOf(x.voter) - NAMES.indexOf(y.voter); });
    return h('div', { class: 'people' }, votes.map(function (v) { return face(v.voter, v.score); }));
  }

  // Detail akcie: kto tam bol
  function peopleRow(s) {
    function edit(e) { e.stopPropagation(); requireUser(function () { openActionDialog(s.a.id, true); }); }
    return h('div', { class: 'people' },
      s.people.map(function (n) { return face(n); }),
      s.people.length
        ? h('button', { type: 'button', class: 'people-add', title: 'Upraviť, kto tam bol', 'aria-label': 'Upraviť, kto bol na akcii ' + s.a.title, onclick: edit }, '+')
        : h('button', { type: 'button', class: 'people-empty', onclick: edit }, '+ Označiť, kto tam bol'));
  }

  function peoplePicker(selected) {
    var on = {};
    selected.forEach(function (n) { on[n] = true; });
    var btns = NAMES.map(function (n) {
      var b = h('button', { type: 'button', class: 'pick', 'aria-pressed': String(!!on[n]), onclick: function () { on[n] = !on[n]; sync(); } }, avatar(n), h('span', {}, n));
      return b;
    });
    var allBtn = h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: function () { var v = !isAll(); NAMES.forEach(function (n) { on[n] = v; }); sync(); } });
    function isAll() { return NAMES.every(function (n) { return on[n]; }); }
    function sync() {
      btns.forEach(function (b, i) { b.setAttribute('aria-pressed', String(!!on[NAMES[i]])); });
      allBtn.textContent = isAll() ? 'Zrušiť všetkých' : 'Označiť všetkých';
    }
    sync();
    return {
      el: h('div', { class: 'picks-box' }, h('div', { class: 'picks' }, btns), allBtn),
      get: function () { return NAMES.filter(function (n) { return on[n]; }); }
    };
  }

  function scoreBadge(avg, size) {
    if (avg === null) return h('span', { class: 'score none' + (size ? ' ' + size : '') }, 'bez hlasov');
    return h('span', { class: 'score ' + tierOf(avg).cls + (size ? ' ' + size : ''), title: 'Priemer ' + fmtAvg(avg) + ' / 10' }, fmtAvg(avg));
  }

  // Jedna fotka alebo koláž z prvých štyroch; s onPick sa dá na jednotlivé fotky klikať
  function thumb(s, size, onPick) {
    var a = s.a, n = s.photos.length, cls = 'thumb' + (size ? ' ' + size : '');
    if (n) {
      var shown = s.photos.slice(0, 4);
      return h('div', { class: cls + (n > 1 ? ' collage c' + shown.length : '') }, shown.map(function (p, i) {
        var img = h('img', { src: n === 1 && onPick ? p.url : p.thumb, alt: a.title, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', function () {
          img.replaceWith(h('div', { class: 'thumb-broken' }, size === 'sm' ? '' : 'Obrázok sa nenačítal'));
        }, { once: true });
        return h(onPick ? 'button' : 'div', onPick
          ? { class: 'shot', type: 'button', 'aria-label': 'Otvoriť fotku ' + (i + 1) + ' z ' + n, onclick: function () { onPick(i); } }
          : { class: 'shot' }, img, i === 3 && n > 4 ? h('span', { class: 'shot-more' }, '+' + (n - 4)) : null);
      }));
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
          class: 'vbtn v' + n + (isMine ? ' mine' : '') + (pend === n ? ' pend' : ''),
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
        h('span', { class: 'hint' }, graceLeft(mine) > 0 ? ['Na zmenu máš ešte ', graceTimer(mine), '.'] : 'Do minúty ho ešte opravíš, potom až po 2 hodinách.')
      ));
    } else if (mine) {
      var note = h('div', { class: 'vote-note' }, 'Tvoj hlas: ', h('b', {}, mine.score + '/10'), ' · ');
      append(note, graceLeft(mine) > 0 ? ['zmeniť môžeš ešte ', graceTimer(mine)] : left > 0 ? 'zmeniť môžeš o ' + fmtLeft(left) : 'môžeš ho zmeniť');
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
      chip.setAttribute('aria-label', 'Prihlásený: ' + state.user + '. Otvoriť profil');
      append(chip, [avatar(state.user),
        h('span', { class: 'uname' }, state.user),
        isAdmin() ? h('span', { class: 'admin-tag' }, 'admin') : null]);
    } else {
      chip.className = 'user-chip empty';
      chip.setAttribute('aria-label', 'Vybrať meno');
      chip.append(h('span', { class: 'avatar', 'aria-hidden': 'true' }, '?'), h('span', { class: 'uname' }, h('span', { class: 'wide' }, 'Vyber meno'), h('span', { class: 'narrow' }, 'Meno')));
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
        thumb(s, 'sm'),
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
    else if (state.sort === 'nophoto') list = list.filter(function (s) { return !s.photos.length; }).sort(cmpNew);
    else list.sort(cmpNew);

    if (!list.length) {
      var msg;
      if (!state.actions.length) msg = 'Zatiaľ tu nie sú žiadne akcie.';
      else if (q) msg = 'Nič sa nenašlo.';
      else if (state.sort === 'nophoto') msg = 'Všetky akcie majú fotku.';
      else msg = 'Nič tu nie je.';
      var box = h('div', { class: 'empty-box', style: 'grid-column:1/-1' }, msg);
      if (!state.actions.length) box.append(h('br'), h('button', { class: 'btn btn-primary', type: 'button', onclick: function () { openActionDialog(); } }, '+ Pridať prvú akciu'));
      el.replaceChildren(box);
      return;
    }
    el.replaceChildren.apply(el, list.map(card));
  }

  function card(s) {
    var a = s.a;
    var th = thumb(s, '');
    if (s.photos.length) th.addEventListener('click', function () { openDetail(a.id); });
    return h('article', { class: 'card' },
      th,
      h('div', { class: 'card-body' },
        h('div', { class: 'card-top' },
          h('div', { class: 'card-info' },
            h('button', { type: 'button', class: 'card-title', onclick: function () { openDetail(a.id); } }, a.title),
            h('div', { class: 'card-meta' }, a.date_label + ' · hlasovalo ' + s.count + '/' + NAMES.length)),
          scoreBadge(s.avg)),
        a.description ? h('button', { type: 'button', class: 'card-desc', onclick: function () { openDetail(a.id); } }, a.description) : null,
        votersRow(s),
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
    var th = thumb(s, 'sm');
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
    var overlay = h('div', { class: 'overlay' + (opts.cls ? ' ' + opts.cls : '') });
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
    var m = { close: close, body: body, titleEl: titleEl, overlay: overlay };
    build(body, m);
    return m;
  }

  // Prehliadač fotiek: šípky, klávesnica alebo potiahnutie prstom
  function openViewer(id, index) {
    var m, startX = null;
    function photos() { var s = stats.get(id); return s ? s.photos : []; }
    function go(step) { var n = photos().length; if (n > 1) { index = (index + step + n) % n; show(); } }
    function onKey(e) {
      if (topOverlay() !== m.overlay) return;
      if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1);
    }
    function show() {
      var list = photos(), n = list.length;
      if (!n) { m.close(); return; }
      index = Math.min(index, n - 1);
      var p = list[index];
      m.titleEl.textContent = stats.get(id).a.title;
      var img = h('img', { src: p.url, alt: 'Fotka ' + (index + 1) + ' z ' + n, draggable: 'false', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', function () { img.replaceWith(h('div', { class: 'thumb-broken' }, 'Obrázok sa nenačítal')); }, { once: true });
      var stage = h('div', { class: 'stage' }, img,
        n > 1 ? h('button', { type: 'button', class: 'nav prev', 'aria-label': 'Predchádzajúca fotka', onclick: function () { go(-1); } }, '‹') : null,
        n > 1 ? h('button', { type: 'button', class: 'nav next', 'aria-label': 'Ďalšia fotka', onclick: function () { go(1); } }, '›') : null);
      stage.addEventListener('pointerdown', function (e) { startX = e.clientX; });
      stage.addEventListener('pointerup', function (e) {
        var dx = startX === null ? 0 : e.clientX - startX; startX = null;
        if (Math.abs(dx) > 45) go(dx < 0 ? 1 : -1);
      });
      var foot = h('div', { class: 'viewer-foot' },
        h('span', {}, (index + 1) + '/' + n + (p.by ? ' · pridal(a) ' + p.by : '')),
        isAdmin() || (state.user && p.by === state.user)
          ? h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: function () { remove(p); } }, 'Odstrániť fotku') : null);
      m.body.replaceChildren(stage, foot);
      if (n > 1) new Image().src = list[(index + 1) % n].url; // ďalšia fotka sa načíta dopredu
    }
    function remove(p) {
      confirmDialog('Odstrániť fotku?', 'Fotka zmizne všetkým. Nedá sa to vrátiť.', 'Odstrániť').then(function (ok) {
        if (!ok) return;
        return api.deletePhoto(id, p).then(function () { toast('Fotka odstránená'); return refresh(); }).then(show);
      }).catch(function (ex) { toast(errMsg(ex), 'error'); });
    }
    m = openModal('', function () {}, { cls: 'viewer', onClose: function () { document.removeEventListener('keydown', onKey); } });
    document.addEventListener('keydown', onKey);
    show();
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
        }, avatar(n), h('span', {}, n));
      })));
      body.append(h('div', { class: 'actions-row' },
        state.user ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: function () { state.user = null; saveUser(null); state.pending = null; m.close(); render(); } }, 'Odhlásiť') : null,
        h('button', { class: 'btn', type: 'button', onclick: m.close }, state.user ? 'Zavrieť' : 'Len pozerám')));
    });
  }

  function openProfile() {
    var who = state.user;
    openModal('Tvoj profil', function (body, m) {
      var err = h('div', { class: 'form-error', role: 'alert' });
      function save(btn, label, work, msg) {
        err.textContent = ''; btn.disabled = true; btn.textContent = 'Ukladám…';
        work().then(function () { m.close(); toast(msg); return refresh(); })
          .catch(function (ex) { err.textContent = errMsg(ex); btn.disabled = false; btn.textContent = label; });
      }
      function pickFile(f) {
        if (!f) return;
        err.textContent = '';
        resizeImage(f, 1200, 0.92).then(loadImg).then(function (img) {
          var crop = avatarCropper(img);
          var ok = h('button', { class: 'btn btn-primary', type: 'button' }, 'Uložiť profilovku');
          ok.addEventListener('click', function () {
            save(ok, 'Uložiť profilovku', function () {
              return crop.toBlob().then(function (b) { return api.uploadPhoto(b); }).then(function (url) { return api.setAvatar(who, url); });
            }, 'Profilovka uložená');
          });
          body.replaceChildren(crop.el, err, h('div', { class: 'actions-row' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: home }, 'Späť'), ok));
        }).catch(function (e) { console.error(e); err.textContent = 'Túto fotku sa nepodarilo spracovať. Skús JPG alebo PNG.'; });
      }
      function home() {
        var has = !!safeUrl(state.profiles[who]);
        var fid = 'av-' + uid();
        var input = h('input', { type: 'file', accept: 'image/*', id: fid, class: 'sr-only' });
        input.addEventListener('change', function () { pickFile(input.files && input.files[0]); });
        var del = has ? h('button', { class: 'btn btn-ghost', type: 'button' }, 'Odstrániť fotku') : null;
        if (del) del.addEventListener('click', function () { save(del, 'Odstrániť fotku', function () { return api.setAvatar(who, null); }, 'Profilovka odstránená'); });
        err.textContent = '';
        body.replaceChildren(
          h('div', { class: 'profile' }, avatar(who, 'xl'), h('div', { class: 'profile-name' }, who)),
          err,
          h('div', { class: 'profile-actions' }, input,
            h('label', { class: 'btn btn-primary', for: fid }, has ? 'Zmeniť profilovku' : 'Pridať profilovku'), del,
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: function () { m.close(); openNamePicker(); } }, 'Nie som ' + who)));
      }
      home();
    });
  }

  function field(label, input) {
    var id = input.id || ('f' + uid());
    input.id = id;
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  }

  var MAX_PHOTOS = 10; // naraz
  function photoPicker() {
    var mode = 'file', files = [], urls = [];
    var segFile = h('button', { type: 'button', 'aria-pressed': 'true' }, 'Nahrať fotky');
    var segUrl = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Vložiť odkaz');
    var fid = 'pp-' + uid();
    var fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, id: fid, class: 'sr-only' });
    var dropMain = h('span', { class: 'pp-drop-main' }, 'Vybrať fotky');
    var drop = h('label', { class: 'pp-drop', for: fid }, dropMain, h('span', { class: 'pp-drop-sub' }, 'jednu alebo viac naraz · automaticky sa zmenšia'));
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
    function setFiles(list) {
      files = Array.from(list || []);
      urls.forEach(function (u) { URL.revokeObjectURL(u); });
      urls = files.slice(0, MAX_PHOTOS).map(function (f) { return URL.createObjectURL(f); });
      dropMain.textContent = !files.length ? 'Vybrať fotky' : (files.length === 1 ? files[0].name : plPhotos(files.length));
      showPreview();
    }
    function showPreview() {
      var u = urlInput.value.trim();
      var srcs = mode === 'file' ? urls : (/^https:\/\/\S+$/i.test(u) ? [u] : []);
      preview.className = 'pp-preview' + (srcs.length > 1 ? ' many' : '');
      preview.hidden = !srcs.length;
      preview.replaceChildren.apply(preview, srcs.map(function (src) {
        var img = h('img', { src: src, alt: 'Náhľad', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', function () {
          img.replaceWith(h('div', { class: 'pp-bad' }, mode === 'url' ? 'Z tohto odkazu sa obrázok nenačítal.' : 'Túto fotku prehliadač nevie zobraziť – skús JPG alebo PNG.'));
        });
        return img;
      }));
    }
    segFile.addEventListener('click', function () { setMode('file'); });
    segUrl.addEventListener('click', function () { setMode('url'); });
    fileInput.addEventListener('change', function () { setFiles(fileInput.files); });
    urlInput.addEventListener('input', debounce(showPreview, 350));
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) setFiles(e.dataTransfer.files);
    });

    function uploadOne(file) {
      // malá verzia do koláže, veľká na prezeranie
      return Promise.all([resizeImage(file, 1600, 0.82), resizeImage(file, 640, 0.78)]).catch(function () {
        throw new UserError('Fotku „' + file.name + '“ sa nepodarilo spracovať. Skús JPG alebo PNG.');
      }).then(function (b) {
        return Promise.all([api.uploadPhoto(b[0]), api.uploadPhoto(b[1])]).catch(function (e) {
          console.error(e); throw new UserError('Fotku sa nepodarilo nahrať. Skús to znova.');
        });
      }).then(function (u) { return { url: u[0], thumb: u[1] }; });
    }

    return {
      el: el,
      setDisabled: function (d) { el.classList.toggle('disabled', d); },
      validate: function () {
        if (mode === 'file') {
          if (!files.length) return 'Vyber aspoň jednu fotku.';
          if (files.length > MAX_PHOTOS) return 'Naraz sa dá pridať najviac ' + MAX_PHOTOS + ' fotiek.';
          if (files.some(function (f) { return f.type && !/^image\//.test(f.type); })) return 'Vybraný súbor nie je obrázok.';
          return null;
        }
        var u = urlInput.value.trim();
        if (!u) return 'Vlož odkaz na obrázok.';
        if (!/^https:\/\/\S+$/i.test(u)) return 'Odkaz musí začínať https://';
        return null;
      },
      // nahráva po jednej, aby to zvládol aj slabší mobil; onStep(koľká, z koľkých)
      upload: function (onStep) {
        if (mode === 'url') return Promise.resolve([{ url: urlInput.value.trim(), thumb: null }]);
        var out = [];
        return files.reduce(function (prev, f, i) {
          return prev.then(function () { onStep(i + 1, files.length); return uploadOne(f); }).then(function (r) { out.push(r); });
        }, Promise.resolve()).then(function () { return out; });
      }
    };
  }
  function uploadLabel(btn) { return function (i, n) { btn.textContent = n > 1 ? 'Nahrávam ' + i + '/' + n + '…' : 'Nahrávam…'; }; }

  // Bez id pridáva novú akciu, s id upravuje existujúcu (fotka sa mení zvlášť)
  function openActionDialog(id, toPeople) {
    if (!state.user) { openNamePicker(function () { openActionDialog(id, toPeople); }); return; }
    var s = id ? stats.get(id) : null;
    if (id && !s) return;
    var a = s ? s.a : {}, before = s ? s.people.slice() : [];
    openModal(s ? 'Upraviť akciu' : 'Nová akcia', function (body, m) {
      var title = h('input', { class: 'input', maxlength: '80', autocomplete: 'off', placeholder: 'napr. Silvester na chate' });
      var date = h('input', { class: 'input', maxlength: '30', autocomplete: 'off', placeholder: 'napr. 12. 7. 2018, Leto 2024 alebo 2019' });
      var desc = h('textarea', { class: 'input', maxlength: '1000', rows: '3', placeholder: 'Kde to bolo, čo sa stalo, fun fact…' });
      var guests = h('input', { class: 'input', maxlength: '300', autocomplete: 'off', placeholder: 'mená oddeľ čiarkou' });
      title.value = a.title || ''; date.value = a.date_label || ''; desc.value = a.description || ''; guests.value = a.guests || '';
      var pick = peoplePicker(before);
      var pp = s ? null : photoPicker();
      var noPhoto = h('input', { type: 'checkbox' });
      noPhoto.addEventListener('change', function () { pp.setDisabled(noPhoto.checked); });
      var err = h('div', { class: 'form-error', role: 'alert' });
      var okLabel = s ? 'Uložiť zmeny' : 'Pridať akciu';
      var submit = h('button', { class: 'btn btn-primary', type: 'submit' }, okLabel);
      var people = h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Kto tam bol (nepovinné)'), pick.el);
      var form = h('form', { class: 'form', novalidate: true },
        field('Názov akcie', title),
        field('Dátum (stačí aj rok)', date),
        field('Popisok (nepovinné)', desc),
        s ? null : h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Fotky'), pp.el),
        s ? null : h('label', { class: 'check' }, noPhoto, h('span', {}, 'Nemám fotku, nech ju doplní niekto iný')),
        people,
        field('Kto ešte (mimo Bidacs)', guests),
        err,
        h('div', { class: 'actions-row' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: m.close }, 'Zrušiť'), submit));

      function fail(msg, el) { err.textContent = msg; if (el) el.focus(); }
      form.addEventListener('submit', function (e) {
        e.preventDefault(); err.textContent = '';
        var row = { title: title.value.trim(), date_label: date.value.trim(), description: desc.value.trim() || null, guests: guestList(guests.value).join(', ') || null };
        if (!row.title) return fail('Vyplň názov akcie.', title);
        if (eventTime(row.date_label) === null && !(s && row.date_label === a.date_label)) return fail('Do dátumu napíš aspoň rok, napr. 2018 alebo Leto 2018.', date);
        if (!s && !noPhoto.checked) { var pe = pp.validate(); if (pe) return fail(pe); }
        submit.disabled = true; submit.textContent = 'Ukladám…';
        var now = pick.get();
        var add = now.filter(function (n) { return before.indexOf(n) < 0; }), remove = before.filter(function (n) { return now.indexOf(n) < 0; });
        var work;
        if (s) {
          // posielame len to, čo sa naozaj zmenilo, aby sme neprepísali úpravu niekoho iného
          var patch = {};
          Object.keys(row).forEach(function (k) { if (row[k] !== (a[k] || null)) patch[k] = row[k]; });
          work = (Object.keys(patch).length ? api.updateAction(id, patch) : Promise.resolve()).then(function () { return api.setAttendees(id, add, remove); });
        } else {
          var who = state.user, newId = uid();
          work = (noPhoto.checked ? Promise.resolve([]) : pp.upload(uploadLabel(submit)))
            .then(function (list) {
              return api.addAction(Object.assign({ id: newId, added_by: who }, row)).then(function () {
                return list.length ? api.addPhotos(newId, list, who).catch(function (e) {
                  console.error(e); toast('Akcia je pridaná, ale fotky sa nepodarilo uložiť.', 'error');
                }) : null;
              });
            })
            .then(function () {
              // akcia už je uložená – chyba pri fotkách či ľuďoch ju nesmie pridať druhýkrát
              return api.setAttendees(newId, add, []).catch(function (e) {
                console.error(e); toast('Akcia je pridaná, ale ľudí sa nepodarilo označiť.', 'error');
              });
            });
        }
        work.then(function () { m.close(); toast(s ? 'Zmeny uložené' : 'Akcia pridaná'); return refresh(); })
          .catch(function (ex) { fail(errMsg(ex)); submit.disabled = false; submit.textContent = okLabel; });
      });
      body.append(form);
      if (toPeople) setTimeout(function () { people.scrollIntoView({ block: 'center' }); }, 60);
      else if (!s) setTimeout(function () { title.focus(); }, 60);
    });
  }

  function openPhotoDialog(id) {
    var s = stats.get(id); if (!s) return;
    var a = s.a;
    openModal(s.photos.length ? 'Pridať ďalšie fotky' : 'Doplniť fotky', function (body, m) {
      var pp = photoPicker();
      var err = h('div', { class: 'form-error', role: 'alert' });
      var save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Uložiť');
      save.addEventListener('click', function () {
        err.textContent = '';
        var pe = pp.validate(); if (pe) { err.textContent = pe; return; }
        save.disabled = true; save.textContent = 'Nahrávam…';
        pp.upload(uploadLabel(save))
          .then(function (list) { return api.addPhotos(id, list, state.user).then(function () { return list.length; }); })
          .then(function (n) { m.close(); toast(n === 1 ? 'Fotka pridaná' : 'Pridané: ' + plPhotos(n)); return refresh(); })
          .catch(function (ex) { err.textContent = errMsg(ex); save.disabled = false; save.textContent = 'Uložiť'; });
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
    var voters = h('div', { class: 'voters' }, order.map(function (n) {
      var v = byVoter[n];
      return face(n, v ? v.score : null, 'lg' + (v ? '' : ' none') + (n === state.user ? ' me' : ''));
    }));

    var actions = h('div', { class: 'detail-actions' });
    var left = h('div', { class: 'actions-row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: function () { requireUser(function () { openActionDialog(a.id); }); } }, 'Upraviť akciu'));
    left.append(h('button', {
      class: 'btn btn-sm' + (s.photos.length ? '' : ' btn-primary'), type: 'button',
      onclick: function () { requireUser(function () { openPhotoDialog(a.id); }); }
    }, s.photos.length ? 'Pridať fotky' : 'Doplniť fotky'));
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

    m.body.replaceChildren();
    append(m.body, [
      h('div', { class: 'detail-photo' }, thumb(s, '', function (i) { openViewer(a.id, i); })),
      h('div', { class: 'detail-head' },
        h('div', {},
          h('div', { class: 'detail-date' }, a.date_label),
          h('div', { class: 'detail-sub' }, 'Pridal(a): ' + (a.added_by || '—') + (s.photos.length ? ' · ' + plPhotos(s.photos.length) : '') + ' · ' + plVotes(s.count))),
        scoreBadge(s.avg, 'lg')),
      a.description ? h('p', { class: 'detail-desc' }, a.description) : h('button', {
        type: 'button', class: 'people-empty', onclick: function () { requireUser(function () { openActionDialog(a.id); }); }
      }, '+ Pridať popisok alebo spomienku'),
      voteWidget(s),
      h('h4', { class: 'sub-h' }, 'Kto tam bol'),
      peopleRow(s),
      s.guests.length ? h('div', { class: 'guests' }, s.guests.map(function (g) { return h('span', { class: 'guest' }, g); })) : null,
      h('h4', { class: 'sub-h' }, 'Kto ako hodnotil · ' + s.count + '/' + NAMES.length),
      voters,
      actions]);
  }

  // ---------------------------------------------------------------------------
  // Akcie
  // ---------------------------------------------------------------------------
  function submitVote(id, score) {
    if (!state.user) { openNamePicker(); return; }
    state.busy = true; render();
    withTimeout(api.vote(id, state.user, score), 15000)
      .then(function () { state.pending = null; toast('Hlas uložený: ' + score + '/10'); return refresh(); })
      .catch(function (ex) { toast(errMsg(ex), 'error'); state.pending = null; return refresh(); })
      .then(function () { state.busy = false; render(); });
  }

  var refreshing = null, again = false, offline = false, retry = null;
  function refresh() {
    if (refreshing) { again = true; return refreshing; }
    clearTimeout(retry);
    refreshing = withTimeout(api.load(), 12000)
      .then(function (d) { state.actions = d.actions || []; state.votes = d.votes || []; state.error = null; offline = false;
        state.attendees = d.attendees || []; state.photos = d.photos || []; state.profiles = {};
        (d.profiles || []).forEach(function (p) { state.profiles[p.name] = p.avatar_url; });
      })
      .catch(function (e) {
        if (e instanceof LockedError) { relock(); return; }
        console.error(e);
        if (!state.actions.length) state.error = 'Nepodarilo sa načítať dáta. Skontroluj pripojenie, skúšam to znova…';
        else if (!offline) toast('Spojenie vypadlo, skúšam znova…', 'error');
        offline = true;
        retry = setTimeout(function () { if (!document.hidden) refresh(); }, 5000);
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
  // Svetlý / tmavý režim (predvolený je tmavý, voľba sa pamätá v prehliadači)
  // ---------------------------------------------------------------------------
  function isLight() { return document.documentElement.getAttribute('data-theme') === 'light'; }
  function applyTheme(light) {
    if (light) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', light ? '#ffffff' : '#0d0e11');
    var btn = document.getElementById('theme-btn'), label = light ? 'Zapnúť tmavý režim' : 'Zapnúť svetlý režim';
    btn.setAttribute('aria-label', label); btn.title = label;
  }
  function toggleTheme() {
    var light = !isLight();
    applyTheme(light);
    try { localStorage.setItem('dibacs-theme', light ? 'light' : 'dark'); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Heslo na celú stránku. Stráži ho databáza, toto je len vstupná obrazovka.
  // ---------------------------------------------------------------------------
  function makeKey(password) {
    // medzery a veľké písmená neriešime, mobil rád začne veľkým
    var data = new TextEncoder().encode('dibacs:' + password.trim().toLowerCase());
    return crypto.subtle.digest('SHA-256', data).then(function (buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  function relock() { // uložené heslo už neplatí
    try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
    location.reload();
  }
  function showGate() {
    document.documentElement.classList.add('locked');
    var form = document.getElementById('gate-form'), input = document.getElementById('gate-pass');
    var err = document.getElementById('gate-error'), btn = document.getElementById('gate-btn');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (btn.disabled) return;
      err.textContent = '';
      if (!input.value.trim()) { input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Overujem…';
      withTimeout(makeKey(input.value).then(function (k) { siteKey = k; return api.check(); }), 15000)
        .then(function (ok) {
          if (ok !== true) throw new UserError('Nesprávne heslo.');
          try { localStorage.setItem(LS_KEY, siteKey); } catch (e) { /* ignore */ }
          input.value = '';
          document.documentElement.classList.remove('locked');
          start();
        })
        .catch(function (ex) { siteKey = null; err.textContent = errMsg(ex); input.select(); })
        .then(function () { btn.disabled = false; btn.textContent = 'Vstúpiť'; });
    });
    input.focus();
  }

  // ---------------------------------------------------------------------------
  // Štart
  // ---------------------------------------------------------------------------
  function init() {
    applyTheme(isLight());
    document.getElementById('theme-btn').addEventListener('click', toggleTheme);
    document.getElementById('user-chip').addEventListener('click', function () { if (state.user) openProfile(); else openNamePicker(); });
    document.getElementById('add-btn').addEventListener('click', function () { openActionDialog(); });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { state.tab = t.dataset.tab; render(); window.scrollTo({ top: 0 }); });
    });
    document.querySelectorAll('#sort button').forEach(function (b) {
      b.addEventListener('click', function () { state.sort = b.dataset.sort; render(); });
    });
    document.getElementById('search').addEventListener('input', debounce(function (e) { state.query = e.target.value; render(); }, 120));

    try {
      api = supabaseBackend();
    } catch (e) {
      state.loading = false; state.error = errMsg(e); render(); document.documentElement.classList.remove('locked'); return;
    }
    if (siteKey) start(); else showGate();
  }

  // spustí sa až so správnym heslom
  function start() {
    document.title = 'Top Tier List – Dibacs 2027';
    if (/[?&]egg\b/.test(location.search)) showEgg();
    scheduleEgg(25, 70);
    render();
    refresh();
    api.subscribe(debounce(refresh, 250));
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { syncClock(); refresh(); } });
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', function (e) { if (e.persisted) refresh(); });
    setInterval(function () { if (!document.hidden && !state.pending) render(); }, 60000);
    syncClock();
    setInterval(tickGrace, 1000);
    if (!state.user) openNamePicker();
  }

  init();
})();
