// Calendário de uma cobrança do começo ao fim, com a data simulada e um banco temporário.
// Usa o modo teste: nada é enviado de verdade (as mensagens só ficam registradas). Rode com: node --test
const { test, mock, before } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-teste-'));
process.env.TZ = 'America/Sao_Paulo';
Object.assign(process.env, {
  MODO_TESTE: 'sim', EVOLUTION_URL: '', PROVEDOR: 'evolution', AUTO_GRUPOS: 'sim', ADMIN_TELEFONE: '5511900000000',
  LEMBRETE_DIAS_ANTES: '2', COBRAR_ATRASO_APOS_DIAS: '2', REMOVER_APOS_DIAS: '5', TAXA_REATIVACAO: '2',
  MULTA_ATRASO_PERCENT: '0', MULTA_ATRASO_VALOR: '0', INDICACAO_DESCONTO_PERCENT: '0', CONVITE_AUTOMATICO: 'nao',
  HORA_ENVIO: '9', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '',
});

mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 1, 10, 0, 0) });
const dia = (d) => mock.timers.setTime(new Date(2026, 2, d, 10, 0, 0).getTime());

const { q, transacao, setConfig } = require('../src/db');
const n = require('../src/negocio');
const ex = require('../src/extras');

let membroId;
const pagamento = () => q("SELECT * FROM pagamentos WHERE membro_id = ? AND competencia = '2026-03'").get(membroId);
const avisos = () => JSON.parse(pagamento().avisos || '{}');
const membro = () => q('SELECT * FROM membros WHERE id = ?').get(membroId);

before(() => {
  const s = q("INSERT INTO servicos (nome, custo_mensal, dia_cobranca, vagas, grupo_jid, valor_membro) VALUES ('Netflix 1', 60, 5, 4, '123@g.us', 20)").run();
  membroId = Number(q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo) VALUES (?,?,?,?,?,1)')
    .run('Maria Teste', '5511988887777', Number(s.lastInsertRowid), 20, 10).lastInsertRowid);
  n.garantirMeses();
});

test('calendário: lembrete, vence hoje, atraso, último aviso, remoção com taxa e volta ao grupo', async () => {
  assert.equal(pagamento().vencimento, '2026-03-10');

  dia(7); await n.rotinaDiaria();
  assert.deepEqual(avisos(), {}, 'dia 7: ainda é cedo para lembrar');

  dia(8); await n.rotinaDiaria();
  assert.equal(avisos().lembrete, '2026-03-08', 'dia 8: lembrete 2 dias antes');

  dia(9); await n.rotinaDiaria();
  dia(10); await n.rotinaDiaria();
  assert.equal(avisos().hoje, '2026-03-10', 'dia 10: "vence hoje"');

  dia(11); await n.rotinaDiaria();
  assert.equal(avisos().atraso, undefined, 'dia 11: ainda não cobra atraso');

  dia(12); await n.rotinaDiaria();
  assert.equal(avisos().atraso, '2026-03-12', 'dia 12: cobrança de atraso');

  dia(13); await n.rotinaDiaria();
  dia(14); await n.rotinaDiaria();
  assert.equal(avisos().ultimo, '2026-03-14', 'dia 14: último aviso');
  assert.equal(membro().no_grupo, 1, 'dia 14: ainda no grupo');

  dia(15); await n.rotinaDiaria();
  assert.equal(membro().no_grupo, 0, 'dia 15: removido do grupo');
  assert.equal(pagamento().valor, 22, 'taxa de reativação de R$ 2 somada');
  assert.equal(avisos().removido, '2026-03-15');

  const r = await n.confirmarPagamento(pagamento().id, { avisarCliente: true });
  assert.equal(pagamento().status, 'pago');
  assert.equal(r.adicionadoAuto, true, 'pagou: volta ao grupo sozinho');
  assert.equal(membro().no_grupo, 1);
});

test('rotina não roda duas vezes no mesmo dia', async () => {
  dia(20);
  const a = await n.rotinaDiaria();
  const b = await n.rotinaDiaria();
  assert.ok(!a.pulou);
  assert.equal(b.pulou, true);
});

test('prazo extra: não remove durante o prazo e remove depois que ele passa', async () => {
  // Mensalidade de abril vencida, com prazo combinado até dia 3 de maio
  mock.timers.setTime(new Date(2026, 3, 20, 10).getTime());
  n.garantirMeses();
  const pg = q("SELECT * FROM pagamentos WHERE membro_id = ? AND competencia = '2026-04'").get(membroId);
  mock.timers.setTime(new Date(2026, 3, 28, 10).getTime());
  await ex.darPrazo(pg.id, { dias: 5, avisar: false });
  const pendentes = () => n.acoesPendentes().remover.map((p) => p.id);
  assert.ok(!pendentes().includes(pg.id), 'dentro do prazo: não entra na lista de remoção');
  mock.timers.setTime(new Date(2026, 4, 4, 10).getTime());
  assert.ok(pendentes().includes(pg.id), 'prazo vencido: entra na lista de remoção');
});

test('multa: nunca passa de 2% e não se soma à taxa de reativação', () => {
  setConfig('multa_ativo', '1'); setConfig('multa_pct', '30'); setConfig('multa_valor', '50'); setConfig('multa_apos', '1');
  const c = ex.configMulta();
  assert.equal(c.pct, 2, 'percentual salvo acima do teto é reduzido a 2%');
  assert.equal(ex.valorMulta(20, c), 0.4, 'R$ 50 fixos viram 2% de R$ 20 = R$ 0,40');
  assert.equal(ex.valorMulta(100, { pct: 1, valor: 0 }), 1);
  assert.throws(() => ex.salvarAjustes({ multa: { ativo: true, pct: 5, valor: 0, apos: 3 } }), /0 a 2%/);

  // Mensalidade que já tem taxa de reativação não recebe multa
  const pid = q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, avisos) VALUES (?, '2025-01', 22, '2025-01-10', '{\"taxa\":2}')").run(membroId).lastInsertRowid;
  ex.aplicarMultas();
  assert.equal(q('SELECT valor FROM pagamentos WHERE id = ?').get(pid).valor, 22);
  setConfig('multa_ativo', '0');
});

test('transação: erro no meio desfaz tudo', () => {
  const antes = q('SELECT COUNT(*) AS c FROM espera').get().c;
  assert.throws(() => transacao(() => {
    q("INSERT INTO espera (nome, telefone) VALUES ('A', '5511911111111')").run();
    throw new Error('falha no meio');
  }), /falha no meio/);
  assert.equal(q('SELECT COUNT(*) AS c FROM espera').get().c, antes);
  // aninhada vira parte da de fora
  transacao(() => { transacao(() => q("INSERT INTO espera (nome, telefone) VALUES ('B', '5511922222222')").run()); });
  assert.equal(q('SELECT COUNT(*) AS c FROM espera').get().c, antes + 1);
});
