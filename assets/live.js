const live = (() => {
  const mode = typeof desktop !== 'undefined' ? desktop.mode : null;
  const enabled = mode === 'desktop' || mode === 'web';
  const isWeb = mode === 'web';
  const CAPACITY_DEFAULT = 8;
  let data, timer, busy = false, signedIn = false;
  let refreshMs = isWeb ? 30_000 : 60_000;
  let lastRefreshAt = null;
  let consecutiveWebFailures = 0;

  function tryWebReload() {
    const key = 'contabilpulse:last-reload-at';
    const now = Date.now();
    try {
      const last = Number(sessionStorage.getItem(key));
      if (Number.isFinite(last) && now - last < 60_000) return false;
      sessionStorage.setItem(key, String(now));
    } catch {
      // Ignore storage errors (e.g. restricted webview/private mode).
    }
    window.location.reload();
    return true;
  }

  const setCoverage = (text, show = false) => {
    $('coverage').textContent = text;
    $('coverage').hidden = !show || !text;
  };

  function controls() {
    $('welcome').hidden = !!data;
    if (isWeb) {
      $('onvio-login').hidden = true;
      $('signout').hidden = true;
    } else {
      $('onvio-login').hidden = false;
      $('onvio-login').textContent = signedIn ? 'Tentar novamente' : 'Entrar com Onvio';
      $('onvio-login').disabled = busy;
      $('signout').hidden = !signedIn;
      $('signout').disabled = busy;
    }
    $('connect').hidden = !data;
    $('connect').disabled = busy;
    const navTv = $('nav-tv');
    if (navTv) navTv.disabled = !data;
    for (const node of document.querySelectorAll('#kpis,#alerts,.workspace,#sectors')) node.hidden = !data;
  }

  function init() {
    $('connection').hidden = false;
    $('source-label').innerHTML = isWeb ? '<i></i> Gestta Messenger · Web' : '<i></i> Gestta Messenger';
    $('source-label').className = 'pill green';
    $('as-of').textContent = '';
    $('as-of').removeAttribute('datetime');
    $('priority').hidden = true;
    $('connect').addEventListener('click', () => refresh());
    if (!isWeb) {
      $('onvio-login').addEventListener('click', () => refresh(signedIn ? 'read' : 'login'));
      $('signout').addEventListener('click', () => refresh('logout'));
    }
    refresh(isWeb ? 'read' : 'start');
  }

  function clearSession() {
    signedIn = false;
    data = null;
    lastRefreshAt = null;
    desktop.reset();
    state.sector = 'Todos';
    state.topic = null;
    state.page = 0;
    state.consultant = null;
    if (typeof renderConsultantModal === 'function') renderConsultantModal(null);
    $('as-of').textContent = '';
    $('as-of').removeAttribute('datetime');
    $('welcome-message').textContent = 'Entre com a conta Onvio que tem acesso ao Gestta Messenger do escritório.';
    if (typeof tv !== 'undefined' && tv.isActive()) tv.close();
  }

  function scheduleNext(delayMs = refreshMs) {
    clearTimeout(timer);
    if (isWeb || signedIn) timer = setTimeout(() => refresh('read'), delayMs);
  }

  function setRefreshInterval(ms) {
    const next = Number(ms);
    if (!Number.isFinite(next) || next < 15_000) return;
    refreshMs = next;
    if (!busy && (isWeb || signedIn)) scheduleNext();
  }

  async function refresh(action = 'read') {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    controls();
    try {
      if (isWeb) {
        if (!data) setCoverage('Conectando ao painel web…', true);
        const payload = await desktop.webSnapshot();
        consecutiveWebFailures = 0;
        if (!payload?.ready || !payload.snapshot) {
          if (!data) {
            $('welcome-message').textContent = 'Aguardando a primeira leitura do serviço ContábilPulse. A tela atualiza automaticamente.';
            setCoverage('Conectado · aguardando primeira leitura do servidor de coleta…', true);
          } else {
            setCoverage('Aguardando dados atualizados do servidor de coleta…', true);
          }
          scheduleNext(10_000);
          return;
        }
        data = payload.snapshot;
        lastRefreshAt = Date.now();
        $('as-of').dateTime = data.asOf;
        const clockText = new Date(data.asOf).toLocaleTimeString('pt-BR', {
          timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit'
        });
        $('as-of').textContent = 'Atualização web · ' + clockText;
        const staleAfterMs = Number.isFinite(payload.staleAfterMs) && payload.staleAfterMs > 0
          ? payload.staleAfterMs
          : 5 * 60_000;
        const isExpired = Number.isFinite(payload.publishedAt) && Date.now() - payload.publishedAt > staleAfterMs;
        if (payload.stale === true || isExpired) {
          const minsAgo = Number.isFinite(payload.publishedAt)
            ? Math.max(1, Math.round((Date.now() - payload.publishedAt) / 60_000))
            : null;
          setCoverage(
            minsAgo !== null
              ? 'Última leitura confirmada há ' + minsAgo + ' min. O servidor de coleta está tentando atualizar.'
              : 'Os dados exibidos podem estar desatualizados. O servidor de coleta está tentando atualizar.',
            true
          );
        } else if (data.incomplete) {
          setCoverage('Histórico indisponível em ' + data.incomplete + ' conversa(s).', true);
        } else {
          setCoverage('', false);
        }
        scheduleNext();
        if (typeof tv !== 'undefined') tv.onDataUpdated();
        return;
      }

      if (action === 'logout') {
        await desktop.invoke('logout');
        clearSession();
        setCoverage('Sessão encerrada.', true);
        return;
      }
      if (action === 'start') signedIn = await desktop.invoke('session');
      if (action === 'login') {
        setCoverage('Aguardando o login na janela do Onvio…', true);
        await desktop.invoke('login');
        signedIn = true;
        desktop.reset();
      }
      if (!signedIn) {
        setCoverage('Login necessário para carregar os atendimentos.', false);
        return;
      }
      $('welcome-message').textContent = 'Consultando as conversas visíveis à sua conta.';
      setCoverage('Consultando o Messenger…', true);
      data = await desktop.snapshot(
        (i, total) => setCoverage('Conferindo históricos · ' + i + ' de ' + total, true),
        firstList => {
          if (!data) {
            data = firstList;
            desktop.publish?.(firstList);
            controls();
            render();
          }
        }
      );
      desktop.publish?.(data);
      lastRefreshAt = Date.now();
      $('as-of').dateTime = data.asOf;
      const clockText = new Date(data.asOf).toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit'
      });
      $('as-of').textContent = 'Atualização automática (60s) · ' + clockText;
      if (data.incomplete) {
        setCoverage('Histórico indisponível em ' + data.incomplete + ' conversa(s).', true);
      } else {
        setCoverage('', false);
      }
      scheduleNext();
      if (typeof tv !== 'undefined') tv.onDataUpdated();
    } catch (error) {
      if (isWeb) {
        consecutiveWebFailures++;
        const needsReauth = error.authExpired === true || error.status === 401 || error.status === 403;
        if (needsReauth || consecutiveWebFailures >= 3) {
          if (tryWebReload()) return;
        }
        const message = needsReauth
          ? 'Sessão de acesso expirada. Recarregue a página para entrar novamente.'
          : (error.message || 'Não foi possível atualizar o painel web.');
        setCoverage(message + (data ? ' Exibindo a última leitura confirmada.' : ''), true);
        if (!data) $('welcome-message').textContent = message;
        scheduleNext();
        return;
      }
      if (error.status === 401 || error.status === 403) clearSession();
      const message =
        error.status === 401 ? (error.message || 'Sessão expirada. Entre novamente no Onvio.') :
        error.status === 403 ? (error.message || 'Acesso negado. Entre com uma conta com permissão para consultar o Messenger.') :
        error.status === 429 ? 'O Messenger limitou as consultas. Aguarde e tente atualizar.' :
        error.message || 'Falha de leitura.';
      setCoverage(message + (data ? ' Exibindo a última leitura confirmada.' : ''), true);
      $('welcome-message').textContent = message;
      if (signedIn && error.status !== 429) scheduleNext();
    } finally {
      busy = false;
      controls();
      render();
    }
  }

  function listSectors(all, staffAll) {
    const sectorSet = new Set();
    for (const r of all) if (r.sector) sectorSet.add(r.sector);
    for (const p of staffAll) if (p.sector) sectorSet.add(p.sector);
    return ['Todos', ...[...sectorSet].sort((a, b) => a.localeCompare(b, 'pt-BR'))];
  }

  function waitText(wait, estimated) {
    if (wait == null) return '—';
    return (estimated ? '≥ ' : '') + mins(wait);
  }

  function thirdSignal(pending, waits, outsideHours, countFn = n => n) {
    const transferPending = pending.filter(r => r.transferPending).length;
    const unknownStart = pending.length - waits.length;
    const parts = [
      countFn(transferPending) + ' transf. sem resposta',
      countFn(outsideHours) + ' fora do horário'
    ];
    if (unknownStart > 0) parts.push(countFn(unknownStart) + ' sem início');
    return {
      title: parts.join(' · '),
      sub: 'Novo responsável ainda não respondeu e contatos fora do expediente'
    };
  }

  function rowStatus(r) {
    const status =
      r.state === 'unknown' ? 'Em apuração' :
      r.state === 'answered' ? 'Aguard. cliente' :
      r.wait === null ? 'Sem início' :
      r.wait > 15 ? 'Crítico' :
      r.wait >= 10 ? 'Atenção' : 'No prazo';
    const statusColor =
      status === 'Crítico' ? 'red' :
      status === 'Atenção' || status === 'Sem início' ? 'amber' :
      status === 'No prazo' || status === 'Aguard. cliente' ? 'green' : 'neutral';
    return {status, statusColor};
  }

  function computeTopics(rows, now) {
    if (!Number.isFinite(now)) {
      return {periodLabel: 'Últimas 4h · clique para filtrar a fila.', showTrend: true, items: [], totalMessages: 0};
    }
    const fourHours = 4 * 3_600_000;
    const dayMs = 24 * 3_600_000;
    const aggregate = (from, prevFrom) => {
      const map = new Map();
      for (const row of rows) {
        for (const hit of row.topicHits ?? []) {
          if (hit.time > now) continue;
          if (hit.time > from) {
            if (!map.has(hit.topic)) map.set(hit.topic, {topic: hit.topic, messages: 0, conversations: new Set(), previous: 0});
            const entry = map.get(hit.topic);
            entry.messages++;
            entry.conversations.add(row);
          } else if (prevFrom !== null && hit.time > prevFrom) {
            if (!map.has(hit.topic)) map.set(hit.topic, {topic: hit.topic, messages: 0, conversations: new Set(), previous: 0});
            map.get(hit.topic).previous++;
          }
        }
      }
      return [...map.values()].filter(t => t.messages > 0)
        .sort((a, b) => b.messages - a.messages || b.conversations.size - a.conversations.size || a.topic.localeCompare(b.topic, 'pt-BR'));
    };

    const recent = aggregate(now - fourHours, now - 2 * fourHours);
    const useRecent = recent.length > 0;
    const items = useRecent ? recent : aggregate(now - dayMs, null);
    return {
      periodLabel: useRecent ? 'Últimas 4h · clique para filtrar a fila.' : 'Últimas 24h · clique para filtrar a fila.',
      showTrend: useRecent,
      items,
      totalMessages: items.reduce((n, t) => n + t.messages, 0)
    };
  }

  function buildTeamAndIdle(rows, all, staffAll, sectorFilter) {
    const sectorById = new Map(staffAll.map(p => [p.id, p.sector]));
    const people = new Map();
    function person(id, name, sector) {
      if (!people.has(id)) {
        people.set(id, {id, name, sector: sector ?? sectorById.get(id) ?? null, count: 0, stalled: 0, replies: []});
      } else if (!people.get(id).sector && (sector || sectorById.get(id))) {
        people.get(id).sector = sector ?? sectorById.get(id);
      }
      return people.get(id);
    }

    for (const row of rows) {
      if (row.ownerId) {
        const owner = person(row.ownerId, row.owner ?? 'Atendente sem nome', row.sector);
        owner.count++;
        if (row.wait > metrics.limit) owner.stalled++;
      }
      for (const r of row.replies) {
        const agent = person(r.agentId, r.agent, sectorById.get(r.agentId) ?? row.sector);
        agent.replies.push(r.duration);
      }
    }

    const allList = [...people.values()].sort((a, b) => b.count - a.count || b.stalled - a.stalled || a.name.localeCompare(b.name, 'pt-BR'));
    const activeList = allList.filter(p => p.count > 0);
    const shown = activeList.length ? activeList : allList;

    const openByOwner = new Map();
    for (const r of all) {
      if (r.ownerId) openByOwner.set(r.ownerId, (openByOwner.get(r.ownerId) ?? 0) + 1);
    }
    const idle = staffAll
      .filter(p => sectorFilter === 'Todos' || p.sector === sectorFilter)
      .map(p => ({...p, chats: openByOwner.get(p.id) ?? 0}))
      .filter(p => p.chats <= 2)
      .sort((a, b) => a.chats - b.chats || a.name.localeCompare(b.name, 'pt-BR'))
      .map(p => ({
        id: p.id,
        name: p.name,
        sector: p.sector,
        chats: p.chats,
        status: p.chats === 0 ? 'Livre' : 'Baixa carga',
        pct: Math.min(100, Math.round(p.chats * 100 / CAPACITY_DEFAULT))
      }));

    return {allList, shown, idle};
  }

  function render() {
    const all = data?.rows ?? [];
    const staffAll = data?.staff ?? [];
    const sectors = listSectors(all, staffAll);
    if (!sectors.includes(state.sector)) state.sector = 'Todos';
    $('sectors').innerHTML = sectors.map(s =>
      '<button type="button" data-sector="'+esc(s)+'" aria-pressed="'+(s===state.sector)+'">'+esc(s==='Todos'?'Todos os setores':s)+'</button>'
    ).join('');

    const rows = all.filter(r => state.sector === 'Todos' || r.sector === state.sector);
    const pending = rows.filter(r => r.state === 'pending');
    const waits = pending.map(r => r.wait).filter(Number.isFinite);
    const first = rows.map(r => r.first).filter(Number.isFinite);
    const replies = rows.flatMap(r => r.replies);
    const met = replies.filter(r => r.duration <= metrics.limit).length;
    const now = Date.parse(data?.asOf);
    const active = rows.filter(r => Number.isFinite(r.latest) && r.latest <= now && r.latest >= now - 3_600_000).length;
    const activeOwners = new Set(rows.map(r => r.ownerId).filter(Boolean)).size;
    const count = n => data ? n : '—';

    $('kpis').innerHTML = [
      kpi('Sem resposta agora', 'notifications_active', 'red', count(pending.length),
        data ? waits.filter(w => w > metrics.limit).length + ' acima de 15 min' : '',
        'Maior espera útil · ' + mins(waits.length ? Math.max(...waits) : null), METRIC_HELP.pendingNow),
      kpi('Em atendimento ativo', 'forum', 'green', count(active),
        data ? rows.length + ' abertas visíveis' : '',
        data ? activeOwners + ' consultores ativos · última hora' : 'Aguardando leitura do Messenger', METRIC_HELP.activeNow),
      kpi('1ª resposta média (TME)', 'schedule', 'amber', mins(metrics.mean(first)), 'Meta 10 min',
        data ? 'Mediana ' + mins(metrics.median(first)) + ' · ' + first.length + ' respostas hoje' : 'Aguardando leitura do Messenger', METRIC_HELP.firstMean, true),
      kpi('SLA cumprido hoje', 'verified', 'green', replies.length ? num(100 * met / replies.length) + '%' : '—',
        replies.length ? met + ' de ' + replies.length : '', 'Expediente seg.–sex., 7h30–17h30', METRIC_HELP.slaToday, true)
    ].join('');

    const noOwner = rows.filter(r => !r.ownerId).length;
    const awaitingClient = rows.filter(r => r.state === 'answered').length;
    const outsideHours = rows.filter(r => r.outsideHours).length;
    const third = thirdSignal(pending, waits, outsideHours, count);
    renderAlertsStrip([
      ['person_off', 'red', count(noOwner) + ' sem atendente', 'Conversas abertas sem responsável'],
      ['hourglass_empty', 'green', count(awaitingClient) + ' aguardando cliente', 'Equipe aguarda retorno do cliente'],
      ['schedule', 'amber', third.title, third.sub]
    ]);

    renderQueue(rows, pending);
    renderTeam(rows, all, staffAll);
    const topicsData = computeTopics(rows, now);
    renderTopicsPanel(topicsData.items, topicsData.periodLabel, topicsData.showTrend);
    for (const key of ['view']) {
      document.querySelectorAll('[data-'+key+']').forEach(b => b.setAttribute('aria-pressed', String(b.dataset[key] === state[key])));
    }
    renderCurrentConsultantModal();
  }

  function rowTagsHtml(r) {
    return [
      r.topic && pill(r.topic, 'neutral'),
      r.transfers > 0 && pill(r.transfers + ' transf.', 'neutral'),
      r.transferPending && pill('Transf. sem resposta', 'amber'),
      r.outsideHours && pill('Fora do horário', 'amber')
    ].filter(Boolean).join('');
  }

  function renderQueue(rows, pending) {
    const base = state.view === 'pending' ? pending : rows;
    const list = base.filter(r => !state.topic || r.topic === state.topic || (r.topicHits ?? []).some(h => h.topic === state.topic))
      .sort((a, b) => Number(b.state === 'pending') - Number(a.state === 'pending') || (b.wait ?? -1) - (a.wait ?? -1));
    const perPage = 8;
    const pages = Math.ceil(list.length / perPage);
    state.page = Math.max(0, Math.min(state.page, Math.max(0, pages - 1)));
    $('queue-count').textContent = data ? list.length + (list.length === 1 ? ' conversa' : ' conversas') : 'Aguardando leitura';

    const cells = list.slice(state.page * perPage, (state.page + 1) * perPage).map(r => {
      const {status, statusColor} = rowStatus(r);
      const tags = rowTagsHtml(r);
      const clientCell = '<b>' + esc(r.client) + '</b>' + (tags ? '<div class="tags">' + tags + '</div>' : '');
      const ownerHtml = r.ownerId ? consultantButton(r.ownerId, r.owner ?? 'Atendente sem nome') : esc('Sem atendente');
      const ownerCell = ownerHtml + (r.lastAgent && r.lastAgent !== r.owner ? '<small>Último: ' + esc(r.lastAgent) + '</small>' : '');
      return [
        clientCell,
        esc(r.sector ?? 'Sem setor'),
        ownerCell,
        '<b class="mono">' + waitText(r.wait, r.waitEstimated) + '</b>',
        pill(status, statusColor)
      ];
    });
    $('queue-table').innerHTML = table(['Cliente / Assunto', 'Setor', 'Responsável', 'Espera útil', 'Situação SLA'], cells,
      data ? 'Nenhuma conversa nesta seleção.' : 'Aguardando leitura do Messenger.') + pagerHtml(state.page, pages);
    updateClearTopicButton();
  }

  function renderTeam(rows, all, staffAll) {
    const {allList, shown, idle} = buildTeamAndIdle(rows, all, staffAll, state.sector);
    const totalOpen = allList.reduce((n, p) => n + p.count, 0);
    $('team-meta').textContent = shown.length + ' consultores · ' + totalOpen + ' chats abertos';

    const cells = shown.map(p => {
      const pct = Math.min(100, Math.round(p.count * 100 / CAPACITY_DEFAULT));
      return [
        '<div class="person"><span class="avatar">' + esc(initials(p.name)) + '</span><div>' + consultantButton(p.id, p.name, '<b>' + esc(p.name) + '</b>') + '</div></div>',
        esc(p.sector ?? 'Sem setor'),
        '<span class="mono">' + p.count + '</span>',
        p.stalled ? pill(p.stalled + ' parados', 'red') : '<span class="mono">0</span>',
        '<span class="mono">' + mins(metrics.mean(p.replies)) + '</span>',
        '<div class="capacity"><progress max="' + CAPACITY_DEFAULT + '" value="' + p.count + '"></progress><span class="mono">' + pct + '%</span></div>'
      ];
    });
    $('team-table').innerHTML = table(['Consultor', 'Setor', 'Em aberto', 'Parados', 'TME hoje', 'Capacidade'], cells, 'Sem registros visíveis neste setor.');
    renderIdlePanel(idle, 'Nenhum consultor livre ou com baixa carga neste setor.');
  }

  function getConsultantModal(consultant) {
    if (!data) return null;
    const all = data.rows ?? [];
    const staffAll = data.staff ?? [];
    const person = staffAll.find(p => String(p.id) === String(consultant.id));
    const chats = all
      .filter(r => r.ownerId && String(r.ownerId) === String(consultant.id))
      .sort((a, b) =>
        Number(b.state === 'pending') - Number(a.state === 'pending') ||
        (b.wait ?? -1) - (a.wait ?? -1) ||
        (b.latest ?? -1) - (a.latest ?? -1)
      );
    const name = person?.name ?? chats[0]?.owner ?? consultant.name ?? 'Consultor';
    const sector = person?.sector ?? chats.find(r => r.sector)?.sector ?? 'Sem setor';
    const pendingCount = chats.filter(r => r.state === 'pending').length;
    const stalledCount = chats.filter(r => r.state === 'pending' && Number.isFinite(r.wait) && r.wait > metrics.limit).length;
    const replies = all.flatMap(r => r.replies).filter(r => r.agentId && String(r.agentId) === String(consultant.id)).map(r => r.duration);
    const rows = chats.map(r => {
      const {status, statusColor} = rowStatus(r);
      const tags = rowTagsHtml(r);
      const lastAgentNote = r.lastAgent && r.lastAgent !== r.owner ? '<small>Último: ' + esc(r.lastAgent) + '</small>' : '';
      return [
        '<b>' + esc(r.client) + '</b>' + (tags ? '<div class="tags">' + tags + '</div>' : '') + lastAgentNote,
        esc(r.sector ?? 'Sem setor'),
        '<b class="mono">' + waitText(r.wait, r.waitEstimated) + '</b>',
        pill(status, statusColor)
      ];
    });
    return {
      name,
      meta: sector,
      openCount: chats.length,
      pendingCount,
      stalledCount,
      tme: metrics.mean(replies),
      rows
    };
  }

  function getTvModel(sector = 'Todos') {
    const all = data?.rows ?? [];
    const staffAll = data?.staff ?? [];
    const sectors = listSectors(all, staffAll);
    const targetSector = sectors.includes(sector) ? sector : 'Todos';
    const rows = all.filter(r => targetSector === 'Todos' || r.sector === targetSector);
    const pending = rows.filter(r => r.state === 'pending').sort((a, b) => (b.wait ?? -1) - (a.wait ?? -1));
    const waits = pending.map(r => r.wait).filter(Number.isFinite);
    const first = rows.map(r => r.first).filter(Number.isFinite);
    const replies = rows.flatMap(r => r.replies);
    const slaMet = replies.filter(r => r.duration <= metrics.limit).length;
    const slaTotal = replies.length;
    const now = Date.parse(data?.asOf);
    const activeCount = rows.filter(r => Number.isFinite(r.latest) && r.latest <= now && r.latest >= now - 3_600_000).length;
    const activeConsultants = new Set(rows.map(r => r.ownerId).filter(Boolean)).size;

    const sectorMap = new Map();
    const sourceRows = targetSector === 'Todos' ? all : rows;
    for (const r of sourceRows) {
      const key = r.sector ?? 'Sem setor';
      if (!sectorMap.has(key)) sectorMap.set(key, {sector: key, open: 0, pending: 0, late: 0, unknownWait: 0});
      const entry = sectorMap.get(key);
      entry.open++;
      if (r.state === 'pending') {
        entry.pending++;
        if (!Number.isFinite(r.wait)) entry.unknownWait++;
        else if (r.wait > metrics.limit) entry.late++;
      }
    }
    const sectorSummary = [...sectorMap.values()].sort((a, b) => b.pending - a.pending || b.open - a.open || a.sector.localeCompare(b.sector, 'pt-BR'));

    const {shown, idle} = buildTeamAndIdle(rows, all, staffAll, targetSector);
    const team = shown.map(p => ({
      name: p.name,
      sector: p.sector ?? 'Sem setor',
      open: p.count,
      stalled: p.stalled,
      tme: metrics.mean(p.replies),
      capacity: CAPACITY_DEFAULT,
      pct: Math.min(100, Math.round(p.count * 100 / CAPACITY_DEFAULT))
    }));

    const topicsRaw = computeTopics(rows, now);
    const topics = {
      periodLabel: topicsRaw.periodLabel.replace(' · clique para filtrar a fila.', ''),
      showTrend: topicsRaw.showTrend,
      totalMessages: topicsRaw.totalMessages,
      items: topicsRaw.items.map(t => ({
        topic: t.topic,
        messages: t.messages,
        conversations: t.conversations.size,
        previous: t.previous
      }))
    };

    const outsideHours = rows.filter(r => r.outsideHours).length;
    const third = thirdSignal(pending, waits, outsideHours);

    return {
      sectors,
      kpis: {
        pendingCount: pending.length,
        lateCount: waits.filter(w => w > metrics.limit).length,
        maxWait: waits.length ? Math.max(...waits) : null,
        activeCount,
        openCount: rows.length,
        activeConsultants,
        firstMean: metrics.mean(first),
        firstMedian: metrics.median(first),
        firstCount: first.length,
        slaPct: slaTotal ? Math.round(100 * slaMet / slaTotal) : null,
        slaMet,
        slaTotal
      },
      signals: {
        noOwner: rows.filter(r => !r.ownerId).length,
        awaitingClient: rows.filter(r => r.state === 'answered').length,
        thirdTitle: third.title,
        thirdSub: third.sub
      },
      queue: pending.map(r => {
        const {status, statusColor} = rowStatus(r);
        return {
          client: r.client,
          topic: r.topic,
          sector: r.sector ?? 'Sem setor',
          owner: r.owner ?? 'Sem atendente',
          wait: r.wait,
          waitEstimated: Boolean(r.waitEstimated),
          transferPending: Boolean(r.transferPending),
          status,
          statusColor,
          transfers: r.transfers,
          outsideHours: r.outsideHours
        };
      }),
      sectorSummary,
      team,
      idle,
      topics
    };
  }

  return {
    enabled,
    init,
    render,
    getTvModel,
    getConsultantModal,
    refreshNow: () => refresh('read'),
    setRefreshInterval,
    getRefreshState: () => ({lastRefreshAt, refreshMs, busy})
  };
})();
