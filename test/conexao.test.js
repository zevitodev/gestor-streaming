// Quedas do WhatsApp: motivo registrado e reconexão automática só quando faz sentido.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

let estado = 'close';
let ajustes = { rejectCall: true, msgCall: 'Não atendo ligações', groupsIgnore: false, alwaysOnline: false, readMessages: true, readStatus: false, syncFullHistory: true };
const chamadas = [];
const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    chamadas.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/instance/connectionState')) return res.end(JSON.stringify({ instance: { state: estado } }));
    if (req.url.startsWith('/instance/fetchInstances')) return res.end(JSON.stringify([{ connectionStatus: estado }]));
    if (req.url.startsWith('/instance/connect')) return res.end(JSON.stringify({ count: 0 }));
    if (req.url.startsWith('/settings/find')) return res.end(JSON.stringify(ajustes));
    if (req.url.startsWith('/settings/set')) { ajustes = JSON.parse(corpo); return res.end(JSON.stringify({ ok: true })); }
    res.end('{}');
  });
});

let n, wa, getConfig, setConfig;
before(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-conexao-')), MODO_TESTE: '', PROVEDOR: 'evolution',
    EVOLUTION_URL: `http://127.0.0.1:${servidor.address().port}`, EVOLUTION_API_KEY: 'teste', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '',
  });
  ({ getConfig, setConfig } = require('../src/db'));
  n = require('../src/negocio');
  wa = require('../src/whatsapp');
});
after(() => servidor.close());

const reconexoes = () => chamadas.filter((c) => c.startsWith('/instance/connect/')).length;

test('lê o aviso de conexão da Evolution', () => {
  assert.deepEqual(wa.normalizarConexao({ event: 'connection.update', data: { state: 'close', statusReason: 440 } }), { estado: 'close', codigo: 440 });
  assert.deepEqual(wa.normalizarConexao({ event: 'CONNECTION_UPDATE', data: { state: 'open', statusReason: 200 } }), { estado: 'open', codigo: 200 });
  assert.equal(wa.normalizarConexao({ event: 'messages.upsert', data: {} }), null);
});

test('queda comum (428): registra o motivo e tenta reconectar, no máximo a cada 5 minutos', async () => {
  estado = 'close';
  n.registrarConexao({ estado: 'close', codigo: 428 });
  await n.vigiarWhatsApp();
  await n.vigiarWhatsApp();
  assert.equal(reconexoes(), 1);
  const h = n.historicoConexao();
  assert.equal(h.length, 1, 'checagem por minuto não duplica a queda');
  assert.equal(h[0].codigo, 428);
  assert.match(h[0].motivo, /reconectar sozinho/);
});

test('volta a conectar: entra no histórico', async () => {
  estado = 'open';
  await n.vigiarWhatsApp();
  assert.equal(n.historicoConexao()[0].estado, 'open');
});

test('aparelho removido (401): não fica tentando reconectar, precisa de QR', async () => {
  estado = 'close';
  setConfig('wa_reconectou_em', '0');
  n.registrarConexao({ estado: 'close', codigo: 401 });
  const antes = reconexoes();
  await n.vigiarWhatsApp();
  assert.equal(reconexoes(), antes);
  assert.match(n.historicoConexao()[0].motivo, /QR/);
});

test('queda sem motivo vira queda com motivo quando o aviso chega depois', () => {
  n.registrarConexao({ estado: 'open' });
  n.registrarConexao({ estado: 'close' });
  n.registrarConexao({ estado: 'close', codigo: 440 });
  const h = n.historicoConexao();
  assert.equal(h[0].codigo, 440);
  assert.match(h[0].motivo, /outro lugar/);
  assert.ok(getConfig('wa_historico'));
});

test('ajusta a Evolution: ignora grupos e não baixa histórico, mantendo o resto', async () => {
  // a checagem com o WhatsApp conectado (teste anterior) já faz o ajuste uma vez
  await new Promise((r) => setTimeout(r, 100));
  await wa.ajustarInstancia();
  assert.ok(chamadas.some((c) => c.startsWith('/settings/set/')), 'gravou o ajuste');
  assert.equal(ajustes.groupsIgnore, true);
  assert.equal(ajustes.syncFullHistory, false);
  assert.equal(ajustes.rejectCall, true, 'mantém o que você já tinha configurado');
  assert.equal(ajustes.msgCall, 'Não atendo ligações');
  assert.equal((await wa.ajustarInstancia()).ajustado, false, 'não regrava se já está certo');
});
