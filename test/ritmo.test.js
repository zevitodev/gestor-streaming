// Ritmo de envio: limite por hora e freio quando o WhatsApp responde "rate-overlimit".
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

let limitar = false;
const entregues = [];
const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => { corpo += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/instance/connectionState')) return res.end(JSON.stringify({ instance: { state: 'open' } }));
    if (req.url.startsWith('/message/sendText')) {
      if (limitar) { res.statusCode = 500; return res.end(JSON.stringify({ message: 'rate-overlimit' })); }
      entregues.push(JSON.parse(corpo)); return res.end('{}');
    }
    res.end('{}');
  });
});

let q, wa, setConfig;
before(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-ritmo-')), MODO_TESTE: '', PROVEDOR: 'evolution', WA_PAUSA_MS: '0', WA_LIMITE_HORA: '10',
    EVOLUTION_URL: `http://127.0.0.1:${servidor.address().port}`, EVOLUTION_API_KEY: 'teste', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '',
  });
  ({ q, setConfig } = require('../src/db'));
  wa = require('../src/whatsapp');
});
after(() => servidor.close());

const naFila = () => q('SELECT COUNT(*) AS c FROM fila_envio').get().c;

test('limite por hora: a 11ª mensagem vai para a fila; resposta com prioridade passa', async () => {
  for (let i = 0; i < 10; i++) await wa.enviarTexto('5511911110001', `msg ${i}`);
  assert.equal(entregues.length, 10);
  const r = await wa.enviarTexto('5511911110001', 'msg 11');
  assert.equal(r.adiado, true);
  assert.equal(r.enfileirado, true);
  assert.equal(naFila(), 1);
  await wa.prioridade(() => wa.enviarTexto('5511911110002', 'resposta a quem escreveu'));
  assert.equal(entregues.length, 11);
  assert.equal((await wa.processarFila()).enviadas, 0, 'a fila respeita o limite');
});

test('rate-overlimit: freia todos os envios por 15 min, inclusive os com prioridade', async () => {
  limitar = true;
  const r = await wa.prioridade(() => wa.enviarTexto('5511911110003', 'oi'));
  assert.equal(r.adiado, true);
  limitar = false;
  const r2 = await wa.prioridade(() => wa.enviarTexto('5511911110003', 'oi de novo'));
  assert.equal(r2.adiado, true);
  assert.match(r2.erro, /mais devagar/);
  const min = (wa.ritmo().freio_ate ? new Date(wa.ritmo().freio_ate).getTime() - Date.now() : 0) / 60000;
  assert.ok(min > 14 && min <= 15, `freio de ~15 min (veio ${min.toFixed(1)})`);
});

test('freio repetido dobra o tempo (15, 30, ...)', async () => {
  setConfig('wa_freio_ate', '0');
  limitar = true;
  await wa.prioridade(() => wa.enviarTexto('5511911110004', 'x'));
  limitar = false;
  const min = (new Date(wa.ritmo().freio_ate).getTime() - Date.now()) / 60000;
  assert.ok(min > 29 && min <= 30, `segundo freio ~30 min (veio ${min.toFixed(1)})`);
});

test('cobranças do dia (semFila) não vão para a fila quando freia', async () => {
  const antes = naFila();
  const r = await wa.semFila(() => wa.enviarTexto('5511911110005', 'cobrança'));
  assert.equal(r.adiado, true);
  assert.equal(r.enfileirado, false);
  assert.equal(naFila(), antes);
});
