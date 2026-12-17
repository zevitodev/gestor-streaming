// Comunicado agendado: validação, disparo na hora certa, cancelamento e envio para um cliente só.
// Modo teste: nada é enviado de verdade. Rode com: node --test
const { test, mock, before } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-teste-'));
process.env.TZ = 'America/Sao_Paulo';
Object.assign(process.env, { MODO_TESTE: 'sim', EVOLUTION_URL: '', PROVEDOR: 'evolution', ADMIN_TELEFONE: '5511900000000' });

mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 14, 0, 0) });
const agora = (d, h, m = 0) => mock.timers.setTime(new Date(2026, 5, d, h, m, 0).getTime());

const { q } = require('../src/db');
const ex = require('../src/extras');

let ana, bia;
before(() => {
  const g = Number(q("INSERT INTO servicos (nome, custo_mensal, vagas) VALUES ('Disney 1', 40, 4)").run().lastInsertRowid);
  ana = Number(q("INSERT INTO membros (nome, telefone, servico_id, valor) VALUES ('Ana Lima', '5511911110001', ?, 15)").run(g).lastInsertRowid);
  bia = Number(q("INSERT INTO membros (nome, telefone, servico_id, valor) VALUES ('Bia Souza', '5511911110002', ?, 15)").run(g).lastInsertRowid);
});
const enviadas = () => q("SELECT telefone, conteudo FROM mensagens WHERE direcao = 'enviada' ORDER BY id").all();

test('valida a data: no passado, cedo demais, longe demais ou malformada', () => {
  agora(10, 14);
  assert.throws(() => ex.validarAgendamento('2026-06-10T13:00'), /1 minuto à frente/);
  assert.throws(() => ex.validarAgendamento('2026-06-10T14:00'), /1 minuto à frente/);
  assert.throws(() => ex.validarAgendamento('2026-12-31T10:00'), /90 dias/);
  assert.throws(() => ex.validarAgendamento('2026-02-30T10:00'), /inválidas/);
  assert.throws(() => ex.validarAgendamento('amanhã'), /inválidas/);
  assert.equal(ex.validarAgendamento('2026-06-11T09:30'), '2026-06-11T09:30');
});

test('agendado sai só na hora marcada, com a lista de quem recebe montada na hora', async () => {
  agora(10, 14);
  const r = ex.enviarComunicado({ alvo: 'todos', texto: 'Olá, {nome}! Manutenção amanhã às 22h.', agendar_para: '2026-06-11T09:30' });
  assert.equal(r.agendado_para, '2026-06-11T09:30');
  assert.equal(r.total, 2);
  const antes = enviadas().length;

  agora(11, 9, 29);
  assert.equal(await ex.processarAgendados(), null, '09:29: ainda não');
  assert.equal(enviadas().length, antes);

  // Bia sai antes do horário: não recebe
  q('UPDATE membros SET ativo = 0 WHERE id = ?').run(bia);
  agora(11, 9, 30);
  await ex.processarAgendados();
  const novas = enviadas().slice(antes);
  assert.deepEqual(novas.map((m) => m.telefone), ['5511911110001']);
  assert.equal(novas[0].conteudo, 'Olá, Ana! Manutenção amanhã às 22h.');
  const c = q('SELECT * FROM comunicados WHERE id = ?').get(r.id);
  assert.equal(c.status, 'concluido');
  assert.equal(c.total, 1);
  assert.equal(await ex.processarAgendados(), null, 'não envia de novo');
  q('UPDATE membros SET ativo = 1 WHERE id = ?').run(bia);
});

test('cancelado não sai; enviado não pode ser cancelado', async () => {
  agora(12, 10);
  const r = ex.enviarComunicado({ alvo: 'todos', texto: 'Promoção de fim de semana!', agendar_para: '2026-06-12T18:00' });
  ex.cancelarComunicado(r.id);
  assert.throws(() => ex.cancelarComunicado(r.id), /já enviado/);
  const antes = enviadas().length;
  agora(12, 18, 5);
  await ex.processarAgendados();
  assert.equal(enviadas().length, antes);
  assert.equal(q('SELECT status FROM comunicados WHERE id = ?').get(r.id).status, 'cancelado');
});

test('vários vencidos saem um por vez, do mais antigo para o mais novo', async () => {
  agora(13, 8);
  const a = ex.enviarComunicado({ alvo: 'todos', texto: 'Primeiro aviso', agendar_para: '2026-06-13T09:00' });
  const b = ex.enviarComunicado({ alvo: 'todos', texto: 'Segundo aviso', agendar_para: '2026-06-13T08:30' });
  agora(13, 9, 1);
  await ex.processarAgendados();
  assert.equal(q('SELECT status FROM comunicados WHERE id = ?').get(b.id).status, 'concluido');
  assert.equal(q('SELECT status FROM comunicados WHERE id = ?').get(a.id).status, 'agendado');
  await ex.processarAgendados();
  assert.equal(q('SELECT status FROM comunicados WHERE id = ?').get(a.id).status, 'concluido');
});

test('mensagem para um cliente só (agora e agendada)', async () => {
  agora(14, 10);
  const antes = enviadas().length;
  const r = ex.enviarComunicado({ alvo: `membro:${bia}`, texto: 'Oi, {nome}, tudo certo com seu acesso?' });
  assert.equal(r.total, 1);
  await r.pronto;
  const novas = enviadas().slice(antes);
  assert.deepEqual(novas.map((m) => m.telefone), ['5511911110002']);
  assert.match(q('SELECT alvo FROM comunicados WHERE id = ?').get(r.id).alvo, /cliente Bia Souza/);
  assert.throws(() => ex.enviarComunicado({ alvo: 'membro:99999', texto: 'teste de envio' }), /Cliente não encontrado/);

  // cliente desativado antes do horário: o agendamento não sai e fica registrado o motivo
  const s = ex.enviarComunicado({ alvo: `membro:${ana}`, texto: 'Lembrete combinado', agendar_para: '2026-06-14T11:00' });
  q('UPDATE membros SET ativo = 0 WHERE id = ?').run(ana);
  agora(14, 11);
  await ex.processarAgendados();
  const c = q('SELECT status, nota FROM comunicados WHERE id = ?').get(s.id);
  assert.equal(c.status, 'interrompido');
  assert.match(c.nota, /não está mais ativo/);
});

test('lista: agendados primeiro, do mais próximo ao mais distante', () => {
  agora(15, 10);
  q('UPDATE membros SET ativo = 1');
  ex.enviarComunicado({ alvo: 'todos', texto: 'Mais longe', agendar_para: '2026-06-20T10:00' });
  ex.enviarComunicado({ alvo: 'todos', texto: 'Mais perto', agendar_para: '2026-06-16T10:00' });
  const l = ex.listarComunicados();
  assert.deepEqual(l.slice(0, 2).map((c) => c.texto), ['Mais perto', 'Mais longe']);
  assert.ok(l.slice(2).every((c) => c.status !== 'agendado'));
});
