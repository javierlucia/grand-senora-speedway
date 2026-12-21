import { h, api, act, toast, fmtLap, fmtDur, fmtDate, carImg, compressImage, me, userChip } from './common.js';
import { ticketForm, ticketList } from './tickets.js';
import { leaderboard } from './board.js';

const root = document.getElementById('root');
let user;
let timers = [];
const ROLES = { practicas: 'En prácticas', empleado: 'Empleado', experimentado: 'Experimentado', encargado: 'Encargado', jefe: 'Jefe' };

const field = (label, input, id) => { input.id = id; return h('div', { class: 'field' }, h('label', { for: id }, label), input); };
const confirmar = (msg) => window.confirm(msg);
const toLocalInput = (t) => { const d = new Date(t * 1000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

// ───────────── Fichaje ─────────────
async function tabFichaje(main) {
  const d = await api('/api/shift');
  const clock = h('div', { class: 'stat' });
  const hoursEl = h('div', { class: 'stat' });
  const base = d.seconds, t0 = Date.now();
  const tick = () => {
    const extra = d.current ? Math.floor((Date.now() - t0) / 1000) : 0;
    hoursEl.textContent = fmtDur(base + extra);
    if (d.current) clock.textContent = fmtDur(Math.floor(Date.now() / 1000) - d.current.start_at);
  };
  tick(); if (d.current) timers.push(setInterval(tick, 1000));
  main.append(h('div', { class: 'cards' },
    h('div', { class: 'panelbox stack' },
      h('span', { class: 'muted' }, d.current ? 'Turno en curso' : 'Sin turno abierto'),
      d.current ? clock : h('div', { class: 'stat muted' }, 'Fuera'),
      d.current
        ? h('button', { class: 'btn bad', onclick: async () => { if (await act(() => api('/api/shift/end', { method: 'POST' }), 'Salida fichada')) render(); } }, 'Fichar salida')
        : h('button', { class: 'btn ok', onclick: async () => { if (await act(() => api('/api/shift/start', { method: 'POST' }), 'Entrada fichada')) render(); } }, 'Fichar entrada')),
    h('div', { class: 'panelbox stack' }, h('span', { class: 'muted' }, 'Tus horas acumuladas'), hoursEl),
    h('div', { class: 'panelbox stack' }, h('span', { class: 'muted' }, 'De turno ahora'),
      d.onDuty.length ? h('div', { class: 'stack', style: 'gap:.4rem' }, d.onDuty.map((p) => h('div', {}, h('b', {}, p.name), h('span', { class: 'muted' }, ` · desde ${fmtDate(p.start_at).split(', ').pop()}`)))) : h('span', { class: 'muted' }, 'Nadie. El circuito figura como cerrado.'))),
    h('div', { class: 'panelbox', style: 'margin-top:1rem' }, h('h3', { style: 'margin-bottom:.6rem' }, 'Tus últimos turnos'),
      h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Entrada'), h('th', {}, 'Salida'), h('th', { class: 'num' }, 'Duración'))),
        h('tbody', {}, d.history.map((s) => h('tr', {}, h('td', {}, fmtDate(s.start_at)), h('td', {}, s.end_at ? fmtDate(s.end_at) : 'en curso'),
          h('td', { class: 'num' }, s.end_at ? (s.forced ? 'cerrado por el equipo' : fmtDur(s.end_at - s.start_at)) : '—'))))))));
}

// ───────────── Coches ─────────────
async function tabCoches(main) {
  const { cars } = await api('/api/cars');
  if (!cars.length) return main.append(h('div', { class: 'empty' }, 'No hay coches. ' + (user.level >= 4 ? 'Añádelos en Administración.' : 'Pide a un encargado que los cargue.')));
  main.append(h('div', { class: 'cards' }, cars.map((c) => {
    const note = h('input', { type: 'text', placeholder: 'Motivo (opcional)', maxlength: 200, 'aria-label': 'Motivo' });
    const move = (delta) => async () => { if (await act(() => api(`/api/cars/${c.id}/broken`, { method: 'POST', body: { delta, note: note.value } }), delta > 0 ? 'Marcado como averiado' : 'Marcado como reparado')) render(); };
    const src = carImg(c);
    return h('div', { class: 'car' },
      h('div', { class: 'ph' }, src ? h('img', { src, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(c.name.slice(0, 3)) }) : c.name.slice(0, 3)),
      h('div', { class: 'bd' },
        h('div', { class: 'nm' }, c.name),
        h('div', { class: 'row' }, h('span', { class: 'tag' }, `${c.quantity - c.broken} libres`), h('span', { class: 'tag ' + (c.broken ? 'bad' : 'blue') }, `${c.broken} averiados`), h('span', { class: 'muted' }, `de ${c.quantity}`)),
        note,
        h('div', { class: 'row' },
          h('button', { class: 'btn sm bad', disabled: c.broken >= c.quantity, onclick: move(1) }, 'Marcar averiado'),
          h('button', { class: 'btn sm ok', disabled: c.broken <= 0, onclick: move(-1) }, 'Reparado'))));
  })));
}

// ───────────── Tiempos ─────────────
async function tabTiempos(main) {
  const [{ cars }, { laps }] = await Promise.all([api('/api/cars'), api('/api/laps')]);
  const car = h('select', {}, cars.map((c) => h('option', { value: c.id }, c.name)));
  const driver = h('input', { type: 'text', maxlength: 40, autocomplete: 'off' });
  const time = h('input', { type: 'text', inputmode: 'decimal', placeholder: '16,385  ó  1:02,345', autocomplete: 'off' });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const r = await act(() => api('/api/laps', { method: 'POST', body: { car_id: car.value, driver: driver.value, time: time.value } }));
    if (r) { toast(r.record ? '🏆 ¡Nuevo récord del coche!' : 'Tiempo registrado', 'ok'); render(); }
  } },
    field('Coche', car, 'lap-car'), field('Piloto', driver, 'lap-driver'), field('Tiempo de vuelta', time, 'lap-time'),
    h('button', { class: 'btn', type: 'submit', disabled: !cars.length }, 'Registrar tiempo'));
  const lb = leaderboard();
  lb.update(cars);
  main.append(h('div', { class: 'panelbox', style: 'margin-bottom:1.2rem' }, lb), h('div', { class: 'split' },
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:1rem' }, 'Nueva vuelta'), form),
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:.6rem' }, 'Últimos registros'),
      laps.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Piloto'), h('th', {}, 'Coche'), h('th', { class: 'num' }, 'Tiempo'), h('th', {}, 'Cuándo / quién'), user.level >= 4 ? h('th') : null)),
        h('tbody', {}, laps.map((l) => h('tr', {}, h('td', {}, l.driver), h('td', {}, l.car), h('td', { class: 'num time' }, fmtLap(l.time_ms)),
          h('td', { class: 'muted' }, `${fmtDate(l.created_at)} · ${l.by_name || '—'}`),
          user.level >= 4 ? h('td', {}, h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar('¿Borrar este tiempo?') && await act(() => api('/api/laps/' + l.id, { method: 'DELETE' }), 'Borrado')) render(); } }, 'Borrar')) : null))))) : h('div', { class: 'empty' }, 'Aún no hay tiempos.'))));
}

// ───────────── Inventario ─────────────
async function tabInventario(main) {
  const { items, moves } = await api('/api/inventory');
  const note = h('input', { type: 'text', maxlength: 200, placeholder: 'Nota para el registro (opcional)', 'aria-label': 'Nota' });
  const mover = async (id, sign, qtyInput) => {
    const n = parseInt(qtyInput.value, 10) || 1;
    if (await act(() => api('/api/inventory/move', { method: 'POST', body: { item_id: id, delta: sign * n, note: note.value } }))) render();
  };
  main.append(h('div', { class: 'stack' },
    h('div', { class: 'panelbox stack' }, note,
      items.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Objeto'), h('th', {}, 'Categoría'), h('th', { class: 'num' }, 'Stock'), h('th', {}, 'Mover'))),
        h('tbody', {}, items.map((i) => {
          const q = h('input', { type: 'number', min: 1, value: 1, style: 'width:80px', 'aria-label': 'Cantidad de ' + i.name });
          return h('tr', {}, h('td', {}, h('b', {}, i.name)), h('td', { class: 'muted' }, i.category || '—'), h('td', { class: 'num' }, h('span', { class: 'time' }, i.qty)),
            h('td', {}, h('div', { class: 'row' }, q, h('button', { class: 'btn sm bad', onclick: () => mover(i.id, -1, q) }, 'Sacar'), h('button', { class: 'btn sm ok', onclick: () => mover(i.id, 1, q) }, 'Añadir'))));
        })))) : h('div', { class: 'empty' }, 'El inventario está vacío. ' + (user.level >= 4 ? 'Crea objetos en Administración.' : '')) ),
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:.6rem' }, 'Últimos movimientos'),
      moves.length ? moves.map((m) => h('div', { class: 'logline' }, h('time', {}, fmtDate(m.created_at)),
        h('span', {}, h('b', {}, m.by_name || '—'), ` ${m.delta > 0 ? 'añadió' : 'sacó'} ${Math.abs(m.delta)}× ${m.item}`, m.note ? h('span', { class: 'muted' }, ` — ${m.note}`) : null))) : h('span', { class: 'muted' }, 'Sin movimientos.'))));
}

// ───────────── Tickets ─────────────
async function tabTickets(main) {
  let all = true;
  const list = h('div');
  const load = async () => { const { tickets } = await api('/api/tickets' + (all ? '?all=1' : '')); list.replaceChildren(ticketList(tickets, load, true)); };
  const toggle = h('div', { class: 'tabs' },
    h('button', { class: 'on', onclick: (e) => { all = true; sel(e); } }, 'Todos'),
    h('button', { onclick: (e) => { all = false; sel(e); } }, 'Los míos'));
  const sel = (e) => { toggle.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target)); load(); };
  main.append(h('div', { class: 'tickets' }, h('div', {}, toggle, list), h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:1rem' }, 'Abrir un ticket'), ticketForm(load))));
  await load();
}

// ───────────── Eventos (encargado+) ─────────────
async function tabEventos(main) {
  const { events } = await api('/api/admin/events');
  let editing = null, posterFile = null;
  const title = h('input', { type: 'text', maxlength: 80 });
  const when = h('input', { type: 'datetime-local' });
  const place = h('input', { type: 'text', maxlength: 80 });
  const desc = h('textarea', { maxlength: 1000 });
  const poster = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const preview = h('img', { alt: '', style: 'max-height:180px;border-radius:10px;display:none' });
  const heading = h('h3', { style: 'margin-bottom:1rem' }, 'Nuevo evento');
  const cancel = h('button', { class: 'btn ghost', type: 'button', style: 'display:none', onclick: () => reset() }, 'Cancelar edición');
  const reset = () => { editing = null; posterFile = null; title.value = place.value = desc.value = when.value = poster.value = ''; preview.style.display = 'none'; heading.textContent = 'Nuevo evento'; cancel.style.display = 'none'; };
  poster.addEventListener('change', async () => {
    const f = poster.files[0]; if (!f) return;
    try { posterFile = await compressImage(f); preview.src = URL.createObjectURL(posterFile); preview.style.display = 'block'; } catch (e) { toast(e.message, 'bad'); }
  });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData();
    fd.set('title', title.value); fd.set('starts_at', when.value ? new Date(when.value).toISOString() : ''); fd.set('location', place.value); fd.set('description', desc.value);
    if (posterFile) fd.set('poster', posterFile);
    if (await act(() => api(editing ? '/api/admin/events/' + editing : '/api/admin/events', { method: editing ? 'PATCH' : 'POST', body: fd }), 'Evento guardado')) render();
  } },
    field('Título', title, 'ev-title'), field('Fecha y hora', when, 'ev-when'), field('Lugar (opcional)', place, 'ev-place'), field('Descripción (opcional)', desc, 'ev-desc'),
    field('Cartel (imagen)', poster, 'ev-poster'), preview,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Guardar evento'), cancel));
  [title, when].forEach((i) => (i.required = true));
  main.append(h('div', { class: 'split' }, h('div', { class: 'panelbox' }, heading, form),
    h('div', { class: 'stack' }, events.length ? events.map((ev) => h('div', { class: 'panelbox row', style: 'justify-content:space-between;flex-wrap:nowrap' },
      h('div', { class: 'row', style: 'flex-wrap:nowrap' }, ev.has_poster ? h('img', { class: 'thumb', src: `/api/events/${ev.id}/poster?v=${ev.updated_at}`, alt: '' }) : null,
        h('div', {}, h('b', {}, ev.title), h('div', { class: 'muted' }, fmtDate(ev.starts_at, true)))),
      h('div', { class: 'row' },
        h('button', { class: 'btn sm ghost', onclick: () => { reset(); editing = ev.id; title.value = ev.title; place.value = ev.location; desc.value = ev.description; when.value = toLocalInput(ev.starts_at); heading.textContent = 'Editar evento'; cancel.style.display = ''; if (ev.has_poster) { preview.src = `/api/events/${ev.id}/poster?v=${ev.updated_at}`; preview.style.display = 'block'; } scrollTo({ top: 0, behavior: 'smooth' }); } }, 'Editar'),
        h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar(`¿Borrar «${ev.title}»?`) && await act(() => api('/api/admin/events/' + ev.id, { method: 'DELETE' }), 'Evento borrado')) render(); } }, 'Borrar'))))
      : h('div', { class: 'empty' }, 'No hay eventos creados.'))));
}

// ───────────── Administración (encargado+) ─────────────
async function adminCoches(box) {
  const { cars } = await api('/api/cars');
  let editing = null, photoFile = null, removePhoto = false;
  const name = h('input', { type: 'text', maxlength: 40, required: true });
  const qty = h('input', { type: 'number', min: 0, max: 999, value: 1 });
  const url = h('input', { type: 'url', placeholder: 'https://…' });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const heading = h('h3', { style: 'margin-bottom:1rem' }, 'Añadir coche');
  const cancel = h('button', { class: 'btn ghost', type: 'button', style: 'display:none', onclick: () => reset() }, 'Cancelar');
  const reset = () => { editing = null; photoFile = null; removePhoto = false; name.value = url.value = file.value = ''; qty.value = 1; heading.textContent = 'Añadir coche'; cancel.style.display = 'none'; };
  file.addEventListener('change', async () => { if (file.files[0]) try { photoFile = await compressImage(file.files[0], 1000); } catch (e) { toast(e.message, 'bad'); } });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(); fd.set('name', name.value); fd.set('quantity', qty.value); fd.set('photo_url', url.value);
    if (photoFile) fd.set('photo', photoFile); if (removePhoto) fd.set('remove_photo', '1');
    if (await act(() => api(editing ? '/api/admin/cars/' + editing : '/api/admin/cars', { method: editing ? 'PATCH' : 'POST', body: fd }), 'Coche guardado')) render();
  } },
    field('Modelo', name, 'car-name'), field('Cuántos hay', qty, 'car-qty'), field('Foto: enlace (https)', url, 'car-url'), field('…o sube una foto', file, 'car-file'),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Guardar'), cancel));
  box.append(h('div', { class: 'split' }, h('div', { class: 'panelbox' }, heading, form),
    h('div', { class: 'panelbox tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th'), h('th', {}, 'Coche'), h('th', { class: 'num' }, 'Uds.'), h('th', { class: 'num' }, 'Averiados'), h('th'))),
      h('tbody', {}, cars.map((c) => h('tr', {}, h('td', {}, carImg(c) ? h('img', { class: 'thumb', src: carImg(c), alt: '', loading: 'lazy' }) : null), h('td', {}, h('b', {}, c.name)), h('td', { class: 'num' }, c.quantity), h('td', { class: 'num' }, c.broken),
        h('td', {}, h('div', { class: 'row' },
          h('button', { class: 'btn sm ghost', onclick: () => { reset(); editing = c.id; name.value = c.name; qty.value = c.quantity; url.value = c.photo_url; removePhoto = false; heading.textContent = 'Editar ' + c.name; cancel.style.display = ''; scrollTo({ top: 0, behavior: 'smooth' }); } }, 'Editar'),
          c.has_photo ? h('button', { class: 'btn sm ghost', onclick: async () => { const fd = new FormData(); fd.set('name', c.name); fd.set('quantity', c.quantity); fd.set('photo_url', c.photo_url); fd.set('remove_photo', '1'); if (await act(() => api('/api/admin/cars/' + c.id, { method: 'PATCH', body: fd }), 'Foto quitada')) render(); } }, 'Quitar foto') : null,
          h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar(`¿Eliminar ${c.name}? Se borran también sus tiempos.`) && await act(() => api('/api/admin/cars/' + c.id, { method: 'DELETE' }), 'Coche eliminado')) render(); } }, 'Eliminar'))))))))));
}

async function adminInventario(box) {
  const { items } = await api('/api/inventory');
  const name = h('input', { type: 'text', maxlength: 60, required: true });
  const cat = h('input', { type: 'text', maxlength: 40, placeholder: 'Piezas, herramientas…' });
  const qty = h('input', { type: 'number', min: 0, value: 0 });
  box.append(h('div', { class: 'split' },
    h('div', { class: 'panelbox' }, h('h3', { style: 'margin-bottom:1rem' }, 'Nuevo objeto'),
      h('form', { class: 'form', onsubmit: async (e) => { e.preventDefault(); if (await act(() => api('/api/admin/items', { method: 'POST', body: { name: name.value, category: cat.value, qty: qty.value } }), 'Objeto creado')) render(); } },
        field('Nombre', name, 'it-name'), field('Categoría', cat, 'it-cat'), field('Stock inicial', qty, 'it-qty'), h('button', { class: 'btn', type: 'submit' }, 'Crear'))),
    h('div', { class: 'panelbox tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Objeto'), h('th', {}, 'Categoría'), h('th', { class: 'num' }, 'Stock'), h('th'))),
      h('tbody', {}, items.map((i) => h('tr', {}, h('td', {}, i.name), h('td', { class: 'muted' }, i.category || '—'), h('td', { class: 'num' }, i.qty),
        h('td', {}, h('div', { class: 'row' },
          h('button', { class: 'btn sm ghost', onclick: async () => { const n = prompt('Nombre', i.name); if (n == null) return; const c = prompt('Categoría', i.category); if (c == null) return; if (await act(() => api('/api/admin/items/' + i.id, { method: 'PATCH', body: { name: n, category: c } }), 'Guardado')) render(); } }, 'Renombrar'),
          h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar(`¿Eliminar ${i.name}?`) && await act(() => api('/api/admin/items/' + i.id, { method: 'DELETE' }), 'Eliminado')) render(); } }, 'Eliminar'))))))))));
}

async function adminPersonas(box) {
  const { users } = await api('/api/admin/users');
  const jefe = user.level >= 5;
  const hours = (u, body, ok) => async () => { if (await act(() => api(`/api/admin/users/${u.id}/hours`, { method: 'POST', body }), ok)) render(); };
  box.append(h('div', { class: 'panelbox tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Persona'), h('th', {}, 'Rol'), h('th', { class: 'num' }, 'Horas'), h('th', {}, 'Estado'), h('th'))),
    h('tbody', {}, users.map((u) => h('tr', {},
      h('td', {}, h('div', { class: 'who-line' }, u.avatar ? h('img', { src: `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=48`, alt: '' }) : null, h('b', {}, u.name))),
      h('td', {}, jefe && u.id !== user.id
        ? h('select', { 'aria-label': 'Rol de ' + u.name, onchange: async (e) => { if (await act(() => api('/api/admin/users/' + u.id, { method: 'PATCH', body: { role: e.target.value } }), 'Rol actualizado')) render(); } },
          h('option', { value: '' }, `Según Discord (${ROLES[u.discord_role] || 'ninguno'})`),
          Object.entries(ROLES).map(([k, v]) => h('option', { value: k, selected: u.role_override === k }, v)),
          h('option', { value: 'ninguno', selected: u.role_override === 'ninguno' }, 'Sin acceso'))
        : h('span', { class: 'tag blue' }, ROLES[u.role] || 'Sin acceso')),
      h('td', { class: 'num' }, fmtDur(u.seconds)),
      h('td', {}, u.on_duty ? h('span', { class: 'tag' }, 'De turno') : h('span', { class: 'muted' }, '—')),
      h('td', {}, h('div', { class: 'row' },
        u.on_duty ? h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar(`¿Cerrar el turno de ${u.name}?`) && await act(() => api(`/api/admin/users/${u.id}/endshift`, { method: 'POST' }), 'Turno cerrado')) render(); } }, 'Cerrar turno') : null,
        [
          h('button', { class: 'btn sm ghost', onclick: () => { const m = parseInt(prompt('Minutos a sumar (negativo para restar)', '30'), 10); if (m) hours(u, { action: 'adjust', minutes: m }, 'Horas ajustadas')(); } }, '± horas'),
          h('button', { class: 'btn sm ghost', onclick: () => { if (confirmar(`¿Reiniciar a 0 las horas de ${u.name}? El historial de fichajes se conserva.`)) hours(u, { action: 'reset' }, 'Horas a 0')(); } }, 'Reiniciar'),
        ])))))),
    h('p', { class: 'muted' }, 'Aparece aquí quien haya entrado alguna vez en la web con un rol del servidor. Un cambio de rol en Discord se refleja en unos minutos.')));
}

// ───────────── Convenios (solo equipo) ─────────────
async function tabConvenios(main) {
  const { agreements } = await api('/api/agreements');
  main.append(...(agreements.length ? [h('div', { class: 'panelbox tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Local'), h('th', {}, 'Convenio'))),
    h('tbody', {}, agreements.map((a) => h('tr', {}, h('td', {}, h('b', {}, a.name)), h('td', { class: 'muted' }, a.description || '—'))))))]
    : [h('div', { class: 'empty' }, 'Todavía no hay convenios con locales.')]),
    user.level >= 4 ? h('p', { class: 'muted' }, 'Se añaden y editan en Administración → Convenios.') : null);
}

async function adminConvenios(box) {
  const { agreements } = await api('/api/agreements');
  let editing = null;
  const name = h('input', { type: 'text', maxlength: 60, required: true, placeholder: 'Nombre del local' });
  const desc = h('textarea', { maxlength: 300, rows: 3, placeholder: 'Qué ofrece el convenio (descuento, ventaja…)' });
  const heading = h('h3', { style: 'margin-bottom:1rem' }, 'Añadir convenio');
  const cancel = h('button', { class: 'btn ghost', type: 'button', style: 'display:none', onclick: () => { editing = null; name.value = desc.value = ''; heading.textContent = 'Añadir convenio'; cancel.style.display = 'none'; } }, 'Cancelar');
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    if (await act(() => api(editing ? '/api/admin/agreements/' + editing : '/api/admin/agreements', { method: editing ? 'PATCH' : 'POST', body: { name: name.value, description: desc.value } }), 'Convenio guardado')) render();
  } }, field('Local', name, 'cv-name'), field('Detalle', desc, 'cv-desc'),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'Guardar'), cancel));
  box.append(h('div', { class: 'split' }, h('div', { class: 'panelbox' }, heading, form),
    h('div', { class: 'panelbox tablewrap' }, agreements.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Local'), h('th', {}, 'Detalle'), h('th'))),
      h('tbody', {}, agreements.map((a) => h('tr', {}, h('td', {}, h('b', {}, a.name)), h('td', { class: 'muted' }, a.description || '—'),
        h('td', {}, h('div', { class: 'row' },
          h('button', { class: 'btn sm ghost', onclick: () => { editing = a.id; name.value = a.name; desc.value = a.description; heading.textContent = 'Editar convenio'; cancel.style.display = ''; name.focus(); } }, 'Editar'),
          h('button', { class: 'btn sm ghost', onclick: async () => { if (confirmar(`¿Quitar el convenio con ${a.name}?`) && await act(() => api('/api/admin/agreements/' + a.id, { method: 'DELETE' }), 'Convenio quitado')) render(); } }, 'Eliminar'))))))
    ) : h('div', { class: 'empty' }, 'Aún no hay convenios.'))));
}

async function adminDiscord(box) {
  const d = await api('/api/admin/discord');
  const have = Object.keys(d.channels).length;
  box.append(h('div', { class: 'panelbox stack', style: 'max-width:640px' },
    h('h3', {}, 'Canales de logs'),
    h('p', { class: 'muted', style: 'margin:0' }, 'La web escribe cada fichaje, movimiento de inventario, avería, tiempo, ticket y cambio de administración en canales privados de Discord que solo ven Jefe y Encargado.'),
    h('div', {}, h('span', { class: 'tag ' + (d.bot ? '' : 'bad') }, d.bot ? 'Bot conectado' : 'Falta el token del bot'), ' ', h('span', { class: 'tag ' + (have >= d.wanted.length ? '' : 'warn') }, `${have} de ${d.wanted.length} canales creados`)),
    h('button', { class: 'btn', disabled: !d.bot, onclick: async () => { if (await act(() => api('/api/admin/discord/setup', { method: 'POST' }), 'Canales listos')) render(); } }, have ? 'Crear los que falten' : 'Crear canales de logs')));
  await ticketPanelCard(box, d.bot);
}

async function ticketPanelCard(box, hasBot) {
  const sel = h('select', { id: 'tp-ch', disabled: !hasBot, 'aria-label': 'Canal donde publicar el panel' }, h('option', { value: 'new' }, '➕ Crear un canal #abrir-ticket (público, solo lectura)'));
  if (hasBot) { try { (await api('/api/admin/discord/channels')).channels.forEach((c) => sel.append(h('option', { value: c.id }, '#' + c.name))); } catch (e) { toast(e.message, 'bad'); } }
  box.append(h('div', { class: 'panelbox stack', style: 'max-width:640px;margin-top:1rem' },
    h('h3', {}, 'Panel de tickets en Discord'),
    h('p', { class: 'muted', style: 'margin:0' }, 'Publica un mensaje con dos botones (Soporte y Reservas). Quien pulse uno rellena un formulario y se abre un canal privado visible solo para esa persona, encargados y jefes. Lo que se escriba allí aparece en la web y viceversa.'),
    h('div', { class: 'field' }, h('label', { for: 'tp-ch' }, 'Canal'), sel),
    h('button', { class: 'btn', disabled: !hasBot, onclick: async () => { if (await act(() => api('/api/admin/discord/ticket-panel', { method: 'POST', body: { channel_id: sel.value } }), 'Panel publicado en Discord')) render(); } }, 'Publicar panel de tickets')));
}

async function tabAdmin(main) {
  const subs = [['coches', 'Coches', adminCoches], ['inventario', 'Inventario', adminInventario], ['personas', 'Personas y horas', adminPersonas], ['convenios', 'Convenios', adminConvenios]];
  if (user.level >= 5) subs.push(['discord', 'Discord', adminDiscord]);
  const area = h('div');
  const show = async (key) => {
    tabsEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.k === key));
    area.replaceChildren(); sessionStorage.setItem('adminSub', key);
    await subs.find((s) => s[0] === key)[2](area);
  };
  const tabsEl = h('div', { class: 'tabs' }, subs.map(([k, l]) => h('button', { 'data-k': k, onclick: () => show(k).catch((e) => toast(e.message, 'bad')) }, l)));
  main.append(tabsEl, area);
  const saved = sessionStorage.getItem('adminSub');
  await show(subs.some((s) => s[0] === saved) ? saved : 'coches');
}

// ───────────── Logs ─────────────
async function tabLogs(main) {
  const cats = ['', 'fichajes', 'inventario', 'coches', 'tiempos', 'tickets', 'eventos', 'admin'];
  const area = h('div', { class: 'panelbox' });
  const tabsEl = h('div', { class: 'tabs' }, cats.map((c) => h('button', { class: c === '' ? 'on' : '', onclick: (e) => { tabsEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target)); load(c); } }, c || 'Todo')));
  const load = async (c) => {
    const { logs } = await api('/api/logs' + (c ? '?category=' + c : ''));
    area.replaceChildren(...(logs.length ? logs.map((l) => h('div', { class: 'logline' }, h('time', {}, fmtDate(l.created_at)), h('span', {}, l.message.replace(/\*\*/g, '').replace(/<t:(\d+):f>/g, (_, t) => fmtDate(+t, true))))) : [h('span', { class: 'muted' }, 'Sin registros.')]));
  };
  main.append(tabsEl, area); await load('');
}

// ───────────── Estructura ─────────────
const TABS = [
  ['fichaje', 'Fichaje', 1, tabFichaje], ['coches', 'Coches', 1, tabCoches], ['tiempos', 'Tiempos', 1, tabTiempos],
  ['inventario', 'Inventario', 1, tabInventario], ['convenios', 'Convenios', 1, tabConvenios], ['tickets', 'Tickets', 1, tabTickets],
  ['eventos', 'Eventos', 4, tabEventos], ['admin', 'Administración', 4, tabAdmin], ['logs', 'Registros', 4, tabLogs],
];

async function render() {
  timers.forEach(clearInterval); timers = [];
  const key = (location.hash.slice(1) || 'fichaje');
  const tab = TABS.find((t) => t[0] === key && user.level >= t[2]) || TABS[0];
  const main = root.querySelector('.main');
  const side = root.querySelector('.side');
  side.querySelectorAll('button[data-k]').forEach((b) => b.classList.toggle('on', b.dataset.k === tab[0]));
  const fresh = h('div', { class: 'main' }, h('h2', {}, tab[1]));
  main.replaceWith(fresh);
  try { await tab[3](fresh); } catch (e) { fresh.append(h('div', { class: 'empty' }, e.message)); }
}

(async () => {
  const s = await me();
  user = s.user;
  document.getElementById('user').replaceChildren(userChip(user, s.dev));
  if (!user || user.level < 1) {
    root.replaceChildren(h('div', { class: 'gate' }, h('h2', {}, user ? 'Sin acceso' : 'Zona del equipo'),
      h('p', { class: 'muted' }, user ? 'Tu cuenta de Discord no tiene ninguno de los roles del equipo en el servidor. Si deberías tenerlo, pide a un encargado que te lo asigne y vuelve a entrar.' : 'Entra con tu cuenta de Discord para fichar y gestionar el circuito.'),
      user ? h('a', { class: 'btn ghost', href: '/' }, 'Volver a la web') : h('a', { class: 'btn', href: '/auth/login' }, 'Entrar con Discord')));
    return;
  }
  const visible = TABS.filter((t) => user.level >= t[2]);
  root.replaceChildren(h('div', { class: 'app' },
    h('aside', { class: 'side', 'aria-label': 'Secciones del panel' },
      visible.map((t, i) => [i && t[2] >= 4 && visible[i - 1][2] < 4 ? h('div', { class: 'sep' }) : null,
        h('button', { 'data-k': t[0], onclick: () => { location.hash = t[0]; } }, t[1])]),
      h('div', { style: 'margin-top:auto;padding:.8rem .6rem' }, h('span', { class: 'tag blue' }, user.roleLabel))),
    h('div', { class: 'main' })));
  addEventListener('hashchange', render);
  render();
})();
