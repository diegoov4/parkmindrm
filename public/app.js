import * as L from './vendor/leaflet.js';

const $ = (s) => document.querySelector(s);
const ZOOM = 18;

const wheel = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#15181c" stroke="#fff" stroke-width="1"/><circle cx="${x}" cy="${y}" r="${r * 0.5}" fill="#b9c1ca"/>`;
const DRAWINGS = {
  // Utilitario negro, bajo y de portón corto
  polo: `<svg viewBox="0 0 64 32" width="50" height="25" aria-hidden="true">
    <path d="M3 25V16Q3 13 5 11L10 4.5Q11.5 3 14 3H31Q34 3 36.5 5L44 11.500L56 14Q61 15 61 19V25Q61 26 60 26H4Q3 26 3 25Z" fill="#16181c" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
    <path d="M8.5 11.500L12.5 6H23V11.500ZM25.5 6H31Q33 6 34.5 7.300L39.5 11.500H25.500Z" fill="#9fc3dc"/>
    <path d="M24.2 12.500V23" stroke="#5a626c"/><path d="M57 16.500H60.500V19H58Z" fill="#ffe9a3"/><path d="M3.5 14.500H6.500V18.500H3.500Z" fill="#e0413a"/>
    ${wheel(15, 25.5, 5)}${wheel(49, 25.5, 5)}</svg>`,
  // SUV blanco, más largo y alto, con barras de techo y bajos oscuros
  tucson: `<svg viewBox="0 0 80 44" width="70" height="38.5" aria-hidden="true">
    <path d="M16 4H43" stroke="#2b3138" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M3 33V18Q3 16 4.5 14L11 7Q12.5 5.5 15 5.500H42Q45 5.5 47.5 7.500L56 15L71 17.500Q77 18.5 77 24V33Q77 35 75 35H5Q3 35 3 33Z" fill="#fff" stroke="#2b3138" stroke-width="2" stroke-linejoin="round"/>
    <path d="M9 15L14 9.500H24V15ZM26.5 9.500H37V15H26.500ZM39.5 9.500H42Q44 9.5 45.5 10.800L50.5 15H39.500Z" fill="#35506a"/>
    <path d="M4 30H76V33Q76 34 75 34H5Q4 34 4 33Z" fill="#59616b"/>
    <path d="M25.2 16V29M38.2 16V29" stroke="#a5adb7"/><path d="M71 20H76V23.500H73Z" fill="#ffd766" stroke="#2b3138" stroke-width=".6"/><path d="M4 18H8V23H4Z" fill="#e0413a"/>
    ${wheel(18, 34.5, 7)}${wheel(62, 34.5, 7)}</svg>`,
};

let data = null;
let map = null;
let markers = [];
let me = null; // círculo con la posición y precisión del GPS
let mode = 'locating'; // locating | ready | viewing
let status = '';
let viewing = null; // coche que se está mirando
let editing = false;

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(Boolean));
  return node;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      signal: AbortSignal.timeout(12000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw Object.assign(new Error('No hay conexión. Prueba otra vez.'), { offline: true });
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || 'Algo ha fallado. Prueba otra vez.'), { status: res.status });
  return out;
}

let toastTimer;
function toast(text, undo) {
  clearTimeout(toastTimer);
  $('#toast span').textContent = text;
  const b = $('#toast button');
  b.hidden = !undo;
  b.onclick = undo || null;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, undo ? 8000 : 5000);
}

function ago(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return 'ahora mismo';
  if (min < 60) return `hace ${min} min`;
  const d = new Date(at), now = new Date();
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return `hoy a las ${time}`;
  if (days === 1) return `ayer a las ${time}`;
  return `${d.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

function noteRow(p) {
  if (!editing) {
    return el('button', {
      className: 'plain note', textContent: p.note || 'Añadir detalle',
      onclick: () => { editing = true; render(); $('.note-form input').focus(); },
    });
  }
  const input = el('input', { value: p.note, maxLength: 120, placeholder: 'Frente a la farmacia', ariaLabel: 'Detalle' });
  const form = el('form', { className: 'note-form' }, input, el('button', { className: 'primary', textContent: 'Guardar' }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('note', { id: p.id, note: input.value });
      editing = false;
      await refresh();
    } catch (err) { toast(err.message); }
  };
  return form;
}

function card(car) {
  const p = car.parked;
  const info = el('button', { className: 'info', disabled: !p, onclick: () => view(car) },
    el('b', { textContent: car.name }),
    el('span', { textContent: p ? p.place || 'En el mapa' : 'Todavía sin apuntar' }),
    p && el('span', { textContent: `${p.who}, ${ago(p.at)}` }));
  // Mientras se mira dónde está un coche no se puede guardar: el centro del mapa es el coche.
  const save = mode !== 'viewing' && el('button', {
    className: 'primary', textContent: 'Aparcar aquí', disabled: mode === 'locating',
    ariaLabel: `Aparcar aquí el ${car.name}`, onclick: () => park(car),
  });
  const open = viewing === car.id && p;
  const go = open && el('a', {
    className: 'go', textContent: 'Cómo llegar', target: '_blank', rel: 'noopener',
    href: `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${p.lat},${p.lng}`,
  });
  return el('section', { className: 'car' },
    el('div', { className: 'row' }, info, save || go),
    open ? noteRow(p) : p?.note && el('span', { className: 'hint', textContent: p.note }));
}

function initMap() {
  // Sin GPS todavía: se parte del último coche apuntado, que estará cerca de casa.
  const last = data.cars.map((c) => c.parked).filter(Boolean).sort((a, b) => b.at - a.at)[0] || data.area;
  map = L.map('map', { zoomControl: false }).setView([last.lat, last.lng], 16);
  map.attributionControl.setPrefix(false);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  // Mover el mapa con el dedo es colocar la zona a mano.
  map.on('dragstart', () => {
    if (mode === 'locating') setMode('ready', 'Pon el círculo donde está el coche.');
  });
  locate();
}

function setMode(next, text) {
  mode = next;
  status = text;
  if (next !== 'viewing') { viewing = null; editing = false; }
  render();
}

function render() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  if (!map) return initMap();
  $('#pin').hidden = mode === 'viewing';
  $('#locate').textContent = mode === 'viewing' ? 'Volver a aparcar' : 'Mi posición';
  $('#status').textContent = status;
  $('#cars').replaceChildren(...data.cars.map(card));
  markers.forEach((m) => m.remove());
  markers = data.cars.flatMap((c, i) => (c.parked ? [L.marker([c.parked.lat, c.parked.lng], {
    icon: L.divIcon({ className: `flag${i ? ' below' : ''}`, html: `<div>${DRAWINGS[c.id]}<b>${c.name}</b></div>`, iconSize: [0, 0] }),
    keyboard: false,
  }).on('click', () => view(c)).addTo(map)] : []));
  map.invalidateSize();
}

function view(car) {
  viewing = car.id;
  editing = false;
  locating++; // una posición que llegue tarde no debe mover el mapa
  setMode('viewing', `Aquí está el ${car.name}.`);
  map.setView([car.parked.lat, car.parked.lng], ZOOM);
}

let locating = 0;
function locate() {
  const turn = ++locating;
  setMode('locating', 'Buscando dónde estás…');
  const failed = () => {
    if (turn === locating && mode === 'locating') setMode('ready', 'No hay GPS. Mueve el mapa y pon el círculo donde está el coche.');
  };
  if (!navigator.geolocation) return failed();
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (turn !== locating) return;
    const at = [coords.latitude, coords.longitude];
    me?.remove();
    me = L.circle(at, { radius: coords.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
    if (mode !== 'locating') return; // ya se está colocando a mano
    map.setView(at, ZOOM);
    setMode('ready', coords.accuracy > 60
      ? 'Posición poco precisa. Mueve el mapa si hace falta.'
      : 'Estás aquí. ¿Qué coche has aparcado?');
  }, failed, { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 });
}

async function refresh() {
  try {
    data = await api('state');
    localStorage.setItem('state', JSON.stringify(data));
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem('state');
      data = null;
      $('#app').hidden = true;
      $('#login').hidden = false;
      return;
    }
    toast(data ? 'Sin conexión. Ves lo último que se guardó en este móvil.' : err.message);
  }
  if (data && !(map && editing)) render();
}

async function park(car) {
  const { lat, lng } = map.getCenter();
  document.querySelectorAll('.car .primary').forEach((b) => { b.disabled = true; });
  try {
    const { id } = await api('park', { car: car.id, lat, lng });
    await refresh();
    toast(`${car.name} guardado`, async () => {
      try {
        await api('undo', { id });
        await refresh();
        toast('Deshecho');
      } catch (err) { toast(err.message); }
    });
    setTimeout(refresh, 3000); // el nombre de la calle llega un poco después
  } catch (err) {
    toast(err.message);
    render();
  }
}

$('#locate').onclick = locate;
$('#login').onsubmit = async (e) => {
  e.preventDefault();
  const { name, code } = e.target.elements;
  try {
    await api('login', { name: name.value, code: code.value });
    e.target.reset();
    await refresh();
  } catch (err) { toast(err.message); }
};

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!data || !map) return;
  refresh();
  // Al reabrir la aplicación tras un rato, la posición anterior ya no vale.
  if (Date.now() - hiddenAt > 60000 && !editing) locate();
});
setInterval(() => { if (!document.hidden && data) refresh(); }, 60000);

// Pinta al instante lo último conocido mientras llega lo nuevo.
try { data = JSON.parse(localStorage.getItem('state')); } catch { /* caché ilegible */ }
if (data) render();
refresh();
