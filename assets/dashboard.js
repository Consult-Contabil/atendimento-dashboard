'use strict';
const state = {sector: 'Todos', view: 'pending', priority: false, topic: null, page: 0, consultant: null};
const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = value => value.toLocaleString('pt-BR', {maximumFractionDigits: 1});
const mins = value => {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value >= 60) {
    const total = Math.round(value);
    const hours = Math.floor(total / 60);
    const rem = total % 60;
    return rem ? hours + 'h ' + rem + 'min' : hours + 'h';
  }
  return num(value) + ' min';
};
const icon = (name, color) => '<span aria-hidden="true" class="glyph icon '+color+'">'+name+'</span>';
const pill = (value, color = '') => '<span class="pill '+color+'">'+esc(value)+'</span>';
const initials = name => (name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';

const METRIC_HELP = {
  pendingNow: 'Total de conversas abertas cuja última interação foi do cliente e ainda não receberam resposta humana. Acima de 15 min úteis entra em estado crítico.',
  activeNow: 'Conversas abertas que tiveram troca de mensagem na última hora e quantidade de consultores com atendimento visível.',
  firstMean: 'TME = Tempo Médio de Espera até a 1ª resposta humana no dia, contando apenas minutos dentro do expediente (seg.–sex., 7h30–17h30). Meta: até 10 min.',
  slaToday: 'SLA (Acordo de Nível de Serviço) é o prazo-alvo de até 15 min úteis para responder cada pedido do cliente. Mostra quantas respostas de hoje ficaram dentro desse prazo.'
};

function helpTip(label, text, alignRight = false) {
  if (!text) return '';
  return '<span class="help-tip' + (alignRight ? ' help-tip-right' : '') + '">' +
    '<button type="button" class="help-btn" aria-label="O que significa ' + esc(label) + '?" aria-expanded="false">?</button>' +
    '<span class="help-bubble" role="tooltip">' + esc(text) + '</span></span>';
}

function consultantButton(id, name, innerHtml = esc(name)) {
  const cleanName = name || 'Sem nome';
  const hasId = id !== null && id !== undefined && id !== '';
  if (!hasId) return innerHtml;
  return '<button type="button" class="consultant-link" data-consultant-id="' + esc(id) +
    '" data-consultant-name="' + esc(cleanName) + '" title="Ver atendimentos de ' + esc(cleanName) + '">' +
    innerHtml + '</button>';
}

function table(headers, rows, empty) {
  const head = headers.map(h => '<th scope="col">'+h+'</th>').join('');
  return '<table><thead><tr>'+head+'</tr></thead><tbody>'+(rows.length ? rows.map(row =>
    '<tr>'+row.map(cell => '<td>'+cell+'</td>').join('')+'</tr>').join('') :
    '<tr><td class="empty" colspan="'+headers.length+'">'+empty+'</td></tr>')+'</tbody></table>';
}

function pagerHtml(page, pages) {
  if (pages <= 1) return '';
  return '<div class="pager"><button type="button" data-page="-1" '+(page === 0 ? 'disabled' : '')+'>Anterior</button>' +
    '<span>Página '+(page+1)+' de '+pages+'</span>' +
    '<button type="button" data-page="1" '+(page+1 === pages ? 'disabled' : '')+'>Próxima</button></div>';
}

function kpi(label, symbol, color, value, detail, note, help = '', alignRight = false) {
  return '<article class="kpi"><div class="split"><h2 class="title-with-help"><span>' + esc(label) + '</span>' +
    helpTip(label, help, alignRight) + '</h2>' + icon(symbol, color) + '</div><div class="value-line"><strong>' +
    value + '</strong><span>' + detail + '</span></div><p>' + note + '</p></article>';
}

function renderAlertsStrip(signals) {
  $('alerts').innerHTML = signals.map(([symbol, color, title, description]) =>
    '<div>'+icon(symbol, color)+'<div><b>'+title+'</b><p>'+description+'</p></div></div>').join('');
}

function updateClearTopicButton() {
  $('clear-topic').hidden = !state.topic;
  $('clear-topic').textContent = state.topic ? state.topic + ' ×' : '';
  $('clear-topic').setAttribute('aria-label', 'Remover filtro de assunto');
}

function renderTopicsPanel(rows, periodLabel, showTrend = true) {
  const total = rows.reduce((n, t) => n + t.messages, 0);
  $('topics-period').textContent = periodLabel;
  $('topics-total').textContent = total + ' msgs';

  if (!rows.length) {
    $('topic-cloud').innerHTML = '<p class="empty">Sem assuntos identificados neste período.</p>';
    $('topics').innerHTML = '<p class="empty">Nenhum tema com ocorrências suficientes.</p>';
    return;
  }

  const maxMsgs = Math.max(...rows.map(t => t.messages), 1);
  const minMsgs = Math.min(...rows.map(t => t.messages), maxMsgs);
  const weightClass = count => {
    if (maxMsgs === minMsgs) return 'w-3';
    const ratio = (count - minMsgs) / (maxMsgs - minMsgs);
    if (ratio >= 0.75) return 'w-4';
    if (ratio >= 0.45) return 'w-3';
    if (ratio >= 0.2) return 'w-2';
    return 'w-1';
  };

  $('topic-cloud').innerHTML = rows.slice(0, 10).map(t =>
    '<button type="button" class="topic-word '+weightClass(t.messages)+'" data-topic="'+esc(t.topic)+'" aria-pressed="'+(state.topic===t.topic)+'">'+
    esc(t.topic)+'</button>').join('');

  $('topics').innerHTML = rows.slice(0, 5).map((t, index) => {
    let trend = '—';
    if (showTrend) {
      const change = t.previous ? (t.messages / t.previous - 1) * 100 : null;
      trend = change === null ? 'Novo' : (change > 0 ? '+' : '') + num(change) + '%';
    }
    const convCount = t.conversations instanceof Set ? t.conversations.size : (t.conversations ?? 0);
    return '<button type="button" class="topic" data-topic="'+esc(t.topic)+'" aria-pressed="'+(state.topic===t.topic)+'">' +
      '<span class="rank">'+String(index+1).padStart(2,'0')+'</span>' +
      '<span><b>'+esc(t.topic)+'</b><small>'+convCount+' conv. · '+t.messages+' msgs</small></span>' +
      '<span class="trend">'+trend+'</span></button>';
  }).join('');
}

function renderIdlePanel(items, emptyText) {
  $('idle-count').textContent = items.length + (items.length === 1 ? ' disponível' : ' disponíveis');
  if (!items.length) {
    $('idle-list').innerHTML = '<li class="empty">'+esc(emptyText)+'</li>';
    return;
  }
  $('idle-list').innerHTML = items.map(item => {
    const badgeColor = item.chats === 0 ? 'green' : 'neutral';
    const chatLabel = item.chats + (item.chats === 1 ? ' chat' : ' chats');
    return '<li>' +
      '<div class="person"><span class="avatar">'+esc(initials(item.name))+'</span>' +
      '<div>'+consultantButton(item.id, item.name, '<b>'+esc(item.name)+'</b>')+'<small>'+esc(item.sector ?? 'Sem setor')+' · '+esc(item.status)+'</small></div></div>' +
      '<div class="idle-right">'+pill(chatLabel, badgeColor)+'<span class="mono subnote">'+num(item.pct)+'% cap.</span></div>' +
      '</li>';
  }).join('');
}

function overview(d) {
  const late = d.pending.filter(s => s.wait > metrics.limit).length;
  const active = d.open.filter(s => s.lastMessage >= demo.now - 60).length;
  const avg = metrics.mean(d.firstToday), yesterday = metrics.mean(d.previous);
  const diff = avg === null || yesterday === null ? null : avg - yesterday;
  const delta = diff === null ? 'Sem comparação' : diff === 0 ? 'Igual a ontem' : mins(Math.abs(diff))+(diff < 0 ? ' mais rápida' : ' mais lenta')+' que ontem';
  const met = d.responses.filter(r => r.minutes <= metrics.limit).length;
  $('kpis').innerHTML = [
    kpi('Sem resposta agora','notifications_active','red',d.pending.length,late+' acima de 15 min','Maior espera útil · '+mins(d.pending.length ? Math.max(...d.pending.map(s=>s.wait)) : null), METRIC_HELP.pendingNow),
    kpi('Em atendimento ativo','forum','green',active,d.people.filter(p=>p.presence === 'Online').length+' online','Conversas abertas com troca na última hora', METRIC_HELP.activeNow),
    kpi('1ª resposta média (TME)','schedule','amber',mins(avg),'Meta 10 min','Mediana '+mins(metrics.median(d.firstToday))+' · '+delta, METRIC_HELP.firstMean, true),
    kpi('SLA cumprido hoje','verified','green',d.responses.length ? num(met*100/d.responses.length)+'%' : '—',met+' de '+d.responses.length,'Expediente seg.–sex., 7h30–17h30', METRIC_HELP.slaToday, true)
  ].join('');
  renderAlertsStrip([
    ['person_off','red',d.open.filter(s=>s.owner===null).length+' sem atendente','Conversas abertas sem responsável'],
    ['hourglass_empty','green',d.open.filter(s=>s.awaitingClient).length+' aguardando cliente','Equipe depende do retorno do cliente'],
    ['repeat','amber',[...d.contacts.values()].filter(n=>n>1).length+' recontatos · '+d.outside+' fora do horário','Clientes que voltaram e contatos fora do expediente']
  ]);
}

function queue(d) {
  const list = (state.view === 'pending' ? d.pending : d.today).filter(s =>
    (!state.priority || s.priority) && (!state.topic || demo.clients[s.client].topic === state.topic));
  const pending = s => s.end === null && s.wait !== null;
  list.sort((a,b) => Number(pending(b))-Number(pending(a)) || (pending(a) ? b.wait-a.wait : (b.end ?? demo.now)-(a.end ?? demo.now)));
  const perPage = 8;
  const pages = Math.ceil(list.length / perPage);
  state.page = Math.min(state.page, Math.max(0, pages-1));
  $('queue-count').textContent = list.length + (list.length === 1 ? ' conversa' : ' conversas');
  const rows = list.slice(state.page*perPage, (state.page+1)*perPage).map(s => {
    const c = demo.clients[s.client], owner = demo.staff[s.owner];
    const status = s.end !== null ? 'Encerrada' : s.awaitingClient ? 'Aguard. cliente' : s.wait === null ? 'Respondida' : s.wait > 15 ? 'Crítico' : s.wait >= 10 ? 'Atenção' : 'No prazo';
    const color = status === 'Crítico' ? 'red' : status === 'Atenção' ? 'amber' : 'green';
    const tags = [pill(c.topic, 'neutral'), s.priority && pill('Prioridade','amber'), s.friction && pill('Atrito','red'),
      d.contacts.get(s.client)>1 && pill('Recontato','neutral')].filter(Boolean).join('');
    return ['<b>'+esc(c.name)+'</b><span class="excerpt">'+esc(c.excerpt)+'</span><div class="tags">'+tags+'</div>',
      esc(c.sector),
      (owner ? consultantButton(owner.id, owner.name) : esc('Sem atendente'))+(s.transfers ? '<small>'+s.transfers+' transf.</small>' : ''),
      '<b class="mono">'+mins(s.wait)+'</b>',
      pill(status, color)];
  });
  $('queue-table').innerHTML = table(['Cliente / Assunto','Setor','Responsável','Espera útil','Situação SLA'], rows, 'Nenhuma conversa para estes filtros.') + pagerHtml(state.page, pages);
  updateClearTopicButton();
}

function team(d) {
  const withLoad = d.people.map(p => {
    const chats = d.open.filter(s => s.owner === p.id);
    const replies = d.responses.filter(r => r.agent === p.id);
    return {p, chats, replies, stalled: chats.filter(s => s.wait > metrics.limit).length};
  });
  const active = withLoad.filter(x => x.chats.length > 0).sort((a,b) => b.chats.length - a.chats.length || b.stalled - a.stalled);
  const shown = active.length ? active : withLoad;
  const totalOpen = withLoad.reduce((n, x) => n + x.chats.length, 0);
  $('team-meta').textContent = shown.length + ' consultores · ' + totalOpen + ' chats abertos';

  const rows = shown.map(({p, chats, replies, stalled}) => {
    const name = '<div class="person"><span class="avatar">'+esc(initials(p.name))+'</span><div>'+consultantButton(p.id, p.name, '<b>'+esc(p.name)+'</b>')+'<small>'+esc(p.presence)+'</small></div></div>';
    const pct = Math.min(100, Math.round(chats.length * 100 / p.capacity));
    return [name, esc(p.sector), '<span class="mono">'+chats.length+'</span>',
      stalled ? pill(stalled + ' parados', 'red') : '<span class="mono">0</span>',
      '<span class="mono">'+mins(metrics.mean(replies.map(r => r.minutes)))+'</span>',
      '<div class="capacity"><progress max="'+p.capacity+'" value="'+chats.length+'"></progress><span class="mono">'+pct+'%</span></div>'];
  });
  $('team-table').innerHTML = table(['Consultor','Setor','Em aberto','Parados','TME hoje','Capacidade'], rows, 'Sem consultores neste setor.');

  const idle = withLoad.filter(x => x.chats.length <= 2).sort((a,b) => a.chats.length - b.chats.length || a.p.name.localeCompare(b.p.name, 'pt-BR')).map(({p, chats}) => ({
    id: p.id,
    name: p.name,
    sector: p.sector,
    chats: chats.length,
    status: chats.length === 0 ? 'Livre' : 'Baixa carga',
    pct: Math.round(chats.length * 100 / p.capacity)
  }));
  renderIdlePanel(idle, 'Todos os consultores estão com carga regular.');
}

function getDemoTvModel(sector = 'Todos') {
  const sectors = ['Todos', ...[...new Set(demo.staff.map(p => p.sector))].sort((a, b) => a.localeCompare(b, 'pt-BR'))];
  const targetSector = sectors.includes(sector) ? sector : 'Todos';
  const d = metrics.forSector(targetSector);
  const met = d.responses.filter(r => r.minutes <= metrics.limit).length;

  const pendingSorted = [...d.pending].sort((a, b) => b.wait - a.wait);
  const queueItems = pendingSorted.map(s => {
    const c = demo.clients[s.client], owner = demo.staff[s.owner];
    const status = s.wait > 15 ? 'Crítico' : s.wait >= 10 ? 'Atenção' : 'No prazo';
    const statusColor = status === 'Crítico' ? 'red' : status === 'Atenção' ? 'amber' : 'green';
    return {
      client: c.name,
      topic: c.topic,
      sector: c.sector,
      owner: owner?.name ?? 'Sem atendente',
      wait: s.wait,
      status,
      statusColor,
      transfers: s.transfers,
      outsideHours: false
    };
  });

  const sectorSource = targetSector === 'Todos' ? metrics.forSector('Todos').open : d.open;
  const sectorMap = new Map();
  for (const s of sectorSource) {
    const key = demo.clients[s.client].sector;
    if (!sectorMap.has(key)) sectorMap.set(key, {sector: key, open: 0, pending: 0, late: 0, unknownWait: 0});
    const entry = sectorMap.get(key);
    entry.open++;
    if (s.wait !== null) {
      entry.pending++;
      if (s.wait > metrics.limit) entry.late++;
    }
  }
  const sectorSummary = [...sectorMap.values()].sort((a, b) => b.pending - a.pending || b.open - a.open || a.sector.localeCompare(b.sector, 'pt-BR'));

  const withLoad = d.people.map(p => {
    const chats = d.open.filter(s => s.owner === p.id);
    const replies = d.responses.filter(r => r.agent === p.id);
    return {p, chats, replies, stalled: chats.filter(s => s.wait > metrics.limit).length};
  });
  const activeTeam = withLoad.filter(x => x.chats.length > 0).sort((a, b) => b.chats.length - a.chats.length || b.stalled - a.stalled);
  const shownTeam = activeTeam.length ? activeTeam : withLoad;
  const teamItems = shownTeam.map(({p, chats, replies, stalled}) => ({
    name: p.name,
    sector: p.sector,
    open: chats.length,
    stalled,
    tme: metrics.mean(replies.map(r => r.minutes)),
    capacity: p.capacity,
    pct: Math.min(100, Math.round(chats.length * 100 / p.capacity))
  }));

  const idleItems = withLoad.filter(x => x.chats.length <= 2)
    .sort((a, b) => a.chats.length - b.chats.length || a.p.name.localeCompare(b.p.name, 'pt-BR'))
    .map(({p, chats}) => ({
      name: p.name,
      sector: p.sector,
      chats: chats.length,
      status: chats.length === 0 ? 'Livre' : 'Baixa carga',
      pct: Math.min(100, Math.round(chats.length * 100 / p.capacity))
    }));

  return {
    sectors,
    kpis: {
      pendingCount: d.pending.length,
      lateCount: d.pending.filter(s => s.wait > metrics.limit).length,
      maxWait: d.pending.length ? Math.max(...d.pending.map(s => s.wait)) : null,
      activeCount: d.open.filter(s => s.lastMessage >= demo.now - 60).length,
      openCount: d.open.length,
      activeConsultants: withLoad.filter(x => x.chats.length > 0).length,
      firstMean: metrics.mean(d.firstToday),
      firstMedian: metrics.median(d.firstToday),
      firstCount: d.firstToday.length,
      slaPct: d.responses.length ? Math.round(100 * met / d.responses.length) : null,
      slaMet: met,
      slaTotal: d.responses.length
    },
    signals: {
      noOwner: d.open.filter(s => s.owner === null).length,
      awaitingClient: d.open.filter(s => s.awaitingClient).length,
      thirdTitle: [...d.contacts.values()].filter(n => n > 1).length + ' recontatos · ' + d.outside + ' fora do horário',
      thirdSub: 'Clientes que voltaram e contatos fora do expediente'
    },
    queue: queueItems,
    sectorSummary,
    team: teamItems,
    idle: idleItems,
    topics: {
      periodLabel: 'Últimas 4h',
      showTrend: true,
      totalMessages: d.rows.reduce((n, t) => n + t.messages, 0),
      items: d.rows.map(t => ({
        topic: t.topic,
        messages: t.messages,
        conversations: t.conversations.size,
        previous: t.previous
      }))
    }
  };
}

function getTvModel(sector = 'Todos') {
  return live.enabled ? live.getTvModel(sector) : getDemoTvModel(sector);
}

function getDemoConsultantModal(consultant) {
  const allData = metrics.forSector('Todos');
  const person = allData.people.find(p => String(p.id) === String(consultant.id));
  const name = person?.name ?? consultant.name ?? 'Consultor';
  const sector = person?.sector ?? 'Sem setor';
  const chats = allData.open
    .filter(s => s.owner !== null && String(s.owner) === String(consultant.id))
    .sort((a, b) => Number(b.wait !== null) - Number(a.wait !== null) || (b.wait ?? -1) - (a.wait ?? -1) || (b.lastMessage ?? 0) - (a.lastMessage ?? 0));
  const pendingCount = chats.filter(s => s.wait !== null).length;
  const stalledCount = chats.filter(s => s.wait !== null && s.wait > metrics.limit).length;
  const replies = allData.responses.filter(r => String(r.agent) === String(consultant.id)).map(r => r.minutes);
  const rows = chats.map(s => {
    const c = demo.clients[s.client];
    const status = s.awaitingClient ? 'Aguard. cliente' : s.wait === null ? 'Respondida' : s.wait > 15 ? 'Crítico' : s.wait >= 10 ? 'Atenção' : 'No prazo';
    const color = status === 'Crítico' ? 'red' : status === 'Atenção' ? 'amber' : 'green';
    const tags = [
      pill(c.topic, 'neutral'),
      s.transfers > 0 && pill(s.transfers + ' transf.', 'neutral'),
      s.priority && pill('Prioridade', 'amber'),
      s.friction && pill('Atrito', 'red')
    ].filter(Boolean).join('');
    return [
      '<b>' + esc(c.name) + '</b><span class="excerpt">' + esc(c.excerpt) + '</span><div class="tags">' + tags + '</div>',
      esc(c.sector),
      '<b class="mono">' + mins(s.wait) + '</b>',
      pill(status, color)
    ];
  });
  return {
    name,
    meta: sector + (person?.presence ? ' · ' + person.presence : ''),
    openCount: chats.length,
    pendingCount,
    stalledCount,
    tme: metrics.mean(replies),
    rows
  };
}

function renderConsultantModal(model) {
  const modal = $('consultant-modal');
  if (!modal) return;
  if (!state.consultant || !model) {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    return;
  }
  $('consultant-modal-avatar').textContent = initials(model.name);
  $('consultant-modal-title').textContent = model.name;
  $('consultant-modal-meta').textContent = model.meta || 'Sem setor';
  $('consultant-modal-summary').innerHTML = [
    pill(model.openCount + (model.openCount === 1 ? ' em aberto' : ' em aberto'), 'neutral'),
    pill(model.pendingCount + (model.pendingCount === 1 ? ' pendente' : ' pendentes'), model.pendingCount ? 'amber' : 'green'),
    pill(model.stalledCount + (model.stalledCount === 1 ? ' parado (>15m)' : ' parados (>15m)'), model.stalledCount ? 'red' : 'green'),
    pill('TME hoje: ' + mins(model.tme), 'neutral')
  ].join('');
  $('consultant-modal-body').innerHTML = table(
    ['Cliente / Assunto', 'Setor', 'Espera útil', 'Situação SLA'],
    model.rows,
    'Nenhum atendimento em aberto atribuído a este consultor agora.'
  );
  modal.hidden = false;
  document.body.classList.add('modal-open');
}

function renderCurrentConsultantModal() {
  if (!state.consultant) {
    renderConsultantModal(null);
    return;
  }
  const model = live.enabled ? live.getConsultantModal(state.consultant) : getDemoConsultantModal(state.consultant);
  renderConsultantModal(model);
}

let lastModalTrigger = null;

function closeHelpTips(except = null) {
  document.querySelectorAll('.help-tip.help-open').forEach(tip => {
    if (tip !== except) {
      tip.classList.remove('help-open');
      tip.querySelector('.help-btn')?.setAttribute('aria-expanded', 'false');
    }
  });
}

function closeConsultantModal() {
  state.consultant = null;
  renderConsultantModal(null);
  if (lastModalTrigger?.isConnected) lastModalTrigger.focus();
  lastModalTrigger = null;
}

function closeMobileSidebar() {
  document.body.classList.remove('sidebar-open');
  const backdrop = $('sidebar-backdrop');
  if (backdrop) backdrop.hidden = true;
}

function render() {
  if (live.enabled) { live.render(); return; }
  const d = metrics.forSector(state.sector);
  overview(d);
  queue(d);
  renderTopicsPanel(d.rows, 'Últimas 4h · clique para filtrar a fila.', true);
  team(d);
  for (const key of ['sector','view']) document.querySelectorAll('[data-'+key+']').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[key]===state[key])));
  $('priority').setAttribute('aria-pressed', String(state.priority));
  renderCurrentConsultantModal();
}

if (live.enabled) live.init();
else $('sectors').innerHTML = ['Todos',...[...new Set(demo.staff.map(p=>p.sector))].sort((a,b)=>a.localeCompare(b,'pt-BR'))].map(s=>'<button type="button" data-sector="'+esc(s)+'">'+(s==='Todos'?'Todos os setores':esc(s))+'</button>').join('');

$('nav-dashboard')?.addEventListener('click', () => {
  closeMobileSidebar();
  if (typeof tv !== 'undefined' && tv.isActive()) tv.close();
});

$('nav-tv')?.addEventListener('click', () => {
  closeMobileSidebar();
  if (typeof tv !== 'undefined') tv.open(state.sector);
});

$('sidebar-toggle')?.addEventListener('click', () => {
  if (window.matchMedia('(max-width: 980px)').matches) {
    const open = document.body.classList.toggle('sidebar-open');
    const backdrop = $('sidebar-backdrop');
    if (backdrop) backdrop.hidden = !open;
  } else {
    document.body.classList.toggle('sidebar-collapsed');
  }
});

$('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (state.consultant) {
    closeConsultantModal();
    return;
  }
  if (document.querySelector('.help-tip.help-open')) {
    closeHelpTips();
  }
});

document.addEventListener('click', event => {
  const helpBtn = event.target.closest('.help-btn');
  if (helpBtn) {
    const tip = helpBtn.closest('.help-tip');
    const willOpen = !tip.classList.contains('help-open');
    closeHelpTips(tip);
    tip.classList.toggle('help-open', willOpen);
    helpBtn.setAttribute('aria-expanded', String(willOpen));
    return;
  }
  if (!event.target.closest('.help-tip')) {
    closeHelpTips();
  }

  if (event.target === $('consultant-modal') || event.target.closest('#consultant-modal-close')) {
    closeConsultantModal();
    return;
  }

  const consultantBtn = event.target.closest('[data-consultant-id]');
  if (consultantBtn) {
    lastModalTrigger = consultantBtn;
    state.consultant = {
      id: consultantBtn.dataset.consultantId,
      name: consultantBtn.dataset.consultantName || ''
    };
    renderCurrentConsultantModal();
    $('consultant-modal-close')?.focus();
    return;
  }

  const b = event.target.closest('button');
  if (!b) return;
  if (b.dataset.sector) { state.sector = b.dataset.sector; state.topic = null; }
  else if (b.dataset.view) state.view = b.dataset.view;
  else if (b.dataset.topic) state.topic = state.topic === b.dataset.topic ? null : b.dataset.topic;
  else if (b.dataset.page) { state.page += Number(b.dataset.page); render(); document.querySelector('[data-page]:not(:disabled)')?.focus(); return; }
  else if (b.id === 'priority') state.priority = !state.priority;
  else if (b.id === 'clear-topic') state.topic = null;
  else return;
  state.page = 0;
  render();
  if (b.dataset.topic) [...document.querySelectorAll('[data-topic]')].find(t => t.dataset.topic === b.dataset.topic)?.focus();
});

render();
