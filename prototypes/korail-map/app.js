/* Korail Talk redesign — map search prototype
   Flow (from the Figma prototype, Screens · Final Flow):
   01-01 Home → tap station → 02-01 location consent → 02-02 locating (≥800ms) → 02-03 my location
   → tap search → 02-04 station sheet → search a place → 02-05 results → 02-06 place on map
   → after 1s → 02-07 nearby stations → tap a station → 02-08 → back to Home with the station set.
   Map: Leaflet + MapLibre vector tiles from OpenFreeMap, restyled in the Korail palette (data/map-style.json). Place search: Nominatim (search on submit only,
   as its usage policy asks). Stations: Korail-operated stations exported from OpenStreetMap (data/stations.js). */
(() => {
  'use strict';

  const STATIONS = (window.KR_STATIONS || []).map((s) => ({ ...s, key: String(s.id) }));
  const byEn = new Map(STATIONS.map((s) => [s.en.toLowerCase(), s]));
  const byKey = new Map(STATIONS.map((s) => [s.key, s]));
  const SEOUL = byEn.get('seoul') || { lat: 37.5546, lon: 126.9708 };

  // Hubs shown under MAJOR, and KTX lines under RAILWAY LINE (station order along each line).
  const MAJOR = ['Seoul', 'Yongsan', 'Cheongnyangni', 'Suwon', 'Gwangmyeong', 'Cheonan-Asan', 'Osong', 'Daejeon', 'Dongdaegu', 'Ulsan', 'Busan', 'Iksan', 'Jeonju', 'Gwangju Songjeong', 'Mokpo', 'Yeosu Expo', 'Gangneung', 'Pohang', 'Gyeongju'];
  const LINES = [
    { name: 'Gyeongbu Line (KTX)', stations: ['Seoul', 'Gwangmyeong', 'Cheonan-Asan', 'Osong', 'Daejeon', 'Gimcheon(Gumi)', 'Dongdaegu', 'Gyeongju', 'Ulsan', 'Busan'] },
    { name: 'Honam Line (KTX)', stations: ['Yongsan', 'Gwangmyeong', 'Cheonan-Asan', 'Osong', 'Gongju', 'Iksan', 'Jeongeup', 'Gwangju Songjeong', 'Naju', 'Mokpo'] },
    { name: 'Gangneung Line (KTX)', stations: ['Seoul', 'Cheongnyangni', 'Sangbong', 'Yangpyeong', 'Manjong', 'Hoengseong', 'Dunnae', 'Pyeongchang', 'Jinbu (Odaesan)', 'Gangneung'] },
    { name: 'Jeolla Line (KTX)', stations: ['Yongsan', 'Iksan', 'Jeonju', 'Namwon', 'Gokseong', 'Guryegu', 'Suncheon', 'Yeocheon', 'Yeosu Expo'] },
  ];

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const device = $('#device');
  const home = $('#screen-home');
  const mapScreen = $('#screen-map');
  const sheet = $('#sheet');
  const list = $('#list');
  const input = $('#search-input');
  const toastEl = $('#toast');
  const card = $('#station-card');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  device.appendChild(toastEl); // one toast for both screens
  if (getComputedStyle($('.status-bar')).display !== 'none') device.classList.add('is-framed');
  // Desktop: scale the 393×852 phone frame down so it always fits the window.
  function fitDevice() {
    if (!device.classList.contains('is-framed')) return;
    const k = Math.min(1, (innerHeight - 56) / 872, (innerWidth - 24) / 413);
    device.style.transform = k < 1 ? `scale(${k.toFixed(3)})` : '';
    device.style.margin = k < 1 ? `${(-852 * (1 - k) / 2).toFixed(1)}px 0` : '';
  }
  fitDevice(); addEventListener('resize', fitDevice);

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)) || []; } catch (_) { return []; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };

  const state = {
    target: 'from', from: null, to: null,
    consent: null,          // null = not asked yet, 'granted' | 'denied' | 'skipped'
    me: null,               // {lat, lon} after location is allowed
    tab: 'nearby',
    mode: 'stations',       // 'stations' | 'places' | 'result'
    place: null,            // place picked from search
    picked: null,           // station shown in the card
  };

  // ---------- helpers ----------
  const R = 6371e3, rad = (d) => d * Math.PI / 180;
  function dist(a, b) {
    const dφ = rad(b.lat - a.lat), dλ = rad(b.lon - a.lon);
    const h = Math.sin(dφ / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dλ / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function fmt(m) {
    if (m < 1000) return `${Math.round(m)}m`;
    const km = m / 1000;
    return km < 10 ? `${km.toFixed(1)}km` : `${Math.round(km)}km`;
  }
  const nearest = (p, n) => STATIONS.map((s) => ({ s, d: dist(p, s) })).sort((a, b) => a.d - b.d).slice(0, n);
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wait = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
  const stationLabel = (s) => `${s.en} Station`;

  let toastTimer;
  function toast(msg, ms = 2600) {
    toastEl.textContent = msg; toastEl.classList.add('is-on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), ms);
  }

  // ---------- Home ----------
  function renderHome() {
    for (const k of ['from', 'to']) {
      const btn = $(`#btn-${k}`), txt = $('.station-name__text', btn), s = state[k];
      txt.textContent = s ? s.en.replace(/\s*\(.*\)\s*$/, '') : txt.dataset.placeholder;
      btn.title = s ? stationLabel(s) : '';
      btn.classList.toggle('is-set', !!s);
      btn.setAttribute('aria-label', `${k === 'from' ? 'Departure' : 'Arrival'}: ${s ? stationLabel(s) : 'not set'}`);
    }
  }
  $$('.station-name').forEach((b) => b.addEventListener('click', () => openMap(b.dataset.target)));
  $('#btn-swap').addEventListener('click', (e) => {
    [state.from, state.to] = [state.to, state.from];
    e.currentTarget.classList.toggle('is-spun');
    renderHome();
  });
  $('#btn-find').addEventListener('click', () => {
    if (!state.from || !state.to) toast('Choose a departure and an arrival station first.');
    else toast(`${state.from.en} → ${state.to.en}: train search is the next step of this prototype.`, 3200);
  });

  // ---------- Map ----------
  let map, stationLayer, resultLayer, placeMarker, meMarker, focusMarker;

  function markIcon(kind, label) {
    const red = kind === 'red', small = kind === 'small';
    const img = red ? 'train-white-lg.svg' : 'train-white.svg';
    const size = red ? 48 : small ? 32 : 48;
    return L.divIcon({
      className: 'mark-icon',
      html: `<span class="mark${red ? ' mark--red' : ''}${small ? ' mark--small' : ''}">${label ? `<span class="mark__label">${esc(label)}</span>` : ''}<img src="assets/icons/${img}" alt=""></span>`,
      iconSize: [size, size], iconAnchor: [size / 2, size / 2],
    });
  }

  function initMap() {
    if (map) return;
    map = L.map('map', { zoomControl: false, attributionControl: true, minZoom: 6, maxZoom: 18, maxBounds: [[32.5, 123.5], [39.2, 132.5]] })
      .setView([SEOUL.lat, SEOUL.lon], 15);
    const attribution = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    if (L.maplibreGL && window.maplibregl) {
      // Vector base map restyled in the Korail palette (data/map-style.json)
      L.maplibreGL({ style: 'data/map-style.json', attribution }).addTo(map);
    } else {
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
    }
    map.attributionControl.setPrefix(false);
    stationLayer = L.layerGroup().addTo(map);
    resultLayer = L.layerGroup().addTo(map);
    for (const s of STATIONS) {
      L.marker([s.lat, s.lon], { icon: markIcon('small'), title: stationLabel(s), keyboard: true, riseOnHover: true })
        .on('click', () => openCard(s)).addTo(stationLayer);
    }
    const syncSmall = () => { const z = map.getZoom(); stationLayer.eachLayer((m) => { const el = m.getElement(); if (el) el.style.display = z >= 10 ? '' : 'none'; }); };
    map.on('zoomend', syncSmall); syncSmall();
    map.on('click', () => closeCard());
    map.on('moveend', () => { if (state.mode === 'stations' && state.tab === 'nearby') renderList(); });
  }

  function focusStation(s) {
    if (focusMarker) focusMarker.remove();
    focusMarker = L.marker([s.lat, s.lon], { icon: markIcon('black', stationLabel(s)), zIndexOffset: 500, title: stationLabel(s) })
      .on('click', () => openCard(s)).addTo(map);
  }

  // ---------- Screen changes (Figma transitions in styles.css) ----------
  function openMap(target) {
    state.target = target;
    home.setAttribute('aria-hidden', 'true');
    mapScreen.removeAttribute('aria-hidden');
    mapScreen.classList.remove('is-leaving');
    mapScreen.classList.add('is-active');
    device.classList.add('is-map');
    initMap();
    setTimeout(() => map.invalidateSize(), 320);
    resetToStations();
    $('#sc-select').textContent = target === 'from' ? 'Set as Departure' : 'Set as Arrival';
    if (state.consent === null) showConsent();
    else { setSheet('collapsed'); centerDefault(false); }
  }

  function closeMap() {
    closeCard();
    mapScreen.classList.add('is-leaving');
    mapScreen.classList.remove('is-active');
    device.classList.remove('is-map');
    mapScreen.setAttribute('aria-hidden', 'true');
    home.removeAttribute('aria-hidden');
    input.blur();
    setTimeout(() => mapScreen.classList.remove('is-leaving'), 260);
  }
  $('#btn-back').addEventListener('click', closeMap);

  function choose(s) {
    const other = state.target === 'from' ? state.to : state.from;
    if (other && other.key === s.key) { toast('Departure and arrival can’t be the same station.'); return; }
    state[state.target] = s;
    const recent = [s.key, ...store.get('kt-recent').filter((k) => k !== s.key)].slice(0, 8);
    store.set('kt-recent', recent);
    closeMap();
    renderHome();
    const btn = $(`#btn-${state.target}`);
    btn.classList.remove('is-pop'); void btn.offsetWidth; btn.classList.add('is-pop');
  }

  // ---------- 02-01 consent → 02-02 locating → 02-03 ----------
  function showConsent() {
    const c = $('#consent');
    c.hidden = false; c.classList.remove('is-out');
    setSheet('collapsed');
    $('#btn-allow').focus({ preventScroll: true });
  }
  async function hideConsent() {
    const c = $('#consent');
    c.classList.add('is-out'); // Dissolve · 300ms ease-out
    await wait(300);
    c.hidden = true;
  }
  $('#btn-allow').addEventListener('click', async () => {
    await hideConsent();
    const dim = $('#loading-dim');
    dim.hidden = false; dim.classList.remove('is-out');
    toast('Finding your location…', 8000);
    const [pos] = await Promise.all([locate(), wait(800)]); // AFTER_DELAY 800ms
    dim.classList.add('is-out'); // Smart animate · 350ms ease-in-out
    setTimeout(() => { dim.hidden = true; }, 360);
    applyLocation(pos, true);
  });
  $('#btn-notnow').addEventListener('click', async () => {
    state.consent = 'skipped';
    await hideConsent();
    centerDefault(true);
    toast('Showing stations around Seoul Station. Search a place to find others.');
  });

  function locate() {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) return resolve({ error: 'unsupported' });
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
        (e) => resolve({ error: e.code === 1 ? 'denied' : 'unavailable' }),
        { enableHighAccuracy: false, timeout: 9000, maximumAge: 60000 },
      );
    });
  }

  function applyLocation(pos, first) {
    if (pos.error) {
      state.consent = pos.error === 'denied' ? 'denied' : state.consent || 'skipped';
      centerDefault(true);
      toast(pos.error === 'denied' ? 'Location is blocked in your browser — showing Seoul Station instead.' : 'Couldn’t get your location — showing Seoul Station instead.', 3400);
      return;
    }
    state.consent = 'granted';
    const near = nearest(pos, 1)[0];
    if (!near || near.d > 60000) { // outside Korea: keep the demo useful
      state.me = null;
      centerDefault(true);
      toast('You seem to be outside Korea — showing Seoul Station instead.', 3400);
      return;
    }
    state.me = pos;
    if (meMarker) meMarker.remove();
    meMarker = L.marker([pos.lat, pos.lon], { icon: L.divIcon({ className: 'mark-icon', html: '<span class="me-dot"></span>', iconSize: [18, 18], iconAnchor: [9, 9] }), title: 'You are here', zIndexOffset: 400 }).addTo(map);
    focusStation(near.s);
    map.flyToBounds(L.latLngBounds([[pos.lat, pos.lon], [near.s.lat, near.s.lon]]).pad(0.6), sheetPadding({ maxZoom: 16, duration: first ? 0.35 : 0.6 }));
    toast(`Nearest station: ${stationLabel(near.s)} · ${fmt(near.d)}`);
    state.tab = 'nearby'; syncTabs(); renderList();
  }

  function centerDefault(animate) {
    const ref = state.me || SEOUL;
    if (!state.me) focusStation(byEn.get('seoul') || nearest(SEOUL, 1)[0].s);
    if (animate) map.flyTo([ref.lat, ref.lon], 15, { duration: 0.35 }); else map.setView([ref.lat, ref.lon], 15);
    renderList();
  }

  $('#btn-my-location').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.classList.add('is-busy');
    const pos = await locate();
    b.classList.remove('is-busy');
    applyLocation(pos, false);
  });

  // ---------- Sheet ----------
  function sheetHeight(mode) {
    const avail = mapScreen.clientHeight - 98;
    if (mode === 'expanded') return Math.min(Math.max(avail - 150, 300), 470);
    if (mode === 'result') return 118;
    return 152;
  }
  function setSheet(mode) {
    sheet.classList.toggle('is-collapsed', mode !== 'expanded');
    sheet.dataset.mode = mode;
    const safe = device.classList.contains('is-framed') ? 0 : parseFloat(getComputedStyle(sheet).paddingBottom) || 0;
    mapScreen.style.setProperty('--sheet-h', `${sheetHeight(mode) + safe}px`);
    $('#btn-my-location').hidden = mode === 'result';
    $('.sheet__divider').hidden = mode === 'result';
    list.hidden = mode === 'result';
    $('#sheet-handle').setAttribute('aria-expanded', String(mode === 'expanded'));
  }
  function sheetPadding(opts = {}) {
    const h = sheetHeight(sheet.dataset.mode || 'collapsed');
    return { paddingTopLeft: [56, 64], paddingBottomRight: [56, h + 56], ...opts };
  }
  $('#sheet-handle').addEventListener('click', () => setSheet(sheet.dataset.mode === 'expanded' ? 'collapsed' : 'expanded'));
  $('#btn-map-only').addEventListener('click', () => { input.blur(); setSheet(state.mode === 'result' ? 'result' : 'collapsed'); });
  input.addEventListener('focus', () => { closeCard(); setSheet('expanded'); }); // 02-03 → 02-04 · smart animate 350ms
  input.addEventListener('input', () => { if (!input.value.trim() && state.mode !== 'stations') resetToStations(true); });

  // simple drag on the handle
  (() => {
    const h = $('#sheet-handle'); let y0 = null;
    h.addEventListener('pointerdown', (e) => { y0 = e.clientY; h.setPointerCapture(e.pointerId); });
    h.addEventListener('pointerup', (e) => {
      if (y0 === null) return; const dy = e.clientY - y0; y0 = null;
      if (Math.abs(dy) < 20) return;
      setSheet(dy < 0 ? 'expanded' : (state.mode === 'result' ? 'result' : 'collapsed'));
    });
  })();

  // ---------- Tabs + lists ----------
  function syncTabs() {
    $$('.tag').forEach((t) => { const on = t.dataset.tab === state.tab; t.classList.toggle('is-active', on); t.setAttribute('aria-selected', String(on)); });
  }
  $$('.tag').forEach((t) => t.addEventListener('click', () => {
    state.tab = t.dataset.tab; syncTabs();
    if (state.mode !== 'stations') resetToStations(true);
    setSheet('expanded'); renderList();
  }));

  function refPoint() {
    if (state.me) return { p: state.me, from: 'you' };
    if (map) { const c = map.getCenter(); return { p: { lat: c.lat, lon: c.lng }, from: 'map' }; }
    return { p: SEOUL, from: 'map' };
  }

  function stationRow(s, d) {
    return `<li><button class="row" type="button" data-key="${s.key}">
      <span class="row__main"><img class="row__pin" src="assets/icons/map-pin.svg" alt="" width="24" height="24">
        <span class="row__text"><span class="row__title">${esc(stationLabel(s))}</span><span class="row__sub">${esc(s.region || s.ko)}</span></span></span>
      ${d != null ? `<span class="row__dist">${fmt(d)}</span>` : ''}</button></li>`;
  }

  function renderList() {
    if (state.mode !== 'stations') return;
    const { p } = refPoint();
    let html = '';
    if (state.tab === 'nearby') {
      html = nearest(p, 20).map(({ s, d }) => stationRow(s, d)).join('');
    } else if (state.tab === 'recent' || state.tab === 'favorite') {
      const keys = store.get(state.tab === 'recent' ? 'kt-recent' : 'kt-fav');
      const items = keys.map((k) => byKey.get(k)).filter(Boolean);
      html = items.length ? items.map((s) => stationRow(s, dist(p, s))).join('')
        : `<li class="list__empty">${state.tab === 'recent' ? 'Stations you choose will show up here.' : 'Tap the star on a station to keep it here.'}</li>`;
    } else if (state.tab === 'major') {
      html = MAJOR.map((n) => byEn.get(n.toLowerCase())).filter(Boolean).map((s) => stationRow(s, dist(p, s))).join('');
    } else if (state.tab === 'line') {
      html = LINES.map((l) => {
        const rows = l.stations.map((n) => byEn.get(n.toLowerCase())).filter(Boolean).map((s) => stationRow(s, dist(p, s))).join('');
        return rows ? `<li class="list__group">${esc(l.name)}</li>${rows}` : '';
      }).join('');
    }
    list.innerHTML = html;
  }

  list.addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    if (row.dataset.key) choose(byKey.get(row.dataset.key)); // 02-04 → 01 · move out 250ms
    else if (row.dataset.place != null) showPlace(lastPlaces[Number(row.dataset.place)]);
  });

  function resetToStations(keepSheet) {
    state.mode = 'stations'; state.place = null;
    if (resultLayer) resultLayer.clearLayers();
    if (placeMarker) { placeMarker.remove(); placeMarker = null; }
    if (!keepSheet) { input.value = ''; state.tab = 'nearby'; syncTabs(); }
    renderList();
  }

  // ---------- Search (02-05) ----------
  let lastPlaces = [], searchSeq = 0;
  $('#search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (q.length < 2) { toast('Type at least 2 letters.'); return; }
    const seq = ++searchSeq;
    state.mode = 'places'; closeCard(); setSheet('expanded');
    const ql = q.toLowerCase().replace(/\s*station$/, '');
    const stationHits = STATIONS.filter((s) => s.en.toLowerCase().includes(ql) || s.ko.includes(q.replace(/역$/, ''))).slice(0, 4);
    const { p } = refPoint();
    const stationHtml = stationHits.length ? `<li class="list__group">Stations</li>${stationHits.map((s) => stationRow(s, dist(p, s))).join('')}` : '';
    list.innerHTML = `${stationHtml}<li class="list__group">Places</li><li class="list__empty">Searching…</li>`;
    try {
      const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', countrycodes: 'kr', 'accept-language': 'en', limit: '6', addressdetails: '1' })}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      if (seq !== searchSeq) return;
      lastPlaces = data.map((r) => {
        const parts = r.display_name.split(', ').filter((x) => x !== 'South Korea' && !/^\d{5}$/.test(x));
        return { name: r.name || parts[0], sub: parts.slice(1).join(', '), lat: +r.lat, lon: +r.lon };
      });
      const placeHtml = lastPlaces.length
        ? lastPlaces.map((pl, i) => `<li><button class="row row--place" type="button" data-place="${i}">
            <span class="row__main"><img class="row__pin" src="assets/icons/map-pin.svg" alt="" width="24" height="24">
            <span class="row__text"><span class="row__title">${esc(pl.name)}</span><span class="row__sub">${esc(pl.sub)}</span></span></span></button></li>`).join('')
        : `<li class="list__empty">No places found for <b>${esc(q)}</b>. Try an English name such as “Haeundae Beach”.</li>`;
      list.innerHTML = `${stationHtml}<li class="list__group">Places</li>${placeHtml}`;
    } catch (_) {
      if (seq !== searchSeq) return;
      list.innerHTML = `${stationHtml}<li class="list__group">Places</li><li class="list__empty">The place search isn’t answering right now. Check your connection and try again.</li>`;
    }
  });

  // ---------- 02-06 place on map → 02-07 nearby stations ----------
  async function showPlace(pl) {
    if (!pl) return;
    state.mode = 'result'; state.place = pl;
    input.value = pl.name; input.blur();
    setSheet('result');
    resultLayer.clearLayers();
    if (placeMarker) placeMarker.remove();
    placeMarker = L.marker([pl.lat, pl.lon], {
      icon: L.divIcon({ className: 'mark-icon', html: '<span class="place-pin is-drop"><img class="place-pin__shadow" src="assets/icons/place-shadow.svg" alt=""><img class="place-pin__pin" src="assets/icons/place-pin.svg" alt=""></span>', iconSize: [55, 55], iconAnchor: [27.5, 50] }),
      title: pl.name, zIndexOffset: 600,
    }).addTo(map);
    map.flyTo([pl.lat, pl.lon], 13, { duration: 0.35 });
    await wait(1000); // 02-06 → 02-07 · after delay 1s
    if (state.place !== pl) return;
    const near = nearest(pl, 3);
    near.forEach(({ s }, i) => {
      L.marker([s.lat, s.lon], { icon: markIcon('red'), title: stationLabel(s), zIndexOffset: 700 - i })
        .on('click', () => openCard(s)).addTo(resultLayer);
    });
    const b = L.latLngBounds([[pl.lat, pl.lon], ...near.map(({ s }) => [s.lat, s.lon])]);
    map.flyToBounds(b, sheetPadding({ maxZoom: 15, duration: 0.35 })); // smart animate · 350ms ease-in-out
    toast(`Nearest station: ${stationLabel(near[0].s)} · ${fmt(near[0].d)} from ${pl.name}`, 3600);
  }

  // ---------- Station card (02-08) ----------
  function openCard(s) {
    state.picked = s;
    $('#sc-name').textContent = stationLabel(s);
    $('#sc-sub').textContent = [s.ko + '역', s.region].filter(Boolean).join(' · ');
    let line = '';
    if (state.place) line = `<b>${fmt(dist(state.place, s))}</b> from ${esc(state.place.name)}`;
    else if (state.me) line = `<b>${fmt(dist(state.me, s))}</b> from your location`;
    else line = 'Tap below to use this station.';
    $('#sc-dist').innerHTML = line;
    const fav = store.get('kt-fav').includes(s.key);
    const fb = $('#sc-fav'); fb.setAttribute('aria-pressed', String(fav)); fb.setAttribute('aria-label', fav ? 'Remove from favorites' : 'Add to favorites');
    card.hidden = false;
    requestAnimationFrame(() => card.classList.add('is-open')); // move in · from top · 300ms ease-out
    $('#sc-select').focus({ preventScroll: true });
  }
  function closeCard() {
    if (card.hidden) return;
    card.classList.remove('is-open');
    setTimeout(() => { if (!card.classList.contains('is-open')) card.hidden = true; }, 300);
  }
  $('#sc-select').addEventListener('click', () => state.picked && choose(state.picked)); // 02-08 → 01 · move out 250ms
  $('#sc-fav').addEventListener('click', (e) => {
    const s = state.picked; if (!s) return;
    let favs = store.get('kt-fav');
    const on = !favs.includes(s.key);
    favs = on ? [s.key, ...favs] : favs.filter((k) => k !== s.key);
    store.set('kt-fav', favs);
    e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
    toast(on ? `${stationLabel(s)} added to favorites` : `${stationLabel(s)} removed from favorites`);
    if (state.tab === 'favorite') renderList();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !mapScreen.classList.contains('is-active')) return;
    if (!card.hidden) closeCard();
    else if (sheet.dataset.mode === 'expanded') { input.blur(); setSheet(state.mode === 'result' ? 'result' : 'collapsed'); }
    else closeMap();
  });

  renderHome();
})();
