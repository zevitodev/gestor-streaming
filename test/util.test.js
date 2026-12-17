// Datas, telefones e Pix copia e cola. Rode com: node --test test/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const u = require('../src/util');

test('dataNoMes: dia 31 em mês curto vira o último dia', () => {
  assert.equal(u.dataNoMes('2026-02', 31), '2026-02-28');
  assert.equal(u.dataNoMes('2028-02', 31), '2028-02-29'); // ano bissexto
  assert.equal(u.dataNoMes('2026-04', 31), '2026-04-30');
  assert.equal(u.dataNoMes('2026-01', 10), '2026-01-10');
});

test('diasEntre: positivo para o futuro, negativo para o passado, atravessa meses e anos', () => {
  assert.equal(u.diasEntre('2026-03-08', '2026-03-10'), 2);
  assert.equal(u.diasEntre('2026-03-15', '2026-03-10'), -5);
  assert.equal(u.diasEntre('2026-12-30', '2027-01-02'), 3);
  // Horário de verão não existe mais no Brasil, mas a conta não pode depender da hora do dia
  assert.equal(u.diasEntre('2026-10-31', '2026-11-01'), 1);
});

test('somarMes: vira o ano nos dois sentidos', () => {
  assert.equal(u.somarMes('2026-12', 1), '2027-01');
  assert.equal(u.somarMes('2026-01', -1), '2025-12');
  assert.equal(u.somarMes('2026-05', 12), '2027-05');
});

test('normalizarTelefone e mesmoTelefone (ignora o 9º dígito)', () => {
  assert.equal(u.normalizarTelefone('(11) 99999-8888'), '5511999998888');
  assert.equal(u.normalizarTelefone('5511999998888'), '5511999998888');
  assert.ok(u.mesmoTelefone('11 99999-8888', '551199998888'));
  assert.ok(!u.mesmoTelefone('11 99999-8888', '11 99999-8887'));
});

test('pixCopiaECola: estrutura e CRC válidos', () => {
  const pix = u.pixCopiaECola({ chave: 'teste@exemplo.com', nome: 'João da Silva', cidade: 'São Paulo', valor: 25.5, txid: 'M1C202603' });
  assert.match(pix, /^000201/);
  assert.ok(pix.includes('br.gov.bcb.pix'));
  assert.ok(pix.includes('540525.50'));          // campo 54 = valor
  assert.ok(pix.includes('JOAO DA SILVA'));      // sem acento, maiúsculo
  const corpo = pix.slice(0, -4);
  assert.equal(pix.slice(-4), u.crc16(corpo));   // CRC confere com o resto
  assert.equal(u.pixCopiaECola({ chave: '' }), '');
});

test('crc16 (CCITT-FALSE) bate com o valor de referência', () => {
  assert.equal(u.crc16('123456789'), '29B1');
});
