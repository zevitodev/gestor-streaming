// Fila de envio: mensagens que falham com o WhatsApp desconectado saem quando ele volta.
// Evolution API falsa: com o estado "close", todo envio dá erro.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

let estado = 'close';
const entregues = [];
const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/instance/connectionState')) return res.end(JSON.stringify({ instance: { state: estado } }));
    if (req.url.startsWith('/instance/fetchInstances')) return res.end(JSON.stringify([{ connectionStatus: estado }]));
    if (req.url.startsWith('/message/sendText')) {
      if (estado !== 'open') { res.statusCode = 500; return res.end(JSON.stringify({ message: 'Connection Closed' })); }
      entregues.push(JSON.parse(corpo)); return res.end(JSON.stringify({ key: { id: 'x' } }));
    }
    res.end('{}');
  });
});

let q, wa, n, ex;
before(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-fila-')), MODO_TESTE: '', PROVEDOR: 'evolution', WA_PAUSA_MS: '0',
    EVOLUTION_URL: `http://127.0.0.1:${servidor.address().port}`, EVOLUTION_API_KEY: 'teste', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '',
    ADMIN_TELEFONE: '5511900000000', AUTO_GRUPOS: 'nao', MULTA_ATRASO_PERCENT: '0', MULTA_ATRASO_VALOR: '0', INDICACAO_DESCONTO_PERCENT: '0',
  });
  ({ q } = require('../src/db'));
  wa = require('../src/whatsapp');
  n = require('../src/negocio');
  ex = require('../src/extras');
});
after(() => servidor.close());

const naFila = () => q('SELECT COUNT(*) AS c FROM fila_envio').get().c;
const limpar = () => { q('DELETE FROM fila_envio').run(); entregues.length = 0; };

test('desconectado: a mensagem vai para a fila e sai quando reconecta, na ordem', async () => {
  limpar(); estado = 'close';
  const r1 = await wa.enviarTexto('5511911110001', 'primeira');
  const r2 = await wa.enviarTexto('5511911110001', 'segunda');
  assert.equal(r1.enfileirado, true);
  assert.equal(r2.enfileirado, true);
  assert.equal(naFila(), 2);
  assert.equal((await wa.processarFila()).enviadas, 0, 'ainda desconectado: não tenta');
  estado = 'open';
  const r = await wa.processarFila();
  assert.equal(r.enviadas, 2);
  assert.deepEqual(entregues.map((e) => e.text), ['primeira', 'segunda']);
  assert.equal(naFila(), 0);
});

test('não duplica a mesma mensagem na fila', async () => {
  limpar(); estado = 'close';
  await wa.enviarTexto('5511911110001', 'igual');
  await wa.enviarTexto('5511911110001', 'igual');
  assert.equal(naFila(), 1);
});

test('códigos e cobranças do dia (semFila) não entram na fila', async () => {
  limpar(); estado = 'close';
  const r = await wa.semFila(() => wa.enviarTexto('5511911110001', 'código 123456'));
  assert.ok(r.erro);
  assert.equal(r.desconectado, true);
  assert.equal(naFila(), 0);
});

test('mensagem com Pix: o Pix entra na fila logo depois do texto', async () => {
  limpar(); estado = 'close';
  await wa.enviarModelo('5511911110002', 'removido', ['Ana', 'Netflix', '20,00', 'mensalidade', 'PIXCOPIAECOLA']);
  assert.equal(naFila(), 2);
  estado = 'open';
  await wa.processarFila();
  assert.equal(entregues[1].text, 'PIXCOPIAECOLA');
});

test('mensagem que passou do prazo da fila é descartada', async () => {
  limpar(); estado = 'close';
  await wa.enviarTexto('5511911110001', 'velha');
  q("UPDATE fila_envio SET expira_em = '2000-01-01T00:00:00.000Z'").run();
  estado = 'open';
  assert.equal((await wa.processarFila()).enviadas, 0);
  assert.equal(naFila(), 0);
  assert.equal(entregues.length, 0);
});

test('cobranças: com o WhatsApp fora, a rotina não fecha o dia nem marca o aviso; sai quando volta', async () => {
  limpar();
  const s = Number(q("INSERT INTO servicos (nome, custo_mensal, dia_cobranca, vagas, valor_membro) VALUES ('Max', 30, 5, 4, 10)").run().lastInsertRowid);
  const hoje = new Date();
  const m = Number(q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo) VALUES (?,?,?,?,?,1)')
    .run('Bia', '5511911110003', s, 10, hoje.getDate()).lastInsertRowid);
  n.garantirMeses();
  const pg = () => q('SELECT * FROM pagamentos WHERE membro_id = ? ORDER BY vencimento DESC LIMIT 1').get(m);
  q('UPDATE pagamentos SET vencimento = ? WHERE id = ?').run(hoje.toISOString().slice(0, 10), pg().id);
  estado = 'close';
  const r1 = await n.rotinaDiaria();
  assert.equal(r1.parcial, true);
  assert.match(r1.erro, /desconectado/);
  assert.deepEqual(JSON.parse(pg().avisos || '{}'), {});
  assert.equal(naFila(), 0, 'cobrança não vai para a fila genérica (evita mandar duas vezes)');
  estado = 'open';
  await n.rotinaDiaria();
  assert.ok(JSON.parse(pg().avisos || '{}').hoje, 'mandou o "vence hoje" quando voltou');
  assert.ok(entregues.some((e) => e.number === '5511911110003'));
});

test('comunicado: quando o WhatsApp cai no meio, o resto vai para a fila', async () => {
  limpar(); estado = 'close';
  const id = Number(q("INSERT INTO comunicados (alvo, alvo_ref, texto, total) VALUES ('teste', 'todos', 'Oi {nome}', 3)").run().lastInsertRowid);
  await ex.dispararComunicado(id, 'Oi {nome}', [{ telefone: '5511911110011', nome: 'A' }, { telefone: '5511911110012', nome: 'B' }, { telefone: '5511911110013', nome: 'C' }]);
  assert.equal(naFila(), 3);
  assert.match(q('SELECT nota FROM comunicados WHERE id = ?').get(id).nota, /fila/);
});
