import { h, api, fmtLap, fmtDate } from './common.js';

// Clasificación con desplegable: "General" (mejor tiempo de cada piloto) o la de un coche concreto.
// Uso: const lb = leaderboard(); lb.update(cars) cada vez que lleguen datos nuevos.
const PAGE = 10;
export function leaderboard() {
  const sel = h('select', { id: 'lb-sel', 'aria-label': 'Ver clasificación de' });
  const out = h('div', { class: 'tablewrap' });
  const el = h('div', { class: 'lb' },
    h('div', { class: 'lb-head' }, h('h3', {}, 'Clasificación'), sel),
    out);
  let cur = '', sig = '', count = PAGE;

  const render = (rows, more) => {
    if (!rows.length) { out.replaceChildren(h('div', { class: 'empty' }, 'Todavía no hay tiempos' + (cur ? ' con este coche.' : '.'))); return; }
    const best = rows[0].time_ms;
    out.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Piloto'), cur ? null : h('th', {}, 'Coche'), h('th', { class: 'num' }, 'Tiempo'), h('th', { class: 'num gap' }, 'Dif.'), h('th', { class: 'when' }, 'Fecha'))),
      h('tbody', {}, rows.map((r, i) => h('tr', {},
        h('td', { class: 'pos' + (i === 0 ? ' first' : '') }, String(i + 1).padStart(2, '0')),
        h('td', {}, h('b', {}, r.driver)),
        cur ? null : h('td', { class: 'muted' }, r.car),
        h('td', { class: 'num time' }, fmtLap(r.time_ms)),
        h('td', { class: 'num gap' }, i ? '+' + fmtLap(r.time_ms - best) : '—'),
        h('td', { class: 'when muted' }, fmtDate(r.created_at).split(',')[0]))))),
      more ? h('div', { class: 'more' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { count += PAGE; load(); } }, 'Ver más')) : null);
  };

  const load = async () => {
    try { const d = await api(`/api/leaderboard?limit=${count}` + (cur ? '&car=' + cur : '')); render(d.rows, d.more); }
    catch (e) { out.replaceChildren(h('div', { class: 'empty' }, e.message)); }
  };
  sel.addEventListener('change', () => { cur = sel.value; count = PAGE; load(); });

  el.update = (cars) => {
    const next = cars.map((c) => c.id + ':' + c.name).join('|');
    if (next !== sig) { // el desplegable solo se rehace si cambian los coches
      sig = next;
      if (cur && !cars.some((c) => String(c.id) === cur)) cur = '';
      sel.replaceChildren(h('option', { value: '' }, 'General · todos los coches'), ...cars.map((c) => h('option', { value: c.id }, c.name)));
      sel.value = cur;
    }
    return load();
  };
  return el;
}
