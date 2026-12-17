// Link do grupo no privado: não pode repetir a cada tentativa automática.
// Usa uma Evolution API falsa (servidor local) que responde como o WhatsApp responderia.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

let resposta = '403';          // o que a Evolution falsa responde ao tentar adicionar
const textos = [];             // mensagens de texto "enviadas"
const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/group/updateParticipant')) return res.end(JSON.stringify({ updateParticipants: [{ status: resposta }] }));
    if (req.url.startsWith('/group/inviteCode')) return res.end(JSON.stringify({ inviteUrl: 'https://chat.whatsapp.com/TESTE' }));
    if (req.url.startsWith('/message/sendText')) { textos.push(JSON.parse(corpo)); return res.end(JSON.stringify({ key: { id: 'x' } })); }
    res.end('{}');
  });
});

let q, n, ex, membroId, adminId;
before(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-link-')), MODO_TESTE: '', PROVEDOR: 'evolution',
    EVOLUTION_URL: `http://127.0.0.1:${servidor.address().port}`, EVOLUTION_API_KEY: 'teste', AUTO_GRUPOS: 'sim',
    ADMIN_TELEFONE: '5511900000000', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '',
  });
  ({ q } = require('../src/db'));
  n = require('../src/negocio');
  ex = require('../src/extras');
  const s = Number(q("INSERT INTO servicos (nome, custo_mensal, dia_cobranca, vagas, grupo_jid, valor_membro) VALUES ('Netflix', 60, 5, 4, '123@g.us', 20)").run().lastInsertRowid);
  const ins = q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo) VALUES (?,?,?,?,?,0)');
  membroId = Number(ins.run('Maria', '5511988887777', s, 20, 10).lastInsertRowid);
  adminId = Number(ins.run('Eu Mesmo', '5511900000000', s, 20, 10).lastInsertRowid);
});
after(() => servidor.close());

const linksPara = (tel) => textos.filter((t) => t.number === tel && /chat\.whatsapp\.com/.test(t.text)).length;

test('privacidade (403): manda o link uma vez só nas tentativas automáticas', async () => {
  resposta = '403';
  const r1 = await n.sincronizarGrupo(membroId, 'add');
  assert.equal(r1.feito, false);
  assert.equal(linksPara('5511988887777'), 1);
  await n.sincronizarGrupo(membroId, 'add');
  await n.sincronizarGrupo(membroId, 'add');
  assert.equal(linksPara('5511988887777'), 1, 'não repete o link');
});

test('pelo painel o link é mandado de novo quando você pede', async () => {
  await n.sincronizarGrupo(membroId, 'add', 'painel');
  assert.equal(linksPara('5511988887777'), 2);
});

test('nunca manda o link para o seu número (ADMIN_TELEFONE)', async () => {
  resposta = '403';
  await n.sincronizarGrupo(adminId, 'add');
  await n.sincronizarGrupo(adminId, 'add', 'painel');
  assert.equal(linksPara('5511900000000'), 0);
});

test('409 = já está no grupo: marca como no grupo e não manda link', async () => {
  resposta = '409';
  const antes = textos.length;
  const r = await n.sincronizarGrupo(adminId, 'add');
  assert.equal(r.feito, true);
  assert.equal(r.jaEstava, true);
  assert.equal(q('SELECT no_grupo FROM membros WHERE id = ?').get(adminId).no_grupo, 1);
  assert.equal(textos.length, antes);
});

test('rotina a cada minuto: depois de falhar, espera 6 horas para tentar de novo', async () => {
  resposta = '403';
  q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?, ?, 20, ?, 'pago')")
    .run(membroId, n.compAtual ? n.compAtual() : new Date().toISOString().slice(0, 7), new Date().toISOString().slice(0, 10));
  const antes = textos.length;
  await ex.adicionarPagosAoGrupo();
  await ex.adicionarPagosAoGrupo();
  await ex.adicionarPagosAoGrupo();
  assert.equal(textos.length, antes, 'link já tinha ido; nenhuma mensagem nova');
});
