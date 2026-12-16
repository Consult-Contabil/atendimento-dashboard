'use strict';
const state = {sector: 'Todos', view: 'pending', priority: false, topic: null, consultant: null};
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

const HELP_SVG = '<svg class="help-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.8 5.9a2.2 2.2 0 1 1 3.4 1.85c-.75.5-1.2 1-1.2 1.95"/><circle cx="8" cy="12.1" r=".9" fill="currentColor" stroke="none"/></svg>';

function helpTip(label, text, alignRight = false) {
  if (!text) return '';
  return '<span class="help-tip' + (alignRight ? ' help-tip-right' : '') + '">' +
    '<button type="button" class="help-btn" aria-label="O que significa ' + esc(label) + '?" aria-expanded="false">' + HELP_SVG + '</button>' +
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

const sectionSlider = (() => {
  const SLIDE_INTERVAL_MS = 10_000;
  const PROGRESS_TICK_MS = 100;
  const CONFIG = {
    queue: {bodyId: 'queue-table', ctrlId: 'queue-slide-ctrl', progressId: 'queue-progress', panelSelector: '.panel.queue', isTable: true, defaultRowHeight: 58, fallbackPerPage: 6},
    team: {bodyId: 'team-table', ctrlId: 'team-slide-ctrl', progressId: 'team-progress', panelSelector: '.panel.team', isTable: true, defaultRowHeight: 48, fallbackPerPage: 6},
    topics: {bodyId: 'topics', ctrlId: 'topics-slide-ctrl', progressId: 'topics-progress', panelSelector: '.panel.topics', isTable: false, defaultRowHeight: 50, fallbackPerPage: 5},
    idle: {bodyId: 'idle-body', listId: 'idle-list', ctrlId: 'idle-slide-ctrl', progressId: 'idle-progress', panelSelector: '.panel.idle', isTable: false, defaultRowHeight: 52, fallbackPerPage: 6}
  };

  const sections = {};
  for (const [name, cfg] of Object.entries(CONFIG)) {
    sections[name] = {
      items: [],
      renderSlice: null,
      page: 0,
      perPage: cfg.fallbackPerPage,
      pages: 1,
      hovered: false,
      elapsed: 0,
      lastTick: Date.now(),
      lastRowHeight: cfg.defaultRowHeight
    };
  }

  let globalPaused = false;
  let initialized = false;
  let refitRaf = null;

  const isSingleScreenMode = () => window.matchMedia('(min-width: 921px) and (min-height: 560px)').matches;

  function syncGlobalPauseUi() {
    const btn = $('slide-pause');
    if (!btn) return;
    const workspace = document.querySelector('.workspace');
    const hasSlides = Object.values(sections).some(s => s.pages > 1);
    btn.hidden = !hasSlides || Boolean(workspace?.hidden);
    btn.setAttribute('aria-pressed', String(globalPaused));
    const pauseIcon = $('slide-icon-pause');
    const playIcon = $('slide-icon-play');
    const label = $('slide-pause-label');
    if (pauseIcon) pauseIcon.hidden = globalPaused;
    if (playIcon) playIcon.hidden = !globalPaused;
    if (label) label.textContent = globalPaused ? 'Pausado' : 'Slides';
  }

  function renderControls(name) {
    const cfg = CONFIG[name];
    const sec = sections[name];
    const ctrlEl = $(cfg.ctrlId);
    const progressEl = $(cfg.progressId);
    if (!ctrlEl || !progressEl) return;

    if (sec.pages <= 1) {
      ctrlEl.hidden = true;
      ctrlEl.innerHTML = '';
      progressEl.hidden = true;
      progressEl.value = 0;
      return;
    }

    const dots = sec.pages <= 6
      ? '<span class="slide-dots">' + Array.from({length: sec.pages}, (_, i) =>
          '<button type="button" class="slide-dot" data-slide-section="' + name + '" data-slide-to="' + i +
          '" aria-label="Slide ' + (i + 1) + ' de ' + sec.pages + '" aria-selected="' + (i === sec.page) + '"></button>'
        ).join('') + '</span>'
      : '';

    ctrlEl.innerHTML =
      '<button type="button" class="slide-nav" data-slide-section="' + name + '" data-slide-dir="-1" aria-label="Slide anterior">&#8249;</button>' +
      dots +
      '<span class="slide-counter mono">' + (sec.page + 1) + '/' + sec.pages + '</span>' +
      '<button type="button" class="slide-nav" data-slide-section="' + name + '" data-slide-dir="1" aria-label="Próximo slide">&#8250;</button>';
    ctrlEl.hidden = false;
    progressEl.hidden = false;
    progressEl.value = Math.min(100, (sec.elapsed / SLIDE_INTERVAL_MS) * 100);
  }

  function triggerAnimation(name) {
    const cfg = CONFIG[name];
    const bodyEl = $(cfg.bodyId);
    if (!bodyEl) return;
    const target = cfg.isTable ? bodyEl.querySelector('tbody') : (cfg.listId ? $(cfg.listId) : bodyEl);
    if (!target) return;
    target.classList.remove('slide-animate');
    void target.offsetWidth;
    target.classList.add('slide-animate');
  }

  function fitAndRender(name, animate = false) {
    const cfg = CONFIG[name];
    const sec = sections[name];
    if (!sec.renderSlice) return;

    const items = sec.items;
    const bodyEl = $(cfg.bodyId);
    const singleScreen = isSingleScreenMode();

    if (!items.length) {
      sec.perPage = cfg.fallbackPerPage;
      sec.pages = 1;
      sec.page = 0;
      sec.elapsed = 0;
      sec.renderSlice([], 0);
      renderControls(name);
      syncGlobalPauseUi();
      return;
    }

    if (!singleScreen || !bodyEl || bodyEl.clientHeight <= 0) {
      sec.perPage = cfg.fallbackPerPage;
      sec.pages = Math.max(1, Math.ceil(items.length / sec.perPage));
      sec.page = Math.max(0, Math.min(sec.page, sec.pages - 1));
      const offset = sec.page * sec.perPage;
      sec.renderSlice(items.slice(offset, offset + sec.perPage), offset);
      if (animate && sec.pages > 1) triggerAnimation(name);
      renderControls(name);
      syncGlobalPauseUi();
      return;
    }

    const rowSelector = cfg.isTable ? 'tbody tr' : (cfg.listId ? 'li' : '.topic');
    const existingTheadH = cfg.isTable ? (bodyEl.querySelector('thead')?.getBoundingClientRect().height || 26) : 0;
    const availEst = Math.max(1, bodyEl.clientHeight - existingTheadH);
    let perPage = Math.max(1, Math.floor(availEst / Math.max(24, sec.lastRowHeight)));
    let pages = Math.max(1, Math.ceil(items.length / perPage));
    sec.page = Math.max(0, Math.min(sec.page, pages - 1));
    let offset = sec.page * perPage;
    sec.renderSlice(items.slice(offset, offset + perPage), offset);

    const renderedRows = [...bodyEl.querySelectorAll(rowSelector)];
    const actualTheadH = cfg.isTable ? (bodyEl.querySelector('thead')?.getBoundingClientRect().height || existingTheadH) : 0;
    const maxRowH = renderedRows.length
      ? Math.max(...renderedRows.map(el => el.getBoundingClientRect().height))
      : sec.lastRowHeight;
    if (renderedRows.length && maxRowH > 0) {
      sec.lastRowHeight = Math.max(24, Math.ceil(maxRowH));
    }

    const exactPerPage = Math.max(1, Math.floor((bodyEl.clientHeight - actualTheadH) / Math.max(24, maxRowH)));
    if (exactPerPage !== perPage) {
      perPage = exactPerPage;
      pages = Math.max(1, Math.ceil(items.length / perPage));
      sec.page = Math.max(0, Math.min(sec.page, pages - 1));
      offset = sec.page * perPage;
      sec.renderSlice(items.slice(offset, offset + perPage), offset);
    }

    while (perPage > 1 && bodyEl.scrollHeight > bodyEl.clientHeight + 1) {
      perPage -= 1;
      pages = Math.max(1, Math.ceil(items.length / perPage));
      sec.page = Math.max(0, Math.min(sec.page, pages - 1));
      offset = sec.page * perPage;
      sec.renderSlice(items.slice(offset, offset + perPage), offset);
    }

    sec.perPage = perPage;
    sec.pages = pages;
    if (sec.pages <= 1) sec.elapsed = 0;

    if (animate && sec.pages > 1) triggerAnimation(name);
    renderControls(name);
    syncGlobalPauseUi();
  }

  function ensureInit() {
    if (initialized) return;
    initialized = true;

    for (const [name, cfg] of Object.entries(CONFIG)) {
      const panel = document.querySelector(cfg.panelSelector);
      if (!panel) continue;
      panel.addEventListener('mouseenter', () => {
        sections[name].hovered = true;
      });
      panel.addEventListener('mouseleave', () => {
        sections[name].hovered = false;
        sections[name].lastTick = Date.now();
      });
      panel.addEventListener('focusin', () => {
        sections[name].hovered = true;
      });
      panel.addEventListener('focusout', event => {
        if (!panel.contains(event.relatedTarget)) {
          sections[name].hovered = false;
          sections[name].lastTick = Date.now();
        }
      });
    }

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => scheduleRefit());
      for (const cfg of Object.values(CONFIG)) {
        const bodyEl = $(cfg.bodyId);
        if (bodyEl) ro.observe(bodyEl);
      }
    }
    window.addEventListener('resize', () => scheduleRefit());
    document.fonts?.ready?.then(() => refitAll());

    setInterval(tick, PROGRESS_TICK_MS);
  }

  function scheduleRefit() {
    if (refitRaf !== null) return;
    refitRaf = requestAnimationFrame(() => {
      refitRaf = null;
      refitAll();
    });
  }

  function tick() {
    const now = Date.now();
    const modalOpen = Boolean(state.consultant);
    if (globalPaused || modalOpen || document.hidden) {
      for (const sec of Object.values(sections)) sec.lastTick = now;
      return;
    }

    for (const [name, sec] of Object.entries(sections)) {
      if (sec.pages <= 1) {
        sec.lastTick = now;
        continue;
      }
      if (sec.hovered) {
        sec.lastTick = now;
        continue;
      }
      sec.elapsed += Math.max(0, now - sec.lastTick);
      sec.lastTick = now;
      const progressEl = $(CONFIG[name].progressId);
      if (progressEl) {
        progressEl.value = Math.min(100, (sec.elapsed / SLIDE_INTERVAL_MS) * 100);
      }
      if (sec.elapsed >= SLIDE_INTERVAL_MS) {
        sec.elapsed = 0;
        sec.page = (sec.page + 1) % sec.pages;
        fitAndRender(name, true);
      }
    }
  }

  function setSection(name, items, renderSlice, resetPage = false) {
    ensureInit();
    const sec = sections[name];
    if (!sec) return;
    sec.items = items;
    sec.renderSlice = renderSlice;
    if (resetPage) {
      sec.page = 0;
      sec.elapsed = 0;
    }
    sec.lastTick = Date.now();
    fitAndRender(name, false);
  }

  function goTo(name, targetPage) {
    const sec = sections[name];
    if (!sec || sec.pages <= 1) return;
    sec.page = ((targetPage % sec.pages) + sec.pages) % sec.pages;
    sec.elapsed = 0;
    sec.lastTick = Date.now();
    fitAndRender(name, true);
  }

  function step(name, dir) {
    const sec = sections[name];
    if (!sec) return;
    goTo(name, sec.page + dir);
  }

  function resetPage(name) {
    const sec = sections[name];
    if (!sec) return;
    sec.page = 0;
    sec.elapsed = 0;
    sec.lastTick = Date.now();
  }

  function resetAll() {
    for (const name of Object.keys(sections)) resetPage(name);
  }

  function refitAll() {
    for (const name of Object.keys(sections)) {
      if (sections[name].renderSlice) fitAndRender(name, false);
    }
  }

  function toggleGlobalPause() {
    globalPaused = !globalPaused;
    const now = Date.now();
    for (const sec of Object.values(sections)) sec.lastTick = now;
    syncGlobalPauseUi();
  }

  return {setSection, goTo, step, resetPage, resetAll, refitAll, toggleGlobalPause};
})();

function kpi(label, symbol, color, value, detail, note, help = '', alignRight = false) {
  return '<article class="kpi"><div class="split"><h2 class="title-with-help"><span>' + esc(label) + '</span>' +
    helpTip(label, help, alignRight) + '</h2>' + icon(symbol, color) + '</div><div class="value-line"><strong>' +
    value + '</strong><span>' + detail + '</span></div><p>' + note + '</p></article>';
}

function renderAlertsStrip(signals) {
  $('alerts').innerHTML = signals.map(([symbol, color, title, description]) =>
    '<div title="' + esc(description) + '">' + icon(symbol, color) + '<div><b>' + title + '</b></div></div>').join('');
}

function updateClearTopicButton() {
  $('clear-topic').hidden = !state.topic;
  $('clear-topic').textContent = state.topic ? state.topic + ' ×' : '';
  $('clear-topic').setAttribute('aria-label', 'Remover filtro de assunto');
}

function renderQueuePanel(rows, emptyText) {
  sectionSlider.setSection('queue', rows, slice => {
    $('queue-table').innerHTML = table(
      ['Cliente / Assunto', 'Setor', 'Responsável', 'Espera útil', 'Situação SLA'],
      slice,
      emptyText
    );
  });
}

function renderTeamPanel(rows, emptyText) {
  sectionSlider.setSection('team', rows, slice => {
    $('team-table').innerHTML = table(
      ['Consultor', 'Setor', 'Em aberto', 'Parados', 'TME hoje', 'Capacidade'],
      slice,
      emptyText
    );
  });
}

function renderTopicsPanel(rows, periodTag, showTrend = true) {
  const total = rows.reduce((n, t) => n + t.messages, 0);
  $('topics-total').textContent = (periodTag ? periodTag + ' · ' : '') + total + ' msgs';

  if (!rows.length) {
    $('topic-cloud').innerHTML = '<p class="empty">Sem assuntos identificados neste período.</p>';
    sectionSlider.setSection('topics', [], () => {
      $('topics').innerHTML = '<p class="empty">Nenhum tema com ocorrências suficientes.</p>';
    });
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

  const topRows = rows.slice(0, 5);
  sectionSlider.setSection('topics', topRows, (slice, offset) => {
    $('topics').innerHTML = slice.map((t, index) => {
      let trend = '—';
      if (showTrend) {
        const change = t.previous ? (t.messages / t.previous - 1) * 100 : null;
        trend = change === null ? 'Novo' : (change > 0 ? '+' : '') + num(change) + '%';
      }
      const convCount = t.conversations instanceof Set ? t.conversations.size : (t.conversations ?? 0);
      return '<button type="button" class="topic" data-topic="'+esc(t.topic)+'" aria-pressed="'+(state.topic===t.topic)+'">' +
        '<span class="rank">'+String(offset + index + 1).padStart(2,'0')+'</span>' +
        '<span class="truncate"><b>'+esc(t.topic)+'</b><small>'+convCount+' conv. · '+t.messages+' msgs</small></span>' +
        '<span class="trend">'+trend+'</span></button>';
    }).join('');
  });
}

function renderIdlePanel(items, emptyText) {
  $('idle-count').textContent = items.length + (items.length === 1 ? ' disponível' : ' disponíveis');
  sectionSlider.setSection('idle', items, slice => {
    if (!slice.length) {
      $('idle-list').innerHTML = '<li class="empty">'+esc(emptyText)+'</li>';
      return;
    }
    $('idle-list').innerHTML = slice.map(item => {
      const badgeColor = item.chats === 0 ? 'green' : 'neutral';
      const chatLabel = item.chats + (item.chats === 1 ? ' chat' : ' chats');
      return '<li>' +
        '<div class="person"><span class="avatar">'+esc(initials(item.name))+'</span>' +
        '<div>'+consultantButton(item.id, item.name, '<b>'+esc(item.name)+'</b>')+'<small class="truncate">'+esc(item.sector ?? 'Sem setor')+' · '+esc(item.status)+'</small></div></div>' +
        '<div class="idle-right">'+pill(chatLabel, badgeColor)+'<span class="mono subnote">'+num(item.pct)+'% cap.</span></div>' +
        '</li>';
    }).join('');
  });
}

function overview(d) {
  const late = d.pending.filter(s => s.wait > metrics.limit).length;
  const active = d.open.filter(s => s.lastMessage >= demo.now - 60).length;
  const activeConsultants = new Set(d.open.map(s => s.owner).filter(id => id !== null)).size;
  const avg = metrics.mean(d.firstToday), yesterday = metrics.mean(d.previous);
  const diff = avg === null || yesterday === null ? null : avg - yesterday;
  const delta = diff === null ? 'Sem comparação' : diff === 0 ? 'Igual a ontem' : mins(Math.abs(diff))+(diff < 0 ? ' mais rápida' : ' mais lenta')+' que ontem';
  const met = d.responses.filter(r => r.minutes <= metrics.limit).length;
  $('kpis').innerHTML = [
    kpi('Sem resposta agora','notifications_active','red',d.pending.length,late+' acima de 15 min','Maior espera · '+mins(d.pending.length ? Math.max(...d.pending.map(s=>s.wait)) : null), METRIC_HELP.pendingNow),
    kpi('Em atendimento ativo','forum','green',active,d.people.filter(p=>p.presence === 'Online').length+' online',activeConsultants+' consultores ativos', METRIC_HELP.activeNow),
    kpi('1ª resposta média (TME)','schedule','amber',mins(avg),'Meta 10 min','Mediana '+mins(metrics.median(d.firstToday))+' · '+delta, METRIC_HELP.firstMean, true),
    kpi('SLA cumprido hoje','verified','green',d.responses.length ? num(met*100/d.responses.length)+'%' : '—',met+' de '+d.responses.length,'Meta: até 15 min úteis', METRIC_HELP.slaToday, true)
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
  $('queue-count').textContent = list.length + (list.length === 1 ? ' conversa' : ' conversas');
  const rows = list.map(s => {
    const c = demo.clients[s.client], owner = demo.staff[s.owner];
    const status = s.end !== null ? 'Encerrada' : s.awaitingClient ? 'Aguard. cliente' : s.wait === null ? 'Respondida' : s.wait > 15 ? 'Crítico' : s.wait >= 10 ? 'Atenção' : 'No prazo';
    const color = status === 'Crítico' ? 'red' : status === 'Atenção' ? 'amber' : 'green';
    const tags = [pill(c.topic, 'neutral'), s.priority && pill('Prioridade','amber'), s.friction && pill('Atrito','red'),
      d.contacts.get(s.client)>1 && pill('Recontato','neutral')].filter(Boolean).join('');
    const ownerHtml = owner ? consultantButton(owner.id, owner.name) : esc('Sem atendente');
    return ['<b class="truncate" title="'+esc(c.name)+'">'+esc(c.name)+'</b><div class="tags">'+tags+'</div>',
      '<span class="truncate">'+esc(c.sector)+'</span>',
      ownerHtml+(s.transfers ? '<small class="truncate">'+s.transfers+' transf.</small>' : ''),
      '<b class="mono">'+mins(s.wait)+'</b>',
      pill(status, color)];
  });
  renderQueuePanel(rows, 'Nenhuma conversa para estes filtros.');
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
    const name = '<div class="person" title="'+esc(p.name+' · '+p.presence)+'"><span class="avatar">'+esc(initials(p.name))+'</span><div>'+consultantButton(p.id, p.name, '<b>'+esc(p.name)+'</b>')+'</div></div>';
    const pct = Math.min(100, Math.round(chats.length * 100 / p.capacity));
    return [name, '<span class="truncate">'+esc(p.sector)+'</span>', '<span class="mono">'+chats.length+'</span>',
      stalled ? pill(stalled + ' parados', 'red') : '<span class="mono">0</span>',
      '<span class="mono">'+mins(metrics.mean(replies.map(r => r.minutes)))+'</span>',
      '<div class="capacity"><progress max="'+p.capacity+'" value="'+chats.length+'"></progress><span class="mono">'+pct+'%</span></div>'];
  });
  renderTeamPanel(rows, 'Sem consultores neste setor.');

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
    pill(model.openCount + ' em aberto', 'neutral'),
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

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

document.addEventListener('fullscreenchange', () => {
  const btn = $('fullscreen-btn');
  if (btn) btn.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
});

function render() {
  if (live.enabled) { live.render(); return; }
  const d = metrics.forSector(state.sector);
  overview(d);
  queue(d);
  renderTopicsPanel(d.rows, '4h', true);
  team(d);
  for (const key of ['sector','view']) document.querySelectorAll('[data-'+key+']').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[key]===state[key])));
  $('priority').setAttribute('aria-pressed', String(state.priority));
  renderCurrentConsultantModal();
}

if (live.enabled) live.init();
else $('sectors').innerHTML = ['Todos',...[...new Set(demo.staff.map(p=>p.sector))].sort((a,b)=>a.localeCompare(b,'pt-BR'))].map(s=>'<button type="button" data-sector="'+esc(s)+'">'+(s==='Todos'?'Todos os setores':esc(s))+'</button>').join('');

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
  if (b.id === 'slide-pause') { sectionSlider.toggleGlobalPause(); return; }
  if (b.id === 'fullscreen-btn') { toggleFullscreen(); return; }
  if (b.dataset.slideDir) { sectionSlider.step(b.dataset.slideSection, Number(b.dataset.slideDir)); return; }
  if (b.dataset.slideTo !== undefined) { sectionSlider.goTo(b.dataset.slideSection, Number(b.dataset.slideTo)); return; }

  if (b.dataset.sector) {
    state.sector = b.dataset.sector;
    state.topic = null;
    sectionSlider.resetAll();
  } else if (b.dataset.view) {
    state.view = b.dataset.view;
    sectionSlider.resetPage('queue');
  } else if (b.dataset.topic) {
    state.topic = state.topic === b.dataset.topic ? null : b.dataset.topic;
    sectionSlider.resetPage('queue');
  } else if (b.id === 'priority') {
    state.priority = !state.priority;
    sectionSlider.resetPage('queue');
  } else if (b.id === 'clear-topic') {
    state.topic = null;
    sectionSlider.resetPage('queue');
  } else {
    return;
  }

  render();
  if (b.dataset.topic) [...document.querySelectorAll('[data-topic]')].find(t => t.dataset.topic === b.dataset.topic)?.focus();
});

render();
