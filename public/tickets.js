import { h, api, act, fmtDate } from './common.js';

let dlg;
// Abre el hilo de un ticket en una ventana; onChange se llama al responder o cerrar
export async function openTicket(id, onChange) {
  if (!dlg) { dlg = h('dialog'); document.body.append(dlg); dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); }
  const render = async () => {
    const { ticket, messages } = await api('/api/tickets/' + id);
    const box = h('textarea', { placeholder: 'Escribe una respuesta…', maxlength: 2000, 'aria-label': 'Respuesta' });
    dlg.replaceChildren(
      h('div', { class: 'dlg-h' },
        h('div', {}, h('h3', {}, `#${ticket.id} · ${ticket.subject}`), h('small', { class: 'muted' }, `${ticket.owner} · ${fmtDate(ticket.created_at)}`)),
        h('span', { class: 'tag ' + (ticket.status === 'abierto' ? '' : 'warn') }, ticket.status)),
      h('div', { class: 'dlg-b' }, messages.map((m) =>
        h('div', { class: 'msg' + (m.staff ? ' staff' : '') }, h('small', {}, `${m.name}${m.staff ? ' · equipo' : ''} · ${fmtDate(m.created_at)}`), h('div', {}, m.body)))),
      h('div', { class: 'dlg-f stack' },
        ticket.status === 'abierto' ? box : null,
        h('div', { class: 'row' },
          ticket.status === 'abierto' ? h('button', { class: 'btn', onclick: async () => {
            if (!box.value.trim()) return;
            if (await act(() => api(`/api/tickets/${id}/messages`, { method: 'POST', body: { body: box.value } }))) { onChange?.(); render(); }
          } }, 'Responder') : null,
          h('button', { class: 'btn ghost', onclick: async () => {
            if (await act(() => api('/api/tickets/' + id, { method: 'PATCH', body: { status: ticket.status === 'abierto' ? 'cerrado' : 'abierto' } }))) { onChange?.(); render(); }
          } }, ticket.status === 'abierto' ? 'Cerrar ticket' : 'Reabrir'),
          h('button', { class: 'btn ghost', style: 'margin-left:auto', onclick: () => dlg.close() }, 'Cerrar ventana'))));
  };
  await render();
  dlg.showModal();
}

export function ticketList(tickets, onChange, showOwner) {
  if (!tickets.length) return h('div', { class: 'empty' }, 'No hay tickets.');
  return h('div', { class: 'tlist' }, tickets.map((t) =>
    h('button', { class: 'titem', onclick: () => openTicket(t.id, onChange) },
      h('span', {}, h('b', {}, `#${t.id} · ${t.subject}`), h('small', {}, `${showOwner ? t.owner + ' · ' : ''}${fmtDate(t.updated_at)}`)),
      h('span', { class: 'tag ' + (t.status === 'abierto' ? '' : 'warn') }, t.status))));
}

export function ticketForm(onCreated) {
  const subject = h('input', { type: 'text', maxlength: 100, required: true, id: 'tk-subject' });
  const body = h('textarea', { maxlength: 2000, required: true, id: 'tk-body' });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const r = await act(() => api('/api/tickets', { method: 'POST', body: { subject: subject.value, body: body.value } }), 'Ticket abierto');
    if (r) { form.reset(); onCreated?.(r.id); }
  } },
    h('div', { class: 'field' }, h('label', { for: 'tk-subject' }, 'Asunto'), subject),
    h('div', { class: 'field' }, h('label', { for: 'tk-body' }, 'Cuéntanos qué necesitas'), body),
    h('button', { class: 'btn', type: 'submit' }, 'Abrir ticket'));
  return form;
}
