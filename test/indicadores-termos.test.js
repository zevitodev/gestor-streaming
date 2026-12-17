// Indicadores da Visão geral e termos de uso com aceite. Rode com: node --test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-teste-'));
process.env.TZ = 'America/Sao_Paulo';
Object.assign(process.env, { MODO_TESTE: 'sim', EVOLUTION_URL: '', AREA_CLIENTE: 'sim', CADASTRO_AUTOMATICO: 'sim', ADMIN_TELEFONE: '', MP_ACCESS_TOKEN: '', GMAIL_USUARIO: '' });

const { q } = require('../src/db');
const u = require('../src/util');
const n = require('../src/negocio');
const ind = require('../src/indicadores');
const termos = require('../src/termos');
const cliente = require('../src/cliente');

const hoje = u.isoData(u.hoje());
const comp = u.competenciaDe(u.hoje());
const mesPassado = u.somarMes(comp, -1);
const diasAtras = (d) => u.isoData(new Date(u.hoje().getTime() - d * 864e5));

let barato, caro;
before(() => {
  barato = Number(q("INSERT INTO servicos (nome, custo_mensal, vagas, valor_membro) VALUES ('Lucro', 40, 4, 20)").run().lastInsertRowid);
  caro = Number(q("INSERT INTO servicos (nome, custo_mensal, vagas, valor_membro) VALUES ('Caro', 100, 4, 20)").run().lastInsertRowid);
  const mem = (nome, tel, sv, extra = '') => Number(q(`INSERT INTO membros (nome, telefone, servico_id, valor, criado_em${extra ? ', ' + extra.split('=')[0] : ''})
    VALUES (?, ?, ?, 20, ?${extra ? ', ?' : ''})`).run(nome, tel, sv, `${mesPassado}-02 10:00:00`, ...(extra ? [extra.split('=')[1]] : [])).lastInsertRowid);
  // Grupo "Lucro": 3 ativos, 1 vaga livre; um deles com mensalidade vencida e não paga
  const a = mem('Ana', '5511911110001', barato); mem('Bia', '5511911110002', barato); mem('Caio', '5511911110003', barato);
  q('INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?,?,?,?,?)').run(a, mesPassado, 20, diasAtras(10), 'pendente');
  // Grupo "Caro": 1 ativo (prejuízo mesmo lotado: 4 x 20 < 100)
  mem('Duda', '5511911110004', caro);
  // Mensalidades deste mês já pagas (vencem hoje: não entram na conta de atraso)
  for (const m of q('SELECT id FROM membros').all()) q("INSERT INTO pagamentos (membro_id, competencia, valor, vencimento, status) VALUES (?,?,20,?,'pago')").run(m.id, comp, hoje);
  // Saídas deste mês: uma por cancelamento, uma removida no painel; uma desistência (não pagou)
  q("INSERT INTO membros (nome, telefone, servico_id, valor, ativo, criado_em, saiu_em, saiu_motivo) VALUES ('Eli','5511911110005',?,20,0,?,?,'cancelou')").run(barato, `${mesPassado}-01 09:00:00`, hoje);
  q("INSERT INTO membros (nome, telefone, servico_id, valor, ativo, criado_em, saiu_em, saiu_motivo) VALUES ('Fê','5511911110006',?,20,0,?,?,'removido')").run(barato, `${mesPassado}-01 09:00:00`, hoje);
  q("INSERT INTO membros (nome, telefone, servico_id, valor, ativo, criado_em, saiu_em, saiu_motivo) VALUES ('Gil','5511911110007',?,20,0,?,?,'nao_pagou')").run(barato, `${comp}-01 09:00:00`, hoje);
  // Saída antiga, de antes desta versão: sem data
  q("INSERT INTO membros (nome, telefone, servico_id, valor, ativo, criado_em) VALUES ('Hugo','5511911110008',?,20,0,'2025-01-01 10:00:00')").run(caro);
});

test('indicadores: atraso, inadimplência, saídas, vagas paradas e grupos no prejuízo', () => {
  const d = n.painel();
  const i = d.indicadores;
  assert.equal(i.ativos, 4);
  assert.deepEqual(i.atraso, { valor: 20, itens: 1, clientes: 1 });
  assert.equal(i.inadimplencia.vencido, 20);
  assert.equal(i.inadimplencia.pct, 100);
  const m = i.movimento.at(-1);
  assert.equal(m.competencia, comp);
  assert.equal(m.base, 6, 'no começo do mês: 4 ativos + 2 que saíram este mês (a desistência não conta)');
  assert.equal(m.saidas, 2);
  assert.equal(m.desistiu, 1);
  assert.equal(m.churn_pct, 33.3);
  assert.equal(i.movimento.at(-2).entradas, 6, 'mês passado: 6 entradas (sem a desistência)');
  assert.equal(i.sem_data_saida, 1);
  const lucro = i.grupos.find((g) => g.id === barato), carog = i.grupos.find((g) => g.id === caro);
  assert.equal(lucro.livres, 1); assert.equal(lucro.parado, 20); assert.equal(lucro.estado, 'vagas');
  assert.equal(carog.estado, 'prejuizo_lotado'); assert.equal(carog.lucro_lotado, -20);
  assert.equal(i.vagas_livres, 4); assert.equal(i.parado, 80);
});

test('termos: versão, hash, campos para preencher e texto repetido', () => {
  assert.equal(termos.atual(), null);
  assert.equal(termos.aceitou('5511911110001'), true, 'sem termos publicados nada é exigido');
  const modelo = termos.modelo({ multaPct: 2, removerDias: 5 });
  assert.match(modelo, /multa de até 2% /);
  assert.throws(() => termos.salvar(modelo), /colchetes/, 'não publica o modelo sem preencher');
  assert.throws(() => termos.salvar('curto demais'), /pelo menos/);
  const texto = modelo.replace(/\[[^\]]+\]/g, 'preenchido');
  const r1 = termos.salvar(texto);
  assert.deepEqual(r1, { versao: 1, nova: true });
  assert.deepEqual(termos.salvar(texto + '\n\n'), { versao: 1, nova: false }, 'mesmo texto não cria versão');
  assert.equal(termos.atual().hash, termos.hashTexto(texto));
  assert.equal(termos.resumo().pendentes.length, 4, 'todos os clientes ativos ainda sem aceite');
});

// ---------- Área do cliente, pela rede ----------
let servidor, base;
before(async () => {
  const lerCorpo = (req) => new Promise((ok) => { const p = []; req.on('data', (c) => p.push(c)); req.on('end', () => ok(Buffer.concat(p))); });
  servidor = http.createServer((req, res) => cliente.tratar(req, res, new URL(req.url, 'http://x'), { lerCorpo, ipDe: () => '203.0.113.9', PUBLIC: path.join(__dirname, '..', 'public') }));
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}/cliente/api/`;
});
after(() => servidor.close());

const chamar = async (rota, corpo, cookie) => {
  const r = await fetch(base + rota, { method: corpo ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'User-Agent': 'teste/1.0', ...(cookie ? { Cookie: cookie } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, dados: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const ultimoCodigo = () => /\*(\d{6})\*/.exec(q("SELECT conteudo FROM mensagens WHERE direcao = 'enviada' ORDER BY id DESC LIMIT 1").get().conteudo)[1];
async function logar(tel) {
  await chamar('entrar', { telefone: tel });
  const r = await chamar('verificar', { telefone: tel, codigo: ultimoCodigo() });
  assert.equal(r.status, 200);
  return r.cookie;
}

test('termos no cadastro: exige aceite e só vale depois do código do WhatsApp', async () => {
  const pub = await chamar('termos');
  assert.equal(pub.dados.versao, 1);
  let r = await chamar('cadastro', { nome: 'Nova Pessoa', telefone: '11 98888-0001' });
  assert.equal(r.status, 400); assert.equal(r.dados.termos, true);
  r = await chamar('cadastro', { nome: 'Nova Pessoa', telefone: '11 98888-0001', aceite_termos: 99 });
  assert.equal(r.status, 400, 'versão antiga ou inventada é recusada');
  r = await chamar('cadastro', { nome: 'Nova Pessoa', telefone: '11 98888-0001', aceite_termos: 1 });
  assert.equal(r.status, 200);
  const a = q('SELECT * FROM termos_aceites ORDER BY id DESC LIMIT 1').get();
  assert.equal(a.verificado, 0); assert.equal(a.ip, '203.0.113.9'); assert.equal(a.navegador, 'teste/1.0'); assert.equal(a.hash, termos.atual().hash);
  assert.equal(termos.aceitou('5511988880001'), false, 'número ainda não confirmado');
  const cookie = await logar('5511988880001');
  assert.equal(termos.aceitou('5511988880001'), true, 'código confirmado: aceite passa a valer');
  const eu = await chamar('eu', null, cookie);
  assert.equal(eu.dados.termos.pendente, false);
});

test('termos para quem já é cliente: aviso, aceite na área e bloqueio só para entrar em grupo novo', async () => {
  const cookie = await logar('5511911110004');
  let eu = await chamar('eu', null, cookie);
  assert.deepEqual(eu.dados.termos, { versao: 1, pendente: true });
  let r = await chamar('streaming', { servico_id: barato, acao: 'entrar' }, cookie);
  assert.equal(r.status, 400); assert.equal(r.dados.termos, true);
  r = await chamar('termos/aceitar', { versao: 1 }, cookie);
  assert.equal(r.status, 200);
  eu = await chamar('eu', null, cookie);
  assert.equal(eu.dados.termos.pendente, false);
  r = await chamar('streaming', { servico_id: barato, acao: 'entrar' }, cookie);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  // Nova versão: pede aceite de novo
  termos.salvar(termos.atual().texto + '\n\n9. Cláusula nova adicionada nesta versão.');
  eu = await chamar('eu', null, cookie);
  assert.deepEqual(eu.dados.termos, { versao: 2, pendente: true });
  r = await chamar('termos/aceitar', { versao: 1 }, cookie);
  assert.equal(r.status, 400, 'aceitar a versão velha não vale');
  const csv = termos.csvAceites();
  assert.match(csv, /numero_confirmado/); assert.match(csv, /203\.0\.113\.9/);
});
