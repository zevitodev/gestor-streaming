// Comprovantes, assinatura do Mercado Pago e o que os colegas de grupo enxergam. Rode com: node --test test/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-teste-'));
process.env.MODO_TESTE = 'sim';
process.env.EVOLUTION_URL = '';
const u = require('../src/util');
const mp = require('../src/mercadopago');

test('comprovante: aceita só imagem e PDF de verdade (pelos bytes, não pelo tipo informado)', () => {
  assert.equal(u.extensaoComprovante(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'jpg');
  assert.equal(u.extensaoComprovante(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'png');
  assert.equal(u.extensaoComprovante(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(u.extensaoComprovante(Buffer.from('%PDF-1.7\n...')), 'pdf');
  // HTML disfarçado de comprovante (era o ataque: abria no painel com a sessão do dono)
  assert.equal(u.extensaoComprovante(Buffer.from('<html><script>fetch("/api/servicos")</script>')), null);
  assert.equal(u.extensaoComprovante(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(u.extensaoComprovante(Buffer.alloc(0)), null);
  assert.equal(u.extensaoComprovante(null), null);
});

test('comprovante: só nomes gerados pelo sistema são servidos como imagem/PDF', () => {
  assert.ok(u.nomeComprovanteValido('pg12-1765000000000.jpg'));
  assert.ok(u.nomeComprovanteValido('pg3-1.pdf'));
  assert.ok(!u.nomeComprovanteValido('pg12-1765000000000.html'));
  assert.ok(!u.nomeComprovanteValido('pg1-1..html'));
  assert.ok(!u.nomeComprovanteValido('../gestor.db'));
  assert.ok(!u.nomeComprovanteValido('pg1-1.jpg/../x'));
});

test('Mercado Pago: assinatura do webhook', () => {
  const segredo = 'segredo-de-teste';
  const ts = '1704908010';
  const assinar = (manifesto) => crypto.createHmac('sha256', segredo).update(manifesto).digest('hex');
  const v1 = assinar(`id:abc123;request-id:req-1;ts:${ts};`);
  // id alfanumérico é comparado em minúsculas
  assert.equal(mp.assinaturaWebhookValida({ segredo, xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: 'ABC123' }), true);
  assert.equal(mp.assinaturaWebhookValida({ segredo, xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-2', dataId: 'abc123' }), false);
  assert.equal(mp.assinaturaWebhookValida({ segredo: 'outro', xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: 'abc123' }), false);
  assert.equal(mp.assinaturaWebhookValida({ segredo, xSignature: 'lixo', xRequestId: 'req-1', dataId: 'abc123' }), false);
  assert.equal(mp.assinaturaWebhookValida({ segredo, xSignature: undefined }), false);
  // partes ausentes ficam fora do texto assinado
  const semId = assinar(`request-id:req-1;ts:${ts};`);
  assert.equal(mp.assinaturaWebhookValida({ segredo, xSignature: `ts=${ts},v1=${semId}`, xRequestId: 'req-1' }), true);
  // sem segredo configurado não dá para conferir (comportamento antigo: só o token da URL)
  assert.equal(mp.assinaturaWebhookValida({ segredo: '', xSignature: `ts=${ts},v1=${v1}` }), null);
});

test('colegas de grupo nunca veem que outra pessoa está atrasada', () => {
  const { situacaoColega } = require('../src/cliente');
  const hoje = '2026-03-20';
  const vencido = { status: 'pendente', vencimento: '2026-03-10' };
  assert.equal(situacaoColega(vencido, false, hoje), 'pendente'); // outro membro: só "Em aberto"
  assert.equal(situacaoColega(vencido, true, hoje), 'atrasado');  // o próprio cliente vê o atraso dele
  assert.equal(situacaoColega({ status: 'pago', vencimento: '2026-03-10' }, false, hoje), 'pago');
  assert.equal(situacaoColega({ status: 'comprovante', vencimento: '2026-03-10' }, false, hoje), 'conferencia');
  assert.equal(situacaoColega(undefined, false, hoje), 'sem');
});
