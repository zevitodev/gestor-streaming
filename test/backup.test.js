// Backup criptografado por e-mail: pacote, divisão em partes, envio incremental e restauração. Rode com: node --test
const { test, mock, before } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-teste-'));
process.env.DATA_DIR = DIR;
Object.assign(process.env, {
  MODO_TESTE: 'sim', EVOLUTION_URL: '', GMAIL_USUARIO: 'dono@gmail.com', GMAIL_SENHA_APP: 'abcd efgh ijkl mnop',
  BACKUP_SENHA: 'frase-longa-de-teste-123',
});
const SENHA = process.env.BACKUP_SENHA;
const pacote = require('../src/pacote');
const { q, setConfig } = require('../src/db');
const em = require('../src/email');
const be = require('../src/backup-email');

const comprovante = (nome, kb = 1) => fs.writeFileSync(path.join(DIR, 'comprovantes', nome), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(kb * 1024 - 3, 7)]));

before(() => { q("INSERT INTO servicos (nome) VALUES ('Netflix 1')").run(); });

test('pacote: ida e volta, senha errada, arquivo estranho e compatível com o tar do sistema', () => {
  const entradas = [{ nome: 'gestor.db', dados: Buffer.from('banco') }, { nome: 'comprovantes/pg1-1.jpg', dados: Buffer.alloc(1300, 1) }];
  const arq = pacote.empacotar(entradas, SENHA);
  assert.ok(!arq.includes(Buffer.from('banco')), 'conteúdo não aparece em texto aberto');
  const volta = pacote.desempacotar(arq, SENHA);
  assert.deepEqual(volta.map((e) => [e.nome, e.dados.length]), [['gestor.db', 5], ['comprovantes/pg1-1.jpg', 1300]]);
  assert.throws(() => pacote.desempacotar(arq, 'senha-errada-qualquer'), /Senha errada/);
  assert.throws(() => pacote.decifrar(Buffer.from('não é backup'), SENHA), /não é um backup/);
  assert.throws(() => pacote.cifrar(Buffer.from('x'), 'curta'), /12 caracteres/);
  // O .tar gerado abre no tar comum (útil para conferir na mão)
  const tgz = path.join(DIR, 'x.tar.gz');
  fs.writeFileSync(tgz, require('node:zlib').gzipSync(pacote.montarTar(entradas)));
  assert.deepEqual(execFileSync('tar', ['-tzf', tgz]).toString().trim().split('\n'), ['gestor.db', 'comprovantes/pg1-1.jpg']);
});

test('restauração só grava dentro da pasta', () => {
  assert.ok(pacote.caminhoPermitido('gestor.db'));
  assert.ok(pacote.caminhoPermitido('comprovantes/pg1-1.jpg'));
  assert.ok(!pacote.caminhoPermitido('../etc/passwd'));
  assert.ok(!pacote.caminhoPermitido('comprovantes/../../x'));
  assert.ok(!pacote.caminhoPermitido('/root/.ssh/authorized_keys'));
});

test('divide em partes de até 12 MB; o banco vai na primeira', () => {
  const base = [{ nome: 'gestor.db', dados: Buffer.alloc(1000) }];
  const MB = 1024 * 1024;
  const novos = [5, 5, 5, 13, 1].map((mb, i) => ({ nome: `pg${i}-${i}.jpg`, tamanho: mb * MB, mtime: new Date(), chave: `k${i}` }));
  const { partes, ignorados } = be.planejarPartes(base, novos);
  assert.equal(partes.length, 2);
  assert.deepEqual(partes[0].entradas.map((e) => e.nome), ['gestor.db', 'comprovantes/pg0-0.jpg', 'comprovantes/pg1-1.jpg']);
  assert.deepEqual(partes[1].entradas.map((e) => e.nome), ['comprovantes/pg2-2.jpg', 'comprovantes/pg4-4.jpg']);
  assert.deepEqual(ignorados, ['pg3-3.jpg'], 'arquivo maior que o limite do e-mail fica de fora');
});

test('envio diário: manda tudo na 1ª vez, depois só os comprovantes novos; falha não perde nada', async () => {
  const enviados = [];
  const falso = mock.method(em, 'enviarEmail', async (para, assunto, texto, anexos) => { enviados.push({ para, assunto, anexos }); });
  comprovante('pg1-1765000000001.jpg'); comprovante('pg2-1765000000002.jpg');

  let r = await be.backupPorEmail({ forcar: true });
  assert.equal(r.enviado, true);
  assert.equal(enviados[0].para, 'dono@gmail.com');
  let itens = pacote.desempacotar(enviados[0].anexos[0].dados, SENHA).map((e) => e.nome);
  assert.ok(itens.includes('gestor.db'));
  assert.ok(itens.includes('chave-senhas.key') || !fs.existsSync(path.join(DIR, 'chave-senhas.key')));
  assert.deepEqual(itens.filter((n) => n.startsWith('comprovantes/')), ['comprovantes/pg1-1765000000001.jpg', 'comprovantes/pg2-1765000000002.jpg']);

  // Mesmo dia sem forçar: não manda de novo
  r = await be.backupPorEmail();
  assert.equal(r.pulou, true);

  // Comprovante novo + falha no envio: o marcador não avança
  comprovante('pg3-1765000000003.jpg');
  falso.mock.mockImplementationOnce(async () => { throw new Error('535 senha de app recusada'); });
  r = await be.backupPorEmail({ forcar: true });
  assert.equal(r.enviado, false);
  assert.match(be.statusBackupEmail().ultimo.erro, /535/);

  // Próxima tentativa leva o comprovante que faltou (e só ele)
  r = await be.backupPorEmail({ forcar: true });
  assert.equal(r.enviado, true);
  itens = pacote.desempacotar(enviados[enviados.length - 1].anexos[0].dados, SENHA).map((e) => e.nome);
  assert.deepEqual(itens.filter((n) => n.startsWith('comprovantes/')), ['comprovantes/pg3-1765000000003.jpg']);
  falso.mock.restore();
});

test('sem BACKUP_SENHA não manda nada por e-mail (nunca manda dado de cliente sem criptografia)', async () => {
  const antes = process.env.BACKUP_SENHA;
  process.env.BACKUP_SENHA = '';
  const r = await be.backupPorEmail({ forcar: true });
  assert.equal(r.enviado, false);
  assert.match(r.erro, /BACKUP_SENHA/);
  assert.equal(be.ligado(), false);
  process.env.BACKUP_SENHA = antes;
});

test('restaurar.js monta a pasta data/ a partir dos e-mails', () => {
  const arq1 = path.join(DIR, 'gestor-2026-01-01-parte1de1.gsbk');
  const arq2 = path.join(DIR, 'gestor-2026-01-02-parte1de1.gsbk');
  fs.writeFileSync(arq1, pacote.empacotar([{ nome: 'gestor.db', dados: Buffer.from('antigo') }, { nome: 'comprovantes/pg1-1.jpg', dados: Buffer.from('a') }], SENHA));
  fs.writeFileSync(arq2, pacote.empacotar([{ nome: 'gestor.db', dados: Buffer.from('novo') }, { nome: 'comprovantes/pg2-2.jpg', dados: Buffer.from('b') }, { nome: '../fora.txt', dados: Buffer.from('x') }], SENHA));
  const saida = path.join(DIR, 'restaurado');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'restaurar.js'), saida, arq2, arq1], { env: { ...process.env, BACKUP_SENHA: SENHA } }).toString();
  assert.equal(fs.readFileSync(path.join(saida, 'gestor.db'), 'utf8'), 'novo', 'banco do backup mais recente');
  assert.deepEqual(fs.readdirSync(path.join(saida, 'comprovantes')).sort(), ['pg1-1.jpg', 'pg2-2.jpg'], 'comprovantes somados');
  assert.ok(!fs.existsSync(path.join(DIR, 'fora.txt')), 'caminho malicioso ignorado');
  assert.match(out, /Pronto/);
});

test('e-mail com anexo passa por um servidor SMTP de verdade (local)', async () => {
  let recebido = '';
  const srv = net.createServer((s) => {
    let dados = false; let buf = '';
    s.write('220 teste\r\n');
    s.on('data', (d) => {
      buf += d.toString('latin1');
      if (dados) { if (buf.endsWith('\r\n.\r\n')) { recebido = buf; dados = false; buf = ''; s.write('250 ok\r\n'); } return; }
      let i; while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^EHLO/.test(l)) s.write('250 ok\r\n');
        else if (/^AUTH LOGIN/.test(l)) s.write('334 VXNlcm5hbWU6\r\n');
        else if (l === Buffer.from('dono@gmail.com').toString('base64')) s.write('334 UGFzc3dvcmQ6\r\n');
        else if (l === Buffer.from('abcdefghijklmnop').toString('base64')) s.write('235 ok\r\n');
        else if (/^(MAIL|RCPT)/.test(l)) s.write('250 ok\r\n');
        else if (l === 'DATA') { s.write('354 manda\r\n'); dados = true; }
        else if (l === 'QUIT') s.end('221 tchau\r\n');
        else s.write('500 ?\r\n');
      }
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORTA: String(srv.address().port), SMTP_SEGURO: 'nao' });
  const anexo = pacote.empacotar([{ nome: 'gestor.db', dados: Buffer.alloc(50000, 3) }], SENHA);
  await em.enviarEmail('dono@gmail.com', 'Backup ✓', 'corpo do e-mail', [{ nome: 'b.gsbk', dados: anexo }]);
  srv.close();
  assert.match(recebido, /multipart\/mixed/);
  assert.match(recebido, /filename="b\.gsbk"/);
  const b64 = recebido.split('filename="b.gsbk"')[1].split('\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, '');
  assert.ok(Buffer.from(b64, 'base64').equals(anexo), 'o anexo chega byte a byte');
  delete process.env.SMTP_HOST; delete process.env.SMTP_PORTA; delete process.env.SMTP_SEGURO;
});
