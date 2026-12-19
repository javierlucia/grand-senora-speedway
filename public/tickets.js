import { h, api, act, fmtDate } from './common.js';

const CATS = { soporte: 'Soporte', reserva: 'Reservas' };
let dlg, poll;

// Abre el hilo de un ticket. Mientras está abierto se refresca solo (trae lo escrito en Discord).
export async function openTicket(id, onChange) {
  if (!dlg) {
    dlg = h('dialog');
    document.body.append(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { clearInterval(poll); onChange?.(); });
  }
  clearInterval(poll);
  const box = h('textarea', { placeholder: 'Escribe una respuesta…', maxlength: 2000, 'aria-label': 'Respuesta' });
  const head = h('div', { class: 'dlg-h' });
  const body = h('div', { class: 'dlg-b' });
  const foot = h('div', { class: 'dlg-f stack' });
  let shown = '', status = '';

  const send = async () => {
    if (!box.value.trim()) return;
    if (await act(() => api(`/api/tickets/${id}/messages`, { method: 'POST', body: { body: box.value } }))) { box.value = ''; await load(true); body.scrollTop = body.scrollHeight; }
  };
  const toggle = (t) => async () => {
    if (await act(() => api('/api/tickets/' + id, { method: 'PATCH', body: { status: t.status === 'abierto' ? 'cerrado' : 'abierto' } }))) load(true);
  };

  const load = async (force) => {
    const { ticket, messages } = await api('/api/tickets/' + id);
    head.replaceChildren(
      h('div', {}, h('h3', {}, `#${ticket.id} · ${ticket.subject}`),
        h('small', { class: 'muted' }, `${CATS[ticket.category] || 'Soporte'} · ${ticket.owner} · ${fmtDate(ticket.created_at)}`),
        ticket.discord_url ? h('div', {}, h('a', { href: ticket.discord_url, target: '_blank', rel: 'noopener', class: 'muted', style: 'font-size:.82rem' }, 'Abrir el canal en Discord ↗')) : null),
      h('span', { class: 'tag ' + (ticket.status === 'abierto' ? '' : 'warn') }, ticket.status));
    const sig = messages.map((m) => m.id).join(',');
    if (force || sig !== shown) {
      const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
      body.replaceChildren(...messages.map((m) => h('div', { class: 'msg' + (m.staff ? ' staff' : '') },
        h('small', {}, `${m.name}${m.staff ? ' · equipo' : ''} · ${fmtDate(m.created_at)}${m.source === 'discord' ? ' · Discord' : ''}`), h('div', {}, m.body))));
      if (atEnd || !shown) body.scrollTop = body.scrollHeight;
      shown = sig;
    }
    if (ticket.status !== status) { // el pie solo se rehace si cambia el estado, para no perder lo que se está escribiendo
      status = ticket.status;
      foot.replaceChildren(
        ticket.status === 'abierto' ? box : null,
        h('div', { class: 'row' },
          ticket.status === 'abierto' ? h('button', { class: 'btn', onclick: send }, 'Responder') : null,
          h('button', { class: 'btn ghost', onclick: toggle(ticket) }, ticket.status === 'abierto' ? 'Cerrar ticket' : 'Reabrir'),
          h('button', { class: 'btn ghost', style: 'margin-left:auto', onclick: () => dlg.close() }, 'Cerrar ventana')));
    }
  };

  dlg.replaceChildren(head, body, foot);
  await load(true);
  dlg.showModal();
  body.scrollTop = body.scrollHeight; // abre en el último mensaje (antes de mostrarse no hay altura que medir)
  poll = setInterval(() => { if (!document.hidden) load(false).catch(() => {}); }, 6000);
}

export function ticketList(tickets, onChange, showOwner) {
  if (!tickets.length) return h('div', { class: 'empty' }, 'No hay tickets.');
  return h('div', { class: 'tlist' }, tickets.map((t) =>
    h('button', { class: 'titem', onclick: () => openTicket(t.id, onChange) },
      h('span', {}, h('b', {}, `#${t.id} · ${t.subject}`), h('small', {}, `${CATS[t.category] || 'Soporte'} · ${showOwner ? t.owner + ' · ' : ''}${fmtDate(t.updated_at)}`)),
      h('span', { class: 'tag ' + (t.status === 'abierto' ? '' : 'warn') }, t.status))));
}

export function ticketForm(onCreated) {
  const category = h('select', { id: 'tk-cat' }, Object.entries(CATS).map(([k, v]) => h('option', { value: k }, v)));
  const subject = h('input', { type: 'text', maxlength: 100, required: true, id: 'tk-subject' });
  const body = h('textarea', { maxlength: 2000, required: true, id: 'tk-body' });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const r = await act(() => api('/api/tickets', { method: 'POST', body: { category: category.value, subject: subject.value, body: body.value } }), 'Ticket abierto');
    if (r) { form.reset(); onCreated?.(r.id); }
  } },
    h('div', { class: 'field' }, h('label', { for: 'tk-cat' }, 'Tipo'), category),
    h('div', { class: 'field' }, h('label', { for: 'tk-subject' }, 'Asunto'), subject),
    h('div', { class: 'field' }, h('label', { for: 'tk-body' }, 'Cuéntanos qué necesitas'), body),
    h('button', { class: 'btn', type: 'submit' }, 'Abrir ticket'));
  return form;
}
