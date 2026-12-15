const tv = (() => {
  const SLIDE_TITLES = [
    'Visão Geral',
    'Fila de Atenção',
    'Equipe e Setores',
    'Assuntos do Momento'
  ];

  let active = false;
  let sector = 'Todos';
  let slideIndex = 0;
  let speedMs = 12_000;
  let paused = false;
  let slideTimer = null;
  let progressTimer = null;
  let clockTimer = null;
  let badgeTimer = null;
  let slideStartedAt = 0;
  let elapsedBeforePause = 0;
  let wired = false;

  const formatSeconds = totalSec => {
    const s = Math.max(0, Math.floor(totalSec));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? m + 'min ' + rem + 's' : m + 'min';
  };

  function syncPauseButton() {
    const pauseIcon = $('tv-icon-pause');
    const playIcon = $('tv-icon-play');
    if (pauseIcon) pauseIcon.hidden = paused;
    if (playIcon) playIcon.hidden = !paused;
    const btn = $('tv-pause');
    if (btn) btn.setAttribute('aria-pressed', String(paused));
  }

  function syncIndicators() {
    const wrap = $('tv-indicators');
    if (!wrap) return;
    wrap.innerHTML = SLIDE_TITLES.map((title, idx) =>
      '<button type="button" class="tv-ind" role="tab" data-tv-slide="' + idx + '" aria-selected="' + (idx === slideIndex) + '">' +
      '<span class="mono tv-ind-num">' + String(idx + 1).padStart(2, '0') + '</span>' +
      '<span>' + esc(title) + '</span></button>'
    ).join('');
  }

  function syncSectorSelect(sectors) {
    const sel = $('tv-sector');
    if (!sel) return;
    if (!sectors.includes(sector)) sector = 'Todos';
    const currentOptions = [...sel.options].map(o => o.value);
    const same = currentOptions.length === sectors.length && currentOptions.every((v, i) => v === sectors[i]);
    if (!same) {
      sel.innerHTML = sectors.map(s =>
        '<option value="' + esc(s) + '">' + esc(s === 'Todos' ? 'Todos os setores' : s) + '</option>'
      ).join('');
    }
    sel.value = sector;
  }

  function renderOverviewSlide(model) {
    const k = model.kpis;
    const s = model.signals;
    const radius = 36;
    const circumference = 2 * Math.PI * radius;
    const pct = k.slaPct ?? 0;
    const offset = circumference * (1 - Math.max(0, Math.min(100, pct)) / 100);
    const ringSvg =
      '<svg class="tv-ring" viewBox="0 0 88 88" aria-hidden="true">' +
      '<circle class="tv-ring-track" cx="44" cy="44" r="' + radius + '"/>' +
      '<circle class="tv-ring-fill" cx="44" cy="44" r="' + radius + '" stroke-dasharray="' + circumference.toFixed(1) + '" stroke-dashoffset="' + offset.toFixed(1) + '" transform="rotate(-90 44 44)"/>' +
      '</svg>';

    return '<div class="tv-slide tv-slide-overview">' +
      '<div class="tv-slide-head"><div><h2>Visão Geral do Atendimento</h2><p>Panorama em tempo real da fila e do SLA do escritório</p></div>' +
      pill(sector === 'Todos' ? 'Todos os setores' : sector, 'neutral') + '</div>' +
      '<div class="tv-kpi-grid">' +
      '<article class="tv-kpi ' + (k.pendingCount > 0 ? 'tv-kpi-alert' : '') + '">' +
      '<div class="split"><span class="tv-kpi-label">Sem resposta agora</span>' + icon('notifications_active', 'red') + '</div>' +
      '<div class="tv-kpi-val"><strong>' + esc(k.pendingCount) + '</strong><span>' + esc(k.lateCount) + ' acima de 15 min</span></div>' +
      '<p>Maior espera útil · ' + esc(mins(k.maxWait)) + '</p></article>' +

      '<article class="tv-kpi">' +
      '<div class="split"><span class="tv-kpi-label">Em atendimento ativo</span>' + icon('forum', 'green') + '</div>' +
      '<div class="tv-kpi-val"><strong>' + esc(k.activeCount) + '</strong><span>' + esc(k.openCount) + ' abertas</span></div>' +
      '<p>' + esc(k.activeConsultants) + ' consultores ativos · última hora</p></article>' +

      '<article class="tv-kpi">' +
      '<div class="split"><span class="tv-kpi-label">1ª resposta média (TME)</span>' + icon('schedule', 'amber') + '</div>' +
      '<div class="tv-kpi-val"><strong>' + esc(mins(k.firstMean)) + '</strong><span>Meta 10 min</span></div>' +
      '<p>Mediana ' + esc(mins(k.firstMedian)) + ' · ' + esc(k.firstCount) + ' respostas hoje</p></article>' +

      '<article class="tv-kpi tv-kpi-sla">' +
      '<div class="tv-sla-info"><div class="split"><span class="tv-kpi-label">SLA cumprido hoje</span>' + icon('verified', 'green') + '</div>' +
      '<div class="tv-kpi-val"><strong>' + (k.slaPct === null ? '—' : esc(k.slaPct) + '%') + '</strong><span>' + (k.slaTotal ? esc(k.slaMet) + ' de ' + esc(k.slaTotal) : 'Sem respostas') + '</span></div>' +
      '<p>Expediente seg.–sex., 7h30–17h30</p></div>' +
      '<div class="tv-ring-wrap">' + ringSvg + '<span class="mono tv-ring-text">' + (k.slaPct === null ? '—' : esc(k.slaPct) + '%') + '</span></div>' +
      '</article>' +
      '</div>' +

      '<div class="tv-signals">' +
      '<div class="tv-signal">' + icon('person_off', 'red') + '<div><b>' + esc(s.noOwner) + ' sem atendente</b><p>Conversas abertas sem responsável</p></div></div>' +
      '<div class="tv-signal">' + icon('hourglass_empty', 'green') + '<div><b>' + esc(s.awaitingClient) + ' aguardando cliente</b><p>Equipe aguarda retorno do cliente</p></div></div>' +
      '<div class="tv-signal">' + icon('schedule', 'amber') + '<div><b>' + esc(s.thirdTitle) + '</b><p>' + esc(s.thirdSub) + '</p></div></div>' +
      '</div></div>';
  }

  function renderQueueSlide(model) {
    const queue = model.queue;
    const head = '<div class="tv-slide-head"><div><h2>Fila de Atenção</h2><p>Conversas aguardando resposta ordenadas por maior espera útil</p></div>' +
      '<div class="tv-head-pills">' + pill(queue.length + (queue.length === 1 ? ' pendência' : ' pendências'), queue.length ? 'red' : 'green') +
      pill(sector === 'Todos' ? 'Todos os setores' : sector, 'neutral') + '</div></div>';

    if (!queue.length) {
      return '<div class="tv-slide tv-slide-queue">' + head +
        '<div class="tv-empty-ok">' +
        '<svg class="tv-ok-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
        '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>' +
        '<h3>Fila em dia</h3>' +
        '<p>Nenhuma conversa aguardando resposta neste momento.</p>' +
        '</div></div>';
    }

    const shown = queue.slice(0, 7);
    const rows = shown.map(r => {
      const tags = [
        r.topic && pill(r.topic, 'neutral'),
        r.transfers > 0 && pill(r.transfers + ' transf.', 'neutral'),
        r.transferPending && pill('Transf. sem resposta', 'amber'),
        r.outsideHours && pill('Fora do horário', 'amber')
      ].filter(Boolean).join('');
      return [
        '<b>' + esc(r.client) + '</b>' + (tags ? '<div class="tags">' + tags + '</div>' : ''),
        esc(r.sector),
        esc(r.owner),
        '<b class="mono tv-wait">' + esc((r.waitEstimated ? '≥ ' : '') + mins(r.wait)) + '</b>',
        pill(r.status, r.statusColor)
      ];
    });
    const extra = queue.length > shown.length
      ? '<div class="tv-table-foot">+ ' + (queue.length - shown.length) + ' outra(s) pendência(s) na fila</div>'
      : '';

    return '<div class="tv-slide tv-slide-queue">' + head +
      '<div class="panel tv-panel-grow"><div class="table-wrap tv-table-wrap">' +
      table(['Cliente / Assunto', 'Setor', 'Responsável', 'Espera útil', 'Situação SLA'], rows, 'Sem pendências.') +
      '</div>' + extra + '</div></div>';
  }

  function renderTeamSlide(model) {
    const head = '<div class="tv-slide-head"><div><h2>Equipe e Setores</h2><p>Distribuição da demanda por área, carga em aberto e consultores livres</p></div>' +
      pill(sector === 'Todos' ? 'Todos os setores' : sector, 'neutral') + '</div>';

    let leftCard;
    if (sector === 'Todos') {
      const maxOpen = Math.max(...model.sectorSummary.map(s => s.open), 1);
      const sectorItems = model.sectorSummary.slice(0, 6).map(s =>
        '<div class="tv-sector-row">' +
        '<div class="tv-sector-top"><b>' + esc(s.sector) + '</b>' +
        '<div class="tv-sector-nums">' +
        '<span class="mono">' + s.open + ' abertos</span>' +
        '<span class="mono">' + s.pending + ' pend.</span>' +
        (s.late ? pill(s.late + ' >15m', 'red') : s.unknownWait ? pill(s.unknownWait + ' em apuração', 'amber') : pill('Em dia', 'green')) +
        '</div></div>' +
        '<progress max="' + maxOpen + '" value="' + s.open + '"></progress>' +
        '</div>'
      ).join('');
      leftCard = '<section class="panel tv-card"><div class="panel-head split"><h3>Resumo por Setor</h3><span class="mono subnote">' +
        model.sectorSummary.length + ' setores</span></div><div class="tv-sector-list">' +
        (sectorItems || '<p class="empty">Nenhum setor identificado.</p>') + '</div></section>';
    } else {
      const teamRows = model.team.slice(0, 8).map(p => [
        '<div class="person"><span class="avatar">' + esc(initials(p.name)) + '</span><b>' + esc(p.name) + '</b></div>',
        '<span class="mono">' + p.open + '</span>',
        p.stalled ? pill(p.stalled + ' parados', 'red') : '<span class="mono">0</span>',
        '<span class="mono">' + esc(mins(p.tme)) + '</span>',
        '<div class="capacity"><progress max="' + p.capacity + '" value="' + p.open + '"></progress><span class="mono">' + p.pct + '%</span></div>'
      ]);
      leftCard = '<section class="panel tv-card"><div class="panel-head split"><h3>Consultores do Setor</h3><span class="mono subnote">' +
        model.team.length + ' ativos</span></div><div class="table-wrap">' +
        table(['Consultor', 'Abertos', 'Parados', 'TME hoje', 'Capacidade'], teamRows, 'Sem consultores ativos neste setor.') +
        '</div></section>';
    }

    const topLoadRows = model.team.slice(0, 5).map(p => [
      '<div class="person"><span class="avatar">' + esc(initials(p.name)) + '</span><div><b>' + esc(p.name) + '</b><small>' + esc(p.sector) + '</small></div></div>',
      '<span class="mono">' + p.open + '</span>',
      p.stalled ? pill(p.stalled + ' par.', 'red') : '<span class="mono">0</span>',
      '<div class="capacity"><progress max="' + p.capacity + '" value="' + p.open + '"></progress><span class="mono">' + p.pct + '%</span></div>'
    ]);

    const availItems = model.idle.slice(0, 6).map(p =>
      '<div class="tv-avail-chip">' +
      '<span class="avatar">' + esc(initials(p.name)) + '</span>' +
      '<div class="tv-avail-text"><b>' + esc(p.name) + '</b><small>' + esc(p.sector ?? 'Sem setor') + '</small></div>' +
      pill(p.chats === 0 ? 'Livre' : p.chats + ' chat' + (p.chats > 1 ? 's' : ''), p.chats === 0 ? 'green' : 'neutral') +
      '</div>'
    ).join('');

    const rightCol = '<div class="tv-right-stack">' +
      '<section class="panel tv-card"><div class="panel-head split"><h3>Maior carga agora</h3><span class="mono subnote">' +
      model.team.length + ' em atendimento</span></div><div class="table-wrap">' +
      table(['Consultor', 'Abertos', 'Parados', 'Capacidade'], topLoadRows, 'Nenhum consultor com chats abertos.') +
      '</div></section>' +
      '<section class="panel tv-card"><div class="panel-head split"><h3>Disponíveis agora</h3>' +
      pill(model.idle.length + ' disponíveis', model.idle.length ? 'green' : 'neutral') + '</div>' +
      '<div class="tv-avail-grid">' + (availItems || '<p class="empty">Todos os consultores com carga regular.</p>') + '</div></section>' +
      '</div>';

    return '<div class="tv-slide tv-slide-team">' + head +
      '<div class="tv-two-col">' + leftCard + rightCol + '</div></div>';
  }

  function renderTopicsSlide(model) {
    const t = model.topics;
    const head = '<div class="tv-slide-head"><div><h2>Assuntos do Momento</h2><p>' + esc(t.periodLabel) + ' · temas detectados nas conversas</p></div>' +
      '<div class="tv-head-pills">' + pill(t.totalMessages + ' msgs', 'green') +
      pill(sector === 'Todos' ? 'Todos os setores' : sector, 'neutral') + '</div></div>';

    if (!t.items.length) {
      return '<div class="tv-slide tv-slide-topics">' + head +
        '<div class="tv-empty-ok"><h3>Sem assuntos recentes</h3><p>Nenhuma ocorrência classificada na janela atual.</p></div></div>';
    }

    const maxMsgs = Math.max(...t.items.map(x => x.messages), 1);
    const minMsgs = Math.min(...t.items.map(x => x.messages), maxMsgs);
    const weightClass = count => {
      if (maxMsgs === minMsgs) return 'tv-w-3';
      const ratio = (count - minMsgs) / (maxMsgs - minMsgs);
      if (ratio >= 0.75) return 'tv-w-4';
      if (ratio >= 0.45) return 'tv-w-3';
      if (ratio >= 0.2) return 'tv-w-2';
      return 'tv-w-1';
    };

    const cloudHtml = t.items.slice(0, 10).map(item =>
      '<span class="tv-cloud-word ' + weightClass(item.messages) + '">' + esc(item.topic) + '</span>'
    ).join('');

    const rankHtml = t.items.slice(0, 5).map((item, idx) => {
      let trend = '—';
      if (t.showTrend) {
        const change = item.previous ? (item.messages / item.previous - 1) * 100 : null;
        trend = change === null ? 'Novo' : (change > 0 ? '+' : '') + num(change) + '%';
      }
      return '<div class="tv-rank-row">' +
        '<span class="mono tv-rank-pos">' + String(idx + 1).padStart(2, '0') + '</span>' +
        '<div class="tv-rank-main"><div class="split"><b>' + esc(item.topic) + '</b><span class="mono subnote">' +
        item.conversations + ' conv. · ' + item.messages + ' msgs</span></div>' +
        '<progress max="' + maxMsgs + '" value="' + item.messages + '"></progress></div>' +
        pill(trend, 'neutral') +
        '</div>';
    }).join('');

    return '<div class="tv-slide tv-slide-topics">' + head +
      '<div class="tv-two-col">' +
      '<section class="panel tv-card"><div class="panel-head"><h3>Nuvem de Temas</h3></div><div class="tv-cloud">' + cloudHtml + '</div></section>' +
      '<section class="panel tv-card"><div class="panel-head split"><h3>Ranking Top 5</h3><span class="mono subnote">' +
      (t.showTrend ? 'vs. 4h anteriores' : 'Últimas 24h') + '</span></div><div class="tv-rank-list">' + rankHtml + '</div></section>' +
      '</div></div>';
  }

  function renderCurrentSlide() {
    if (!active) return;
    const model = getTvModel(sector);
    syncSectorSelect(model.sectors);
    syncIndicators();

    let html = '';
    if (slideIndex === 0) html = renderOverviewSlide(model);
    else if (slideIndex === 1) html = renderQueueSlide(model);
    else if (slideIndex === 2) html = renderTeamSlide(model);
    else html = renderTopicsSlide(model);

    const viewport = $('tv-viewport');
    if (viewport) viewport.innerHTML = html;
  }

  function updateClockAndStatus() {
    const clockEl = $('tv-clock');
    if (clockEl) {
      clockEl.textContent = new Date().toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    const statusEl = $('tv-refresh-status');
    if (!statusEl) return;
    if (live.enabled) {
      const info = live.getRefreshState();
      if (info.busy) {
        statusEl.textContent = 'Atualizando dados…';
      } else if (info.lastRefreshAt) {
        const ago = Math.floor((Date.now() - info.lastRefreshAt) / 1000);
        const next = Math.max(0, Math.floor((info.refreshMs - (Date.now() - info.lastRefreshAt)) / 1000));
        statusEl.textContent = 'Atualizado há ' + formatSeconds(ago) + ' · Próximo em ' + formatSeconds(next);
      } else {
        statusEl.textContent = 'Aguardando leitura…';
      }
    } else {
      statusEl.textContent = 'Dados de exemplo · Rotação automática';
    }
  }

  function updateProgress() {
    const bar = $('tv-progress');
    if (!bar) return;
    if (paused) {
      bar.value = Math.min(100, (elapsedBeforePause / speedMs) * 100);
      return;
    }
    const elapsed = elapsedBeforePause + (Date.now() - slideStartedAt);
    bar.value = Math.min(100, (elapsed / speedMs) * 100);
  }

  function startRotationTimer(resetElapsed = true) {
    clearTimeout(slideTimer);
    if (resetElapsed) elapsedBeforePause = 0;
    if (paused || !active) return;
    slideStartedAt = Date.now();
    const remaining = Math.max(250, speedMs - elapsedBeforePause);
    slideTimer = setTimeout(() => {
      elapsedBeforePause = 0;
      nextSlide();
    }, remaining);
  }

  function goToSlide(index) {
    slideIndex = ((index % SLIDE_TITLES.length) + SLIDE_TITLES.length) % SLIDE_TITLES.length;
    elapsedBeforePause = 0;
    renderCurrentSlide();
    updateProgress();
    if (!paused) startRotationTimer(true);
  }

  function nextSlide() {
    goToSlide(slideIndex + 1);
  }

  function prevSlide() {
    goToSlide(slideIndex - 1);
  }

  function togglePause() {
    if (!active) return;
    if (paused) {
      paused = false;
      startRotationTimer(false);
    } else {
      elapsedBeforePause = Math.min(speedMs, elapsedBeforePause + (Date.now() - slideStartedAt));
      paused = true;
      clearTimeout(slideTimer);
    }
    syncPauseButton();
    updateProgress();
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function wireEvents() {
    if (wired) return;
    wired = true;

    $('tv-exit')?.addEventListener('click', close);
    $('tv-pause')?.addEventListener('click', togglePause);
    $('tv-fullscreen')?.addEventListener('click', toggleFullscreen);
    $('tv-theme')?.addEventListener('click', () => $('night-mode')?.click());

    $('tv-sector')?.addEventListener('change', event => {
      sector = event.target.value;
      renderCurrentSlide();
    });

    $('tv-speed')?.addEventListener('change', event => {
      speedMs = Number(event.target.value) || 12_000;
      elapsedBeforePause = 0;
      if (!paused) startRotationTimer(true);
      updateProgress();
    });

    $('tv-refresh')?.addEventListener('change', event => {
      if (live.enabled) live.setRefreshInterval(Number(event.target.value));
      updateClockAndStatus();
    });

    $('tv-refresh-now')?.addEventListener('click', () => {
      if (live.enabled) {
        live.refreshNow();
      } else {
        onDataUpdated();
      }
    });

    $('tv-indicators')?.addEventListener('click', event => {
      const btn = event.target.closest('[data-tv-slide]');
      if (!btn) return;
      goToSlide(Number(btn.dataset.tvSlide));
    });

    document.addEventListener('keydown', event => {
      if (!active) return;
      const tag = event.target?.tagName;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (event.key === ' ') {
        event.preventDefault();
        togglePause();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        nextSlide();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        prevSlide();
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      }
    });
  }

  function open(initialSector = 'Todos') {
    wireEvents();
    active = true;
    sector = initialSector || 'Todos';
    slideIndex = 0;
    paused = false;
    elapsedBeforePause = 0;

    $('tv-stage').hidden = false;
    document.body.classList.add('tv-active');
    $('nav-dashboard')?.removeAttribute('aria-current');
    $('nav-tv')?.setAttribute('aria-current', 'page');

    if (live.enabled) {
      const sel = $('tv-refresh');
      const label = $('tv-refresh-label');
      const isWebMode = typeof desktop !== 'undefined' && desktop.mode === 'web';
      if (sel) {
        sel.hidden = isWebMode;
        if (!isWebMode) sel.value = String(live.getRefreshState().refreshMs || 60_000);
      }
      if (label) label.textContent = isWebMode ? 'Painel' : 'Dados';
    }

    syncPauseButton();
    renderCurrentSlide();
    updateClockAndStatus();
    updateProgress();
    startRotationTimer(true);

    clearInterval(progressTimer);
    clearInterval(clockTimer);
    progressTimer = setInterval(updateProgress, 100);
    clockTimer = setInterval(updateClockAndStatus, 1000);
  }

  function close() {
    if (!active) return;
    active = false;
    clearTimeout(slideTimer);
    clearInterval(progressTimer);
    clearInterval(clockTimer);
    clearTimeout(badgeTimer);

    $('tv-stage').hidden = true;
    document.body.classList.remove('tv-active');
    $('nav-tv')?.removeAttribute('aria-current');
    $('nav-dashboard')?.setAttribute('aria-current', 'page');

    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    if (live.enabled && (typeof desktop === 'undefined' || desktop.mode !== 'web')) {
      live.setRefreshInterval(60_000);
    }
  }

  function onDataUpdated() {
    if (!active) return;
    renderCurrentSlide();
    updateClockAndStatus();
    const badge = $('tv-refresh-badge');
    if (badge) {
      badge.hidden = false;
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => { badge.hidden = true; }, 4000);
    }
  }

  return {
    open,
    close,
    onDataUpdated,
    isActive: () => active
  };
})();
