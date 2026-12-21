import { h, api, fmtLap, fmtDate, carImg, me, userChip } from './common.js';
import { ticketForm, ticketList } from './tickets.js';
import { leaderboard } from './board.js';

const $ = (s) => document.querySelector(s);
let session = { user: null };

function renderStatus(d) {
  const el = $('#status');
  el.className = 'pill ' + (d.open ? 'open' : 'closed');
  el.querySelector('span').textContent = d.open
    ? `abierto ahora · ${d.onDuty.length} ${d.onDuty.length === 1 ? 'persona' : 'personas'} de turno`
    : 'cerrado ahora';
}

const lb = leaderboard();
$('#lb').append(lb);

const PAGE = 10;
let carsShown = PAGE, allCars = [];
function renderCars(cars) {
  allCars = cars;
  // De mejor a peor tiempo; los coches sin tiempo van al final.
  cars = [...cars].sort((a, b) => (a.best_ms ?? Infinity) - (b.best_ms ?? Infinity) || a.name.localeCompare(b.name));
  const more = cars.length > carsShown;
  $('#cars-more').hidden = !more;
  cars = cars.slice(0, carsShown);
  $('#cars').replaceChildren(...(cars.length ? cars.map((c) => {
    const avail = c.quantity - c.broken;
    const src = carImg(c);
    return h('article', { class: 'car' },
      h('div', { class: 'ph' }, src ? h('img', { src, alt: c.name, loading: 'lazy', onerror: (e) => e.target.replaceWith(c.name.slice(0, 3)) }) : c.name.slice(0, 3)),
      h('div', { class: 'bd' },
        h('div', { class: 'nm' }, c.name),
        h('div', { class: 'rec' }, h('span', { class: 'time' }, fmtLap(c.best_ms)), h('span', { class: 'muted' }, c.best_driver || 'sin tiempo')),
        h('div', { class: 'row' },
          h('span', { class: 'tag ' + (avail === 0 ? 'bad' : c.broken ? 'warn' : '') }, avail === 0 ? 'Sin unidades' : `${avail} de ${c.quantity} libres`),
          c.broken ? h('span', { class: 'tag warn' }, `${c.broken} en reparación`) : null)));
  }) : [h('div', { class: 'empty' }, 'Aún no hay coches cargados.')]));
}

function renderEvents(events) {
  $('#events').replaceChildren(...(events.length ? events.map((e) =>
    h('article', { class: 'ev' },
      e.has_poster ? h('img', { src: `/api/events/${e.id}/poster?v=${e.updated_at}`, alt: `Cartel de ${e.title}`, loading: 'lazy' }) : null,
      h('div', { class: 'bd' },
        h('span', { class: 'when' }, fmtDate(e.starts_at, true)),
        h('h3', {}, e.title),
        e.location ? h('span', { class: 'muted' }, e.location) : null,
        e.description ? h('p', {}, e.description) : null)))
    : [h('div', { class: 'empty', style: 'grid-column:1/-1' }, 'No hay eventos programados ahora mismo. Vuelve pronto.')]));
}

$('#cars-more button').addEventListener('click', () => { carsShown += PAGE; renderCars(allCars); });

async function renderConvenios() {
  const { agreements } = await api('/api/agreements');
  $('#conv-list').replaceChildren(...(agreements.length ? agreements.map((a) =>
    h('article', { class: 'conv' }, h('h3', {}, a.name), a.description ? h('p', {}, a.description) : null))
    : [h('div', { class: 'empty', style: 'grid-column:1/-1' }, 'Todavía no hay convenios con locales. Vuelve pronto.')]));
}

async function renderTickets() {
  const box = $('#tk');
  if (!session.user) {
    box.replaceChildren(h('div', { class: 'panelbox row', style: 'justify-content:space-between' },
      h('span', {}, 'Para abrir un ticket necesitas entrar con tu cuenta de Discord.'),
      h('a', { class: 'btn', href: '/auth/login' }, 'Entrar con Discord')));
    return;
  }
  const load = async () => {
    const { tickets } = await api('/api/tickets');
    list.replaceChildren(ticketList(tickets, load));
  };
  const list = h('div');
  box.replaceChildren(h('div', { class: 'tickets' },
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:1rem' }, 'Nuevo ticket'), ticketForm(load)),
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:1rem' }, 'Mis tickets'), list)));
  await load();
}

function renderFleet(cars) {
  const free = cars.reduce((n, c) => n + c.quantity - c.broken, 0);
  const total = cars.reduce((n, c) => n + c.quantity, 0);
  const broken = total - free;
  $('#fleet').replaceChildren(...(cars.length ? cars.map((c) =>
    h('div', { class: 'fleet-row' }, h('b', {}, c.name),
      h('div', { class: 'sq', role: 'img', 'aria-label': `${c.quantity - c.broken} libres de ${c.quantity}` },
        Array.from({ length: Math.min(c.quantity, 80) }, (_, i) => h('i', { class: i < c.quantity - c.broken ? '' : 'x' })))))
    : [h('div', { class: 'empty' }, 'Aún no hay coches cargados.')]));
  $('#fleet-live').textContent = `${cars.length} ${cars.length === 1 ? 'modelo' : 'modelos'} · live`;
  $('#fleet-stats').textContent = `${total} coches · ${free} libres · ${broken} averiados`;
}

function renderAnnounce(events) {
  const el = $('#announce');
  const e = events[0];
  if (!e) { el.hidden = true; return; }
  el.hidden = false;
  el.replaceChildren('Próximo evento: ', h('a', { href: '#eventos' }, `${e.title} · ${fmtDate(e.starts_at, true)} →`));
}

async function loadPublic() {
  const d = await api('/api/public');
  renderStatus(d); renderFleet(d.cars); renderAnnounce(d.events); lb.update(d.cars); renderCars(d.cars); renderEvents(d.events);
}

(async () => {
  session = await me();
  $('#user').replaceChildren(userChip(session.user, session.dev));
  if (new URLSearchParams(location.search).get('error')) history.replaceState(null, '', '/');
  await Promise.all([loadPublic(), renderTickets(), renderConvenios().catch(() => {})]);
  setInterval(() => document.hidden || loadPublic().catch(() => {}), 30000);
})();
