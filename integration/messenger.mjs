// Somente campos necessários para a fila. Texto de mensagens, telefones e
// credenciais não fazem parte do retrato entregue ao display.
const minute = 60_000;
const day = 24 * 60;
const officeClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23'
});

function officeMinute(timestamp) {
  const local = Object.fromEntries(officeClock.formatToParts(timestamp).map(p => [p.type, p.value]));
  return Date.UTC(+local.year, +local.month - 1, +local.day, +local.hour, +local.minute) / minute;
}

export function workingMinutes(from, until) {
  const start = officeMinute(from), end = officeMinute(until);
  let total = 0;
  for (let midnight = Math.floor(start / day) * day; midnight <= end; midnight += day) {
    const weekday = new Date(midnight * minute).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      total += Math.max(0, Math.min(end, midnight + 18 * 60) - Math.max(start, midnight + 8 * 60));
    }
  }
  return total;
}

function direction(message) {
  if (message.internal_message === true || message.attendance?.type === 'GESTTA_TASK_CLOSED' ||
      message.is_bot === true || message.bot === true) return 'skip';
  if (message.type === 'INBOUND') return 'in';
  if (message.type === 'OUTBOUND' && message.company_user?._id &&
      ['SENT','DELIVERED','VIEWED'].includes(message.status)) return 'out';
  return 'unknown';
}

function messageKey(message) {
  return message?._id ?? message?.id ?? message?.uuid ?? message?.external_id;
}

// Só une segmentos quando o encerramento anterior coincide com o início do
// repasse do mesmo contato. Reaberturas e vínculos ambíguos ficam separados.
function linkedSegments(current, messages) {
  const segments = new Map();
  for (const message of messages) {
    const id = message.attendance?._id;
    if (!id) continue;
    const info = message.attendance_info;
    const segment = segments.get(id) ?? {id};
    segment.type ??= message.attendance.type;
    if (info?.started_at) segment.start = Date.parse(info.started_at);
    if (info?.finished_at) segment.end = Date.parse(info.finished_at);
    if (info?.first_message === true) segment.hasFirst = true;
    segments.set(id,segment);
  }
  let segment = segments.get(current?._id) ?? {id:current?._id};
  segment.type ??= current?.type;
  segment.start ??= Date.parse(current?.started_at);
  const ids = new Set([segment.id]);
  while (segment.type === 'TRANSFER' && Number.isFinite(segment.start)) {
    const previous = [...segments.values()].filter(s=>!ids.has(s.id) && s.end===segment.start && ['ATTEND','TRANSFER'].includes(s.type));
    if (previous.length!==1) break;
    segment = previous[0];
    ids.add(segment.id);
  }
  return {ids, root:segment.type==='ATTEND' && segment.hasFirst ? segment.id : null};
}

const TOPIC_RULES = [
  ['Guia DAS', /\bdas\b|guia\s+das|pgdas|dasn/],
  ['Simples Nacional', /simples\s+nacional|fator\s+r|sublimite|desenquadramento|\bmei\b/],
  ['Folha de Pagamento', /\bfolha\b|holerite|contracheque|salari[oa]|adiantamento|decimo\s+terceiro|\b13o\b|pro[\s-]?labore|ferias|rescisao|admissao|demissao|aviso\s+previo/],
  ['eSocial', /esocial|e-social|\bsst\b|s-?(?:12|22)\d{2}/],
  ['FGTS Digital', /\bfgts\b|sefip|grrf|conectividade/],
  ['Nota Fiscal', /nota\s+fiscal|\bnf\b|\bnfe\b|\bnf-e\b|\bnfse\b|\bnfs-e\b|\bnfce\b|danfe|\bxml\b|cancelar\s+nota|\biss\b|\bicms\b|\bcfop\b/],
  ['EFD-Reinf', /reinf|dctf|dctfweb|sped\s+fiscal|sped\s+contabil|\becd\b|\becf\b/],
  ['Certidão Negativa', /certidao|\bcnd\b|regularidade\s+fiscal|situacao\s+fiscal|pendencia\s+fiscal|\becac\b|e-cac/],
  ['IRPJ / CSLL', /\birpj\b|\bcsll\b|\bdarf\b|\bpis\b|\bcofins\b|lucro\s+presumido|lucro\s+real|imposto\s+de\s+renda|\birpf\b|\bdirf\b/],
  ['Parcelamento PGFN', /parcelamento|\bpgfn\b|divida\s+ativa|regularize|reparcelamento/],
  ['Alteração Contratual', /alteracao\s+contratual|contrato\s+social|junta\s+comercial|abertura\s+de\s+empresa|baixa\s+de\s+empresa|\bcnpj\b|alvara|inscricao\s+(?:estadual|municipal)|procuracao|certificado\s+digital/],
  ['Balancete', /balancete|balanco|\bdre\b|faturamento|informe\s+de\s+rendimentos|extrato\s+bancario|conciliacao/],
  ['Honorários / Financeiro', /\bboleto\b|honorario|mensalidade|\bfatura\b|comprovante\s+de\s+pagamento/]
];

function foldText(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function classifyMessageTopics(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const normalized = foldText(text);
  const matched = [];
  for (const [label, pattern] of TOPIC_RULES) {
    if (pattern.test(normalized)) matched.push(label);
  }
  return matched;
}

function extractList(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.docs)) return body.docs;
  return [];
}

function inferSectorFromName(name) {
  if (typeof name !== 'string') return null;
  const parts = name.split(/\s[-–—]\s/).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const candidate = parts[parts.length - 1];
    if (candidate.length >= 2 && candidate.length <= 40) return candidate;
  }
  if (foldText(name).includes('recepcao')) return 'Recepção';
  return null;
}

function resolveDepartmentName(raw, departmentById) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const resolved = resolveDepartmentName(item, departmentById);
      if (resolved) return resolved;
    }
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (departmentById.has(trimmed)) return departmentById.get(trimmed);
    if (/^[0-9a-f]{24}$/i.test(trimmed)) return null;
    return trimmed;
  }
  if (typeof raw === 'object') {
    if (typeof raw.name === 'string' && raw.name.trim()) return raw.name.trim();
    if (typeof raw.title === 'string' && raw.title.trim()) return raw.title.trim();
    const id = raw._id ?? raw.id ?? raw.department_id ?? raw.company_department_id;
    if (typeof id === 'string' && departmentById.has(id.trim())) {
      return departmentById.get(id.trim());
    }
    if (raw.department) return resolveDepartmentName(raw.department, departmentById);
  }
  return null;
}

// O início de um segmento TRANSFER não prova o início da espera do cliente.
// Só publicamos duração quando o histórico contém o começo da sequência.
function inspectHistory(item, messages) {
  const att = item.company_contact.attendance;
  const result = {state: 'unknown', since: null, lastAgent: null, latest: null, replies: [], first: null, transfers:0, topicHits: [], topic: null, outsideHours: false};
  if (!att?._id) return result;
  const chain = linkedSegments(att,messages);
  const transfers = new Set(messages.filter(m=>m.attendance?.type==='TRANSFER' && chain.ids.has(m.attendance._id)).map(m=>m.attendance._id));
  if (att.type==='TRANSFER') transfers.add(att._id);
  result.transfers = transfers.size;
  const ordered = messages.toSorted((a,b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  let startKnown = false, pending = null, firstEligible = false, latestInbound = null;
  for (const message of ordered) {
    const time = Date.parse(message.created_at);
    const kind = direction(message);
    if (kind !== 'skip' && Number.isFinite(time) && message.content_type !== 'LINK' && typeof message.content === 'string') {
      for (const topic of classifyMessageTopics(message.content)) {
        result.topicHits.push({topic, time});
        result.topic = topic;
      }
    }
    if (!chain.ids.has(message.attendance?._id)) continue;
    if (!Number.isFinite(time)) return {...result, state:'unknown', since:null, replies:[], first:null, outsideHours:false};
    if (message.attendance_info?.first_message === true && message.attendance?._id === chain.root) {
      startKnown = true;
      firstEligible = true;
    }
    if (kind === 'skip') continue;
    result.latest = time;
    if (kind === 'unknown') {
      result.state = 'unknown';
      result.since = null;
      pending = null;
      startKnown = false;
      firstEligible = false;
    } else if (kind === 'in') {
      latestInbound = time;
      pending ??= time;
      result.state = 'pending';
      result.since = startKnown ? pending : null;
    } else {
      result.state = 'answered';
      result.lastAgent = message.company_user.name ?? null;
      if (pending !== null && startKnown) {
        const reply = {at:time, duration:workingMinutes(pending,time), agent:message.company_user.name || 'Atendente sem nome', agentId:message.company_user._id};
        result.replies.push(reply);
        if (firstEligible) result.first = reply;
        firstEligible = false;
      }
      pending = null;
      result.since = null;
      startKnown = true;
    }
  }
  const checkTs = result.since ?? latestInbound;
  result.outsideHours = Number.isFinite(checkTs) ? workingMinutes(checkTs, checkTs + minute) === 0 : false;
  return result;
}

async function readHistory(get, item) {
  const contact = item.company_contact;
  const seen = new Set(), messages = [];
  const last = item.last_message;
  let page = 1;
  for (let i = 0; i < 4; i++) {
    const body = await get('/attendance-core/conversation/'+encodeURIComponent(contact._id)+'/message?page='+page+'&limit=30');
    if (!Array.isArray(body?.docs)) throw new Error('Formato de histórico desconhecido.');
    for (const msg of body.docs) {
      const id = messageKey(msg);
      if (!id || !Number.isFinite(Date.parse(msg.created_at))) throw new Error('Histórico incompleto.');
      if (seen.has(id)) continue;
      seen.add(id);
      messages.push(msg);
    }
    if (linkedSegments(contact.attendance,messages).root || body.hasNextPage !== true) break;
    if (!Number.isInteger(body.nextPage) || body.nextPage <= page) break;
    page = body.nextPage;
  }
  if (messageKey(last) && !seen.has(messageKey(last))) messages.push(last);
  return inspectHistory(item,messages);
}

function displayRow(item, history, now, directory) {
  const contact = item.company_contact;
  const owner = contact.attendance?.company_user;
  const ownerId = owner?._id ?? null;
  const departmentById = directory?.departmentById ?? new Map();
  const userById = directory?.userById ?? new Map();
  const sector =
    resolveDepartmentName(
      owner?.department ??
        contact.attendance?.department ??
        contact.required_department ??
        contact.department,
      departmentById
    ) ??
    (ownerId ? userById.get(ownerId)?.sector ?? null : null) ??
    inferSectorFromName(owner?.name);
  const today = r => Math.floor(officeMinute(r.at)/day) === Math.floor(officeMinute(now)/day) && r.at <= now;
  const topicHits = (history.topicHits ?? []).filter(hit => hit.time <= now && hit.time >= now - day * minute);
  return {client:contact.name || 'Contato sem nome', owner:owner?.name ?? null,
    ownerId, sector:typeof sector==='string' && sector ? sector : null,
    state:history.state, lastAgent:history.lastAgent, latest:history.latest, transfers:history.transfers,
    topic:history.topic ?? null, topicHits, outsideHours:Boolean(history.outsideHours),
    wait:history.since !== null && history.since <= now ? workingMinutes(history.since,now) : null,
    first:history.first && today(history.first) ? history.first.duration : null,
    replies:history.replies.filter(today).map(({duration,agent,agentId})=>({duration,agent,agentId}))};
}

async function loadDirectory(get, {throwOnError = false} = {}) {
  const departmentById = new Map();
  try {
    const deptBody = await get('/messenger-admin/company/department?limit=200');
    for (const dept of extractList(deptBody)) {
      const id = dept?._id ?? dept?.id;
      const name = typeof dept?.name === 'string' ? dept.name.trim() : '';
      if (typeof id === 'string' && id && name) departmentById.set(id, name);
    }
  } catch (error) {
    if (throwOnError || error?.status === 401 || error?.name === 'AbortError') throw error;
  }

  const userById = new Map();
  try {
    const userBody = await get('/messenger-admin/company/user?active=true&limit=200');
    for (const user of extractList(userBody)) {
      if (user?.active === false) continue;
      const id = user?._id ?? user?.id;
      if (typeof id !== 'string' || !id) continue;
      const name = typeof user.name === 'string' && user.name.trim() ? user.name.trim() : 'Atendente sem nome';
      const sector =
        resolveDepartmentName(
          user.department ??
            user.company_department ??
            user.company_department_list ??
            user.departments ??
            user.company_department_id,
          departmentById
        ) ?? inferSectorFromName(name);
      userById.set(id, {id, name, sector});
    }
  } catch (error) {
    if (throwOnError || error?.status === 401 || error?.name === 'AbortError') throw error;
  }

  return {departmentById, userById};
}

function buildStaff(rows, directory) {
  const staffMap = new Map();
  const userById = directory?.userById ?? new Map();
  for (const [id, user] of userById) {
    staffMap.set(id, {...user});
  }
  for (const row of rows) {
    if (row.ownerId && !staffMap.has(row.ownerId)) {
      staffMap.set(row.ownerId, {
        id: row.ownerId,
        name: row.owner ?? 'Atendente sem nome',
        sector: row.sector ?? inferSectorFromName(row.owner)
      });
    }
    for (const reply of row.replies) {
      if (reply.agentId && !staffMap.has(reply.agentId)) {
        const known = userById.get(reply.agentId);
        staffMap.set(reply.agentId, {
          id: reply.agentId,
          name: known?.name ?? reply.agent,
          sector: known?.sector ?? inferSectorFromName(reply.agent) ?? row.sector ?? null
        });
      }
    }
  }
  return [...staffMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function createReader(options = {}) {
  const {directoryTtlMs = 60 * 60_000} = options;
  let cache = new Map();
  let directory = null;
  let directoryLoadedAt = null;
  return async function snapshot(get, now = Date.now(), progress = () => {}, onList) {
    const identity = await get('/messenger-admin/auth/me');
    if (typeof identity?._id !== 'string' || !identity._id) throw new Error('Identidade do Messenger não confirmada.');
    const directoryExpired =
      !directory ||
      (Number.isFinite(directoryTtlMs) &&
        directoryTtlMs > 0 &&
        directoryLoadedAt !== null &&
        now - directoryLoadedAt >= directoryTtlMs);
    if (directoryExpired) {
      try {
        directory = await loadDirectory(get, {throwOnError: Boolean(directory)});
        directoryLoadedAt = now;
      } catch (error) {
        if (!directory || error?.status === 401 || error?.name === 'AbortError') throw error;
      }
    }
    const body = await get('/attendance-core/conversation/attendance/all');
    if (!Array.isArray(body)) throw new Error('Formato da lista de atendimentos desconhecido.');
    const items = new Map();
    for (const item of body) {
      if (typeof item?.type !== 'string') throw new Error('Canal de atendimento desconhecido.');
      if (item.type !== 'WHATSAPP') continue;
      const id = item.company_contact?._id;
      if (typeof id !== 'string' || !id) throw new Error('Conversa sem identificador.');
      if (items.has(id)) throw new Error('A lista contém atendimentos duplicados para o mesmo contato.');
      items.set(id,item);
    }
    const nextCache = new Map(), rows = [];
    if (onList) {
      const initialRows = Array.from(items.values(), item =>
        displayRow(item,inspectHistory(item,item.last_message ? [item.last_message] : []),now,directory));
      onList({asOf:new Date(now).toISOString(),rows:initialRows,staff:buildStaff(initialRows,directory),partial:true});
    }
    let incomplete = 0;
    for (const [id,item] of items) {
      progress(rows.length+1,items.size);
      const contact = item.company_contact, att = contact.attendance;
      const key = JSON.stringify([id,att?._id,att?.type,messageKey(item.last_message),item.last_message?.status]);
      let history = messageKey(item.last_message) && cache.get(key);
      if (!history) {
        try {
          history = await readHistory(get,item);
          nextCache.set(key,history);
        } catch (error) {
          if ([401,403,429].includes(error.status) || error.name === 'AbortError') throw error;
          history = inspectHistory(item,item.last_message ? [item.last_message] : []);
          incomplete++;
        }
      } else nextCache.set(key,history);
      rows.push(displayRow(item,history,now,directory));
    }
    cache = nextCache;
    return {asOf:new Date(now).toISOString(), rows, staff:buildStaff(rows,directory), incomplete};
  };
}
