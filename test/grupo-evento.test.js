// Entrada e saída do grupo avisadas pelo WhatsApp (GROUP_PARTICIPANTS_UPDATE) e resumo do mês.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

let resposta = '403';
const textos = [];
const chamadasAdd = [];
const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/group/updateParticipant')) { chamadasAdd.push(JSON.parse(corpo)); return res.end(JSON.stringify({ updateParticipants: [{ status: resposta }] })); }
    if (req.url.startsWith('/group/inviteCode')) return res.end(JSON.stringify({ inviteUrl: 'https://chat.whatsapp.com/TESTE' }));
    if (req.url.startsWith('/message/sendText')) { textos.push(JSON.parse(corpo)); return res.end(JSON.stringify({ key: { id: 'x' } })); }
    if (req.url.startsWith('/instance/connectionState')) return res.end(JSON.stringify({ instance: { state: 'open' } }));
    res.end('{}');
  });
});

let q, n, wa, ex, getConfig, sv, maria, joao, ana;
before(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-evgrupo-')), MODO_TESTE: '', PROVEDOR: 'evolution', WA_PAUSA_MS: '0',
    EVOLUTION_URL: `http://127.0.0.1:${servidor.address().port}`, EVOLUTION_API_KEY: 'teste', AUTO_GRUPOS: 'sim',
    ADMIN_TELEFONE: '5511900000000', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '', HORA_ENVIO: '9',
  });
  ({ q, getConfig } = require('../src/db'));
  n = require('../src/negocio');
  wa = require('../src/whatsapp');
  ex = require('../src/extras');
  sv = Number(q("INSERT INTO servicos (nome, custo_mensal, dia_cobranca, vagas, grupo_jid, valor_membro) VALUES ('Netflix', 60, 5, 4, '123@g.us', 20)").run().lastInsertRowid);
  const ins = q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo) VALUES (?,?,?,?,?,?)');
  maria = Number(ins.run('Maria', '5511988887777', sv, 20, 10, 0).lastInsertRowid);
  joao = Number(ins.run('João', '5511977776666', sv, 20, 10, 1).lastInsertRowid);
  ana = Number(ins.run('Ana', '5511966665555', sv, 20, 10, 0).lastInsertRowid);
});
after(() => servidor.close());

const ev = (data) => wa.normalizarGrupo({ event: 'group-participants.update', data: { id: '123@g.us', ...data } });
const noGrupo = (id) => q('SELECT no_grupo FROM membros WHERE id = ?').get(id).no_grupo;
const avisosAdmin = () => textos.filter((t) => t.number === '5511900000000');

test('lê o aviso da Evolution com número real, com objeto e ignora @lid sem telefone', () => {
  assert.deepEqual(ev({ action: 'add', participants: ['5511988887777@s.whatsapp.net'] }).telefones, ['5511988887777']);
  const x = ev({ action: 'add', participants: ['999@lid'], participantsData: [{ jid: '999@lid', phoneNumber: '5511988887777@s.whatsapp.net' }] });
  assert.deepEqual(x.telefones, ['5511988887777']); assert.equal(x.anonimos, 0);
  const y = ev({ action: 'add', participants: [{ id: '999@lid' }] });
  assert.deepEqual(y.telefones, []); assert.equal(y.anonimos, 1);
  assert.equal(wa.normalizarGrupo({ event: 'messages.upsert', data: {} }), null);
});

test('entrou pelo link: marca "no grupo" na hora e para de mandar o link', async () => {
  resposta = '403';
  await n.sincronizarGrupo(maria, 'add'); // falha por privacidade, manda o link
  assert.ok(getConfig(`link_grupo:${maria}:123@g.us`));
  const r = await n.eventoGrupo(ev({ action: 'add', participants: ['5511988887777@s.whatsapp.net'] }));
  assert.deepEqual(r.entraram, [maria]);
  assert.equal(noGrupo(maria), 1);
  assert.equal(getConfig(`link_grupo:${maria}:123@g.us`), null);
  assert.ok(getConfig('wa_evento_grupo_em'));
});

test('saiu sozinho: marca fora, avisa você e não coloca de volta automaticamente', async () => {
  const antes = avisosAdmin().length;
  const r = await n.eventoGrupo(ev({ action: 'remove', participants: ['5511977776666@s.whatsapp.net'], author: '5511977776666@s.whatsapp.net' }));
  assert.deepEqual(r.sairam, [joao]);
  assert.equal(noGrupo(joao), 0);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(avisosAdmin().length, antes + 1);
  assert.match(avisosAdmin().at(-1).text, /João saiu do grupo Netflix/);
  // Mesmo pago, o bot não adiciona de novo sozinho
  q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?, strftime('%Y-%m','now','localtime'), 20, date('now','localtime','+5 days'), 'pago')").run(joao);
  const add = chamadasAdd.length;
  await ex.adicionarPagosAoGrupo();
  assert.equal(chamadasAdd.filter((c) => c.participants[0] === '5511977776666').length, chamadasAdd.slice(0, add).filter((c) => c.participants[0] === '5511977776666').length);
  // Pelo painel (Adicionar ao grupo) volta e libera
  resposta = '200';
  const s = await n.sincronizarGrupo(joao, 'add', 'painel');
  assert.equal(s.feito, true);
  assert.equal(getConfig(`saiu_grupo:${joao}`), null);
});

test('remoção feita pelo próprio bot não vira alerta', async () => {
  resposta = '200';
  await n.sincronizarGrupo(joao, 'remove');
  const antes = avisosAdmin().length;
  const r = await n.eventoGrupo(ev({ action: 'remove', participants: ['5511977776666@s.whatsapp.net'] }));
  assert.deepEqual(r.sairam, []);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(avisosAdmin().length, antes);
});

test('número escondido (@lid): confere quem recebeu o link (409 = já está no grupo)', async () => {
  resposta = '403';
  await n.sincronizarGrupo(ana, 'add');
  assert.ok(getConfig(`link_grupo:${ana}:123@g.us`));
  resposta = '409';
  const r = await n.eventoGrupo(ev({ action: 'add', participants: ['555@lid'] }));
  assert.equal(r.conferidos, 1);
  assert.equal(noGrupo(ana), 1);
});

test('resumo do mês: texto com recebido, lucro, saídas e prejuízo; manda uma vez só', async () => {
  const u = require('../src/util');
  const comp = u.somarMes(u.competenciaDe(new Date()), -1);
  q('INSERT OR REPLACE INTO custos (servico_id, competencia, valor) VALUES (?,?,?)').run(sv, comp, 60);
  q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?, ?, 20, ?, 'pago')").run(maria, comp, `${comp}-10`);
  q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?, ?, 20, ?, 'pendente')").run(ana, comp, `${comp}-10`);
  const saiu = Number(q("INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, ativo, saiu_em, saiu_motivo) VALUES ('Pedro', '5511955554444', ?, 20, 10, 0, ?, 'cancelou')").run(sv, `${comp}-15`).lastInsertRowid);
  assert.ok(saiu);
  const rm = require('../src/resumo-mes');
  const t = rm.montarTexto(comp);
  assert.match(t, /Recebido: R\$ 20,00 de R\$ 40,00/);
  assert.match(t, /Lucro: −R\$ 40,00/);
  assert.match(t, /Pedro \(Netflix, cancelou\)/);
  assert.match(t, /No prejuízo: Netflix/);
  const dia1 = new Date(); dia1.setDate(1); dia1.setHours(10, 0, 0, 0);
  const antes = avisosAdmin().length;
  const r1 = await rm.resumoMensal(dia1);
  assert.equal(r1.comp, comp);
  assert.equal(avisosAdmin().length, antes + 1);
  const r2 = await rm.resumoMensal(dia1);
  assert.equal(r2.pulou, true, 'não repete no mesmo mês');
  const dia5 = new Date(dia1); dia5.setDate(5);
  getConfig && q("DELETE FROM config WHERE chave = 'resumo_mes_enviado'").run();
  assert.equal((await rm.resumoMensal(dia5)).pulou, true, 'depois do dia 3 não manda');
});
