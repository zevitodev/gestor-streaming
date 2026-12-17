// Monitoramento (servidor fora do ar) e teste automático dos backups.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

let q, setConfig, getConfig, n, monitor, verif;
before(() => {
  Object.assign(process.env, {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-monitor-')), MODO_TESTE: 'sim', EVOLUTION_URL: '', PROVEDOR: 'evolution',
    ADMIN_TELEFONE: '5511900000000', GMAIL_USUARIO: '', MP_ACCESS_TOKEN: '', BACKUP_WHATSAPP: 'nao', BACKUP_SENHA: '',
  });
  ({ q, setConfig, getConfig } = require('../src/db'));
  n = require('../src/negocio');
  monitor = require('../src/monitor');
  verif = require('../src/verificar-backup');
  const s = Number(q("INSERT INTO servicos (nome, custo_mensal, dia_cobranca, vagas, valor_membro) VALUES ('Max', 30, 5, 4, 10)").run().lastInsertRowid);
  q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento) VALUES (?,?,?,?,?)').run('Bia', '5511911110003', s, 10, 10);
});

const avisosAdmin = () => q("SELECT conteudo FROM mensagens WHERE telefone = '5511900000000' ORDER BY id").all().map((m) => m.conteudo).join('\n');

test('servidor ficou 2 horas fora: avisa quando volta', async () => {
  setConfig('batimento', String(Date.now() - 2 * 3600000));
  const r = await monitor.conferirParada();
  assert.ok(r.minutos >= 119);
  assert.match(avisosAdmin(), /fora do ar/);
});

test('reinício rápido (atualização) não gera aviso', async () => {
  setConfig('batimento', String(Date.now() - 2 * 60000));
  assert.equal(await monitor.conferirParada(), null);
});

test('backup do dia: abre e confere o banco; avisa se não houve cópia fora do servidor', async () => {
  const b = await n.backupDiario();
  assert.equal(b.verificacao.ok, true);
  assert.equal(b.verificacao.membros, 1);
  const st = JSON.parse(getConfig('backup_status'));
  assert.equal(st.ok, true);
  assert.match(avisosAdmin(), /backup só dentro do servidor/);
});

test('arquivo estragado não passa no teste', () => {
  assert.equal(verif.verificarGz(Buffer.from('lixo')).ok, false);
  assert.equal(verif.verificarGz(zlib.gzipSync(Buffer.from('não é um banco'))).ok, false);
});

test('comando de teste de restauração: OK num backup bom, erro num ruim', () => {
  const dir = path.join(process.env.DATA_DIR, 'backups');
  const arq = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.db.gz')));
  const saida = execFileSync(process.execPath, ['src/restaurar.js', '--testar', arq], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.match(saida, /^OK .*1 membro/m);
  const ruim = path.join(dir, 'ruim.db.gz');
  fs.writeFileSync(ruim, zlib.gzipSync(Buffer.from('x')));
  assert.throws(() => execFileSync(process.execPath, ['src/restaurar.js', '--testar', ruim], { cwd: path.join(__dirname, '..'), encoding: 'utf8', stdio: 'pipe' }));
});
