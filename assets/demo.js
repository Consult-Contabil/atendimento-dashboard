// Amostra fictícia de quarta-feira, 09/12/2026. Horários em minutos
// relativos à meia-noite local dessa data. Cada registro é um atendimento.
const demo = (() => {
  const now = 17 * 60 + 7;
  const staff = [
    ['Rafael Mendes', 'Fiscal', 10, 'Online'],
    ['Camila Duarte', 'Dep. Pessoal', 10, 'Online'],
    ['Juliana Costa', 'Contábil', 10, 'Online'],
    ['Lucas Silveira', 'Societário', 10, 'Online'],
    ['Mariana Rocha', 'Fiscal', 10, 'Online'],
    ['Bruno Almeida', 'Dep. Pessoal', 10, 'Em pausa'],
    ['Fernanda Lima', 'Contábil', 10, 'Online'],
    ['Tiago Ferreira', 'Fiscal', 10, 'Online']
  ].map(([name, sector, capacity, presence], id) => ({id, name, sector, capacity, presence}));
  const clients = [
    ['Metalúrgica Horizonte', 'Fiscal', 'Guia DAS', 'Guia DAS vencendo hoje e o portal deu erro ao gerar.'],
    ['Clínica Vida & Saúde', 'Dep. Pessoal', 'Folha / eSocial', 'Enviei os dados de admissão ontem. Conseguiram conferir?'],
    ['TechSul Soluções', 'Fiscal', 'Nota Fiscal / ISS', 'Dúvida sobre a retenção de ISS na nota de serviço.'],
    ['Transportadora Veloce', 'Contábil', 'Balancete', 'O banco pediu o balancete assinado até as 18h.'],
    ['Padaria Central', 'Societário', 'Certidão Negativa', 'Precisamos da certidão para renovar o alvará.'],
    ['Construtora Alvorada', 'Fiscal', 'EFD-Reinf', 'Vou enviar os XMLs assim que o financeiro liberar.'],
    ['Livraria Aurora', 'Contábil', 'Balancete', 'O extrato do mês já está disponível para conferência.'],
    ['Oficina Primavera', 'Dep. Pessoal', 'Folha / eSocial', 'Podem conferir o fechamento da folha?'],
    ['Ateliê das Flores', 'Fiscal', 'Guia DAS', 'Qual é o vencimento da guia deste mês?'],
    ['Café do Largo', 'Societário', 'Certidão Negativa', 'Recebemos a certidão. Podem verificar a validade?'],
    ['Estúdio Ipê', 'Fiscal', 'Nota Fiscal / ISS', 'Enviei a nota corrigida para conferência.'],
    ['Armazém do Vale', 'Fiscal', 'Guia DAS', 'Preciso de uma segunda via da guia.']
  ].map(([name, sector, topic, excerpt], id) => ({id, name, sector, topic, excerpt}));
  const sessions = [];
  function add(client, owner, start, end, events, options = {}) {
    sessions.push({client, owner, start, end, events, ...options});
  }
  const incoming = time => ({type: 'in', time});
  const outgoing = (time, agent) => ({type: 'out', time, agent});
  const transfer = time => ({type: 'transfer', time});
  // Conversas abertas. Um repasse ou uma nova cobrança não reinicia a espera.
  add(0, null, now-78, null, [incoming(now-78), incoming(now-16)], {priority: true});
  add(1, 1, now-66, null, [incoming(now-66), outgoing(now-57, 5), incoming(now-32), transfer(now-18)], {priority: true, friction: true});
  add(2, 0, now-48, null, [incoming(now-48), outgoing(now-40, 7), transfer(now-27), incoming(now-19)]);
  add(3, 2, now-14, null, [incoming(now-14)], {priority: true});
  add(4, null, now-11, null, [incoming(now-11)]);
  add(5, 0, now-89, null, [incoming(now-89), outgoing(now-73, 0)], {awaitingClient: true});
  add(6, 6, now-42, null, [incoming(now-42), outgoing(now-39, 6)], {awaitingClient: true});
  add(7, 1, now-6, null, [incoming(now-6)]);
  add(8, 0, now-35, null, [incoming(now-35), outgoing(now-26, 0)]);
  add(9, 3, now-41, null, [incoming(now-41), outgoing(now-35, 3)]);
  add(10, 7, now-25, null, [incoming(now-25), outgoing(now-8, 7)]);
  add(11, 0, now-28, null, [incoming(now-28), outgoing(now-17, 0)]);
  // Histórico reproduzível para horas de abertura, comparações e tendências.
  // Os mesmos registros alimentam a fila, os cartões e os agrupamentos.
  for (let day = -38; day <= 0; day++) {
    const weekday = ((day + 3) % 7 + 7) % 7;
    if (weekday === 0 || weekday === 6) continue;
    const count = day === 0 ? 19 : 15;
    for (let i = 0; i < count; i++) {
      // Parte da fila atual contém clientes que fizeram o primeiro contato hoje.
      const morningClients = [0, 1, 5, 6, 8, 10, 11];
      const client = day === 0 ? morningClients[i % morningClients.length] :
        (i * 7 + (day + 38) * 5) % clients.length;
      const people = staff.filter(person => person.sector === clients[client].sector);
      const agent = people[(i + 38 + day) % people.length].id;
      const start = day * 1440 + 458 + i * 22;
      const wait = [4, 9, 13, 22, 6, 12, 8, 3, 18, 7, 66][(i + day + 38) % 11];
      const events = [incoming(start)];
      if (i % 4 === 0) events.push(transfer(start + 1));
      events.push(outgoing(start + wait, agent));
      if (i % 5 === 1) events.push(incoming(start + wait + 2));
      add(client, agent, start, start + wait + 8, events);
    }
  }
  return {now, staff, clients, sessions};
})();
