const metrics = (() => {
  const DAY = 1440;
  const limit = 15;
  const sum = values => values.reduce((a, b) => a + b, 0);
  const mean = values => values.length ? sum(values) / values.length : null;
  function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
  }
  function workMinutes(start, end) {
    let minutes = 0;
    for (let day = Math.floor(start / DAY); day <= Math.floor(end / DAY); day++) {
      const weekday = ((day + 3) % 7 + 7) % 7;
      if (weekday === 0 || weekday === 6) continue;
      minutes += Math.max(0, Math.min(end, day * DAY + 1050) - Math.max(start, day * DAY + 450));
    }
    return minutes;
  }
  function analyze(session, now) {
    let pending = null;
    let lastAgent = null;
    let transfers = 0;
    let lastMessage = null;
    const replies = [];
    for (const event of session.events) {
      if (event.type === 'transfer') { transfers++; continue; }
      if (event.type !== 'in' && event.type !== 'out') continue;
      lastMessage = event.time;
      if (event.type === 'in') { pending ??= event.time; continue; }
      lastAgent = event.agent;
      if (pending !== null) {
        replies.push({agent: event.agent, at: event.time, minutes: workMinutes(pending, event.time)});
        pending = null;
      }
    }
    const wait = pending === null ? null : workMinutes(pending, session.end ?? now);
    return {...session, replies, transfers, wait, lastAgent, lastMessage};
  }
  function period(sessions, from, to) {
    const perClient = new Map();
    for (const s of sessions) {
      const duration = Math.min(s.end ?? to, to) - Math.max(s.start, from);
      if (duration > 0) perClient.set(s.client, (perClient.get(s.client) ?? 0) + duration);
    }
    return {total: sum([...perClient.values()]), clients: perClient.size,
      ranking: [...perClient.entries()].sort((a, b) => b[1] - a[1])};
  }
  let analyzed;
  function forSector(sector) {
    analyzed ??= demo.sessions.map(s => analyze(s, demo.now));
    const sessions = analyzed.filter(s => sector === 'Todos' || demo.clients[s.client].sector === sector);
    const people = demo.staff.filter(p => sector === 'Todos' || p.sector === sector);
    const open = sessions.filter(s => s.end === null);
    const today = sessions.filter(s => (s.end ?? demo.now) >= 0);
    const first = sessions.map(s => s.replies[0]).filter(Boolean);
    const firstToday = first.filter(r => r.at >= 0).map(r => r.minutes);
    const previous = first.filter(r => r.at >= -DAY && r.at < 0).map(r => r.minutes);
    const responses = today.flatMap(s => s.replies.filter(r => r.at >= 0).map(r => ({...r, session: s})));
    const pending = open.filter(s => s.wait !== null);
    const contacts = new Map(), topics = new Map(), hours = new Map();
    let outside = 0;
    for (const s of sessions) {
      if (s.start >= 0) contacts.set(s.client, (contacts.get(s.client) ?? 0) + 1);
      let outsideSession = false;
      for (const event of s.events) {
        if (event.type === 'transfer') continue;
        if (event.type === 'in' && event.time >= 0) {
          const h = Math.floor(event.time / 60);
          hours.set(h, (hours.get(h) ?? 0) + 1);
          if (!workMinutes(event.time, event.time+1)) outsideSession = true;
        }
        if (event.time <= demo.now - 480 || event.time > demo.now) continue;
        const topic = demo.clients[s.client].topic;
        if (!topics.has(topic)) topics.set(topic, {topic, messages: 0, conversations: new Set(), previous: 0});
        const item = topics.get(topic);
        if (event.time > demo.now - 240) {
          item.messages++;
          item.conversations.add(s);
        } else item.previous++;
      }
      if (outsideSession) outside++;
    }
    const rows = [...topics.values()].filter(t => t.messages).sort((a,b) => b.messages - a.messages || a.topic.localeCompare(b.topic,'pt-BR'));
    const peak = [...hours.entries()].sort((a,b) => b[1] - a[1] || a[0] - b[0])[0];
    return {people, sessions, open, today, pending, firstToday, previous, contacts, outside, rows, peak, responses,
      // Os limites vêm da data fixa da amostra: 1/dez e 1/nov.
      month: period(sessions,-8*DAY,demo.now), lastMonth: period(sessions,-38*DAY,-8*DAY)};
  }
  return {forSector, mean, median, limit};
})();
