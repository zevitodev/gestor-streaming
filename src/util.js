// Datas, dinheiro e Pix copia e cola (padrão BR Code do Banco Central)

function hoje() {
  // Usa o fuso definido em TZ (America/Sao_Paulo no .env)
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function isoData(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
// Data e hora local no formato do campo de agendamento: "2026-12-20T09:30"
function dataHoraLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${isoData(d)}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
// Converte "AAAA-MM-DDTHH:MM" (horário local) em Date; null se inválido
function lerDataHora(txt) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(txt || '').trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] && d.getHours() === +m[4] ? d : null;
}
function competenciaDe(d) {
  return isoData(d).slice(0, 7);
}
function parseData(iso) {
  const [y, m, dd] = iso.split('-').map(Number);
  return new Date(y, m - 1, dd || 1);
}
// Data do dia X no mês da competência (dia 31 em fevereiro vira o último dia)
function dataNoMes(competencia, dia) {
  const [y, m] = competencia.split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  return isoData(new Date(y, m - 1, Math.min(dia, ultimo)));
}
function diasEntre(aIso, bIso) {
  return Math.round((parseData(bIso) - parseData(aIso)) / 86400000);
}
function somarMes(competencia, n) {
  const [y, m] = competencia.split('-').map(Number);
  return competenciaDe(new Date(y, m - 1 + n, 1));
}
function brl(v) {
  return Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function dataBR(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}`;
}
function soDigitos(s) {
  return String(s || '').replace(/\D/g, '');
}
// Normaliza telefone brasileiro para o formato da API: 55 + DDD + número
function normalizarTelefone(s) {
  let t = soDigitos(s);
  if (t.length === 10 || t.length === 11) t = '55' + t;
  return t;
}
// Compara telefones ignorando o 9º dígito (a Meta às vezes manda sem ele)
function mesmoTelefone(a, b) {
  const sem9 = (t) => {
    t = normalizarTelefone(t);
    if (t.startsWith('55') && t.length === 13 && t[4] === '9') return t.slice(0, 4) + t.slice(5);
    return t;
  };
  return sem9(a) === sem9(b);
}

// ---------- Pix copia e cola ----------
function tlv(id, valor) {
  return id + String(valor.length).padStart(2, '0') + valor;
}
function crc16(str) {
  let crc = 0xffff;
  for (const byte of Buffer.from(str, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function limpar(s, max) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .toUpperCase().trim().slice(0, max);
}
function pixCopiaECola({ chave, nome, cidade, valor, txid }) {
  if (!chave) return '';
  const conta = tlv('00', 'br.gov.bcb.pix') + tlv('01', chave.trim());
  let payload =
    tlv('00', '01') +
    tlv('26', conta) +
    tlv('52', '0000') +
    tlv('53', '986') +
    (valor ? tlv('54', Number(valor).toFixed(2)) : '') +
    tlv('58', 'BR') +
    tlv('59', limpar(nome, 25) || 'RECEBEDOR') +
    tlv('60', limpar(cidade, 15) || 'SAO PAULO') +
    tlv('62', tlv('05', (String(txid || '***').replace(/[^A-Za-z0-9]/g, '') || '***').slice(0, 25))) +
    '6304';
  return payload + crc16(payload);
}

// ---------- Comprovantes ----------
// Só aceita imagem ou PDF, reconhecidos pelos primeiros bytes do arquivo (o tipo informado pelo WhatsApp pode ser falso).
// Devolve a extensão segura ou null. Nunca usar o mime recebido para montar o nome do arquivo.
const COMPROVANTE_TIPOS = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf',
};
function extensaoComprovante(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.alloc(0);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 5 && b.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  return null;
}
// Nome de arquivo de comprovante gerado pelo sistema (sem barra, sem ponto extra)
const nomeComprovanteValido = (nome) => /^pg\d+-\d+\.(jpg|png|webp|pdf)$/.test(String(nome || ''));

module.exports = {
  COMPROVANTE_TIPOS, extensaoComprovante, nomeComprovanteValido,
  hoje, isoData, dataHoraLocal, lerDataHora, competenciaDe, parseData, dataNoMes, diasEntre, somarMes,
  brl, dataBR, soDigitos, normalizarTelefone, mesmoTelefone, pixCopiaECola, crc16,
};
