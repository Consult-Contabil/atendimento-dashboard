import assert from 'node:assert/strict';
import test from 'node:test';
import {createReader,workingMinutes} from './messenger.mjs';

const ts = time => '2026-12-09T'+time+':00-03:00';
const now = Date.parse(ts('11:00'));
const agent = {_id:'agent',name:'Consultora'};
const segment = {_id:'a',type:'ATTEND',company_user:agent};
const message = (id,time,type,attendance=segment,more={}) => ({
  _id:id, created_at:ts(time), type, attendance, internal_message:false,
  status:'DELIVERED', company_user:type==='OUTBOUND'?agent:null,...more
});
const start = message('1','09:00','INBOUND',segment,{attendance_info:{first_message:true}});
const response = message('2','09:10','OUTBOUND');
const repeat = message('3','09:20','INBOUND');

function api(pages,{attendance=segment,last=pages[0][0],onHistory,departments=[],users=[]}={}) {
  return async path => {
    if (path==='/messenger-admin/auth/me') return {_id:'manager'};
    if (path.startsWith('/messenger-admin/company/department')) return {docs:departments};
    if (path.startsWith('/messenger-admin/company/user')) return {docs:users};
    if (path.endsWith('/attendance/all')) return [{type:'WHATSAPP',company_contact:{_id:'client',name:'Cliente',attendance},last_message:last}];
    const page = Number(new URL(path,'https://example.com').searchParams.get('page'));
    onHistory?.(page);
    return {docs:pages[page-1],hasNextPage:page<pages.length,nextPage:page+1};
  };
}

test('reconstrói pedidos entre páginas, ignora internos e reaproveita o histórico inalterado',async()=>{
  const log=[];
  const internal = message('4','10:00','OUTBOUND',segment,{internal_message:true});
  const get=api([[internal,repeat],[repeat,response,start]],{onHistory:p=>log.push(p)});
  const read=createReader();
  const [row]=(await read(get,now)).rows;
  assert.equal(row.wait,100);
  assert.equal(row.first,10);
  assert.deepEqual(row.replies,[{duration:10,agent:'Consultora',agentId:'agent'}]);
  assert.equal((await read(get,now+60_000)).rows[0].wait,101);
  assert.deepEqual(log,[1,2]);
});

test('mantém a espera em repasse com gap realista, isola repasses ambíguos e reconhece raiz TRANSFER',async()=>{
  const transfer={_id:'b',type:'TRANSFER',started_at:'2026-12-09T10:00:00.110-03:00'};
  const internalHandoff=message('4','10:00','OUTBOUND',transfer,{created_at:'2026-12-09T10:00:00.110-03:00',internal_message:true,attendance_info:{first_message:true,started_at:transfer.started_at}});
  const after=message('5','10:08','INBOUND',transfer);
  const before={...repeat,attendance_info:{last_message:true,finished_at:ts('10:00')}};
  const [joined]=(await createReader()(api([[after,internalHandoff],[before,response,start]],{attendance:transfer}),now)).rows;
  assert.equal(joined.wait,100);
  assert.equal(joined.waitEstimated,false);
  assert.equal(joined.transferPending,true);
  assert.equal(joined.transfers,1);

  // Mesmo sem nova mensagem do cliente após transferir, a espera do segmento anterior continua monitorada
  const [joinedSilent]=(await createReader()(api([[internalHandoff],[before,response,start]],{attendance:transfer}),now)).rows;
  assert.equal(joinedSilent.state,'pending');
  assert.equal(joinedSilent.wait,100);
  assert.equal(joinedSilent.waitEstimated,false);
  assert.equal(joinedSilent.transferPending,true);

  // Vínculo ambíguo (anterior sem finished_at) não une o histórico, mas preserva espera mínima no segmento atual
  const afterWithFirst={...after,attendance_info:{first_message:true,started_at:transfer.started_at}};
  const [ambiguous]=(await createReader()(api([[afterWithFirst],[repeat,response,start]],{attendance:transfer}),now)).rows;
  assert.equal(ambiguous.state,'pending');
  assert.equal(ambiguous.wait,52);
  assert.equal(ambiguous.waitEstimated,true);
  assert.equal(ambiguous.transferPending,true);
  assert.equal(ambiguous.first,null);

  // Atendimento raiz TRANSFER vindo direto da triagem (após atendimento antigo já encerrado) resolve na página 1
  const oldClosed=message('0','08:00','OUTBOUND',{_id:'old',type:'ATTEND'},{attendance_info:{first_message:true,last_message:true,started_at:ts('07:50'),finished_at:ts('08:10')}});
  const triageStart=message('6','10:00','INBOUND',transfer,{attendance_info:{first_message:true,started_at:transfer.started_at}});
  const pageLog=[];
  const [triage]=(await createReader()(api([[triageStart,oldClosed],[start]],{attendance:transfer,onHistory:p=>pageLog.push(p)}),now)).rows;
  assert.deepEqual(pageLog,[1]);
  assert.equal(triage.state,'pending');
  assert.equal(triage.wait,60);
  assert.equal(triage.waitEstimated,false);
  assert.equal(triage.transferPending,true);
});

test('sinaliza transferência sem fala do novo responsável e ignora REVOKED/BROADCAST_LIST',async()=>{
  const transfer={_id:'b',type:'TRANSFER',started_at:ts('10:00')};
  const handoffNotice=message('3','09:59','OUTBOUND',segment);
  const internalHandoff=message('4','10:00','OUTBOUND',transfer,{internal_message:true,attendance_info:{first_message:true,started_at:ts('10:00')}});
  const prevEnd={...handoffNotice,attendance_info:{last_message:true,finished_at:ts('10:00')}};
  const [waitingNewOwner]=(await createReader()(api([[internalHandoff,prevEnd,start]],{attendance:transfer}),now)).rows;
  assert.equal(waitingNewOwner.state,'pending');
  assert.equal(waitingNewOwner.wait,60);
  assert.equal(waitingNewOwner.waitEstimated,false);
  assert.equal(waitingNewOwner.transferPending,true);

  const newOwner={_id:'agent-2',name:'Novo Consultor'};
  const newOwnerReply=message('5','10:15','OUTBOUND',transfer,{company_user:newOwner});
  const [answeredByNewOwner]=(await createReader()(api([[newOwnerReply,internalHandoff,prevEnd,start]],{attendance:transfer}),now)).rows;
  assert.equal(answeredByNewOwner.state,'answered');
  assert.equal(answeredByNewOwner.wait,null);
  assert.equal(answeredByNewOwner.transferPending,false);

  const revoked=message('6','09:30','OUTBOUND',segment,{status:'REVOKED'});
  const broadcast=message('7','09:40','OUTBOUND',{_id:'bc',type:'BROADCAST_LIST'});
  const [withNoise]=(await createReader()(api([[broadcast,revoked,repeat,response,start]]),now)).rows;
  assert.equal(withNoise.state,'pending');
  assert.equal(withNoise.wait,100);
  assert.equal(withNoise.waitEstimated,false);
});

test('ignora entrega automática de tarefa, não transforma erro de autenticação em zero',async()=>{
  const delivery=message('4','10:30','OUTBOUND',{...segment,type:'GESTTA_TASK_CLOSED'});
  const [row]=(await createReader()(api([[delivery,repeat,response,start]]),now)).rows;
  assert.equal(row.state,'pending');
  const failed=api([[repeat]],{onHistory:()=>{throw Object.assign(new Error(),{status:401})}});
  await assert.rejects(createReader()(failed,now),e=>e.status===401);
});

test('marca cobertura parcial, preserva espera mínima e calcula expediente de 07:30 às 17:30',async()=>{
  const failed=api([[repeat]],{onHistory:()=>{throw new Error('offline')}});
  const result=await createReader()(failed,now);
  assert.equal(result.incomplete,1);
  assert.equal(result.rows[0].state,'pending');
  assert.equal(result.rows[0].wait,100);
  assert.equal(result.rows[0].waitEstimated,true);

  // Resposta atrasada (> 15 min) sem startKnown ainda entra em replies para não inflar SLA, sem contaminar first
  const lateReply=message('8','09:50','OUTBOUND');
  const [truncated]=(await createReader()(api([[lateReply,repeat]]),now)).rows;
  assert.equal(truncated.state,'answered');
  assert.equal(truncated.first,null);
  assert.deepEqual(truncated.replies,[{duration:30,agent:'Consultora',agentId:'agent'}]);

  assert.equal(workingMinutes(Date.parse('2026-12-04T17:28:00-03:00'),Date.parse('2026-12-07T07:33:00-03:00')),5);
  assert.equal(workingMinutes(Date.parse('2026-12-09T07:00:00-03:00'),Date.parse('2026-12-09T07:30:00-03:00')),0);
  assert.equal(workingMinutes(Date.parse('2026-12-09T07:29:00-03:00'),Date.parse('2026-12-09T07:35:00-03:00')),5);
  assert.equal(workingMinutes(Date.parse('2026-12-09T17:25:00-03:00'),Date.parse('2026-12-09T18:00:00-03:00')),5);
});

test('resolve setores pelo cadastro de departamentos/usuários, fallback por nome e inclui ociosos em staff',async()=>{
  const get = api([[response, start]], {
    departments: [{_id:'dep-fiscal', name:'Fiscal'}, {_id:'dep-dp', name:'Dep. Pessoal'}],
    users: [
      {_id:'agent', name:'Consultora', company_department_list:['dep-fiscal']},
      {_id:'idle-1', name:'Bruno - Contábil'},
      {_id:'idle-2', name:'Mariana', department:'dep-dp'},
      {_id:'inactive', name:'Inativo', active:false, department:'dep-fiscal'}
    ]
  });
  const result = await createReader()(get, now);
  assert.equal(result.rows[0].sector, 'Fiscal');
  assert.deepEqual(result.staff.map(p => [p.id, p.sector]), [
    ['idle-1', 'Contábil'],
    ['agent', 'Fiscal'],
    ['idle-2', 'Dep. Pessoal']
  ]);
});

test('classifica assuntos em memória sem expor o texto bruto das mensagens',async()=>{
  const secretText = 'Preciso da Guia DAS e da certidão negativa urgente!';
  const prevText = 'Fechamento da folha de pagamento';
  const msgPrev = message('0', '06:00', 'INBOUND', segment, {content: prevText, content_type: 'CHAT'});
  const msgNow = message('1', '09:30', 'INBOUND', segment, {content: secretText, content_type: 'CHAT', attendance_info:{first_message:true}});
  const get = api([[msgNow, msgPrev]]);
  const result = await createReader()(get, now);
  const [row] = result.rows;
  assert.equal(row.topic, 'Certidão Negativa');
  assert.deepEqual(row.topicHits.map(h => h.topic), ['Folha de Pagamento', 'Guia DAS', 'Certidão Negativa']);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretText), false);
  assert.equal(serialized.includes(prevText), false);
});

test('recarrega departamentos e usuários após directoryTtlMs e mantém cache anterior em erro transitório',async()=>{
  let phase = 0;
  const get = async path => {
    if (path === '/messenger-admin/auth/me') return {_id:'manager'};
    if (path.startsWith('/messenger-admin/company/department')) {
      if (phase === 1) throw Object.assign(new Error('temporary outage'), {status: 503});
      return {docs: phase === 0 ? [{_id:'dep-1', name:'Fiscal'}] : [{_id:'dep-1', name:'Contábil'}]};
    }
    if (path.startsWith('/messenger-admin/company/user')) {
      return {docs: [{_id:'agent', name:'Consultora', department:'dep-1'}]};
    }
    if (path.endsWith('/attendance/all')) {
      return [{type:'WHATSAPP', company_contact:{_id:'client', name:'Cliente', attendance:segment}, last_message:start}];
    }
    return {docs:[start], hasNextPage:false};
  };

  const read = createReader({directoryTtlMs: 60_000});
  const first = await read(get, now);
  assert.equal(first.rows[0].sector, 'Fiscal');

  phase = 1;
  const duringOutage = await read(get, now + 65_000);
  assert.equal(duringOutage.rows[0].sector, 'Fiscal');

  phase = 2;
  const refreshed = await read(get, now + 130_000);
  assert.equal(refreshed.rows[0].sector, 'Contábil');
});
