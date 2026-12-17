// Pacote de backup: junta arquivos num .tar, compacta (gzip) e criptografa com uma senha (AES-256-GCM, chave via scrypt).
// Formato do arquivo .gsbk: "GSBK1\n" + sal (16) + iv (12) + tag (16) + dados criptografados.
// Sem dependências: usado pelo servidor (backup) e por src/restaurar.js (restauração).
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const MAGICO = Buffer.from('GSBK1\n');
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// ---------- tar (formato ustar, só arquivos comuns) ----------
function cabecalhoTar(nome, tamanho, mtimeSeg) {
  const h = Buffer.alloc(512);
  const escrever = (txt, ini, tam) => h.write(String(txt), ini, tam, 'ascii');
  const octal = (n, tam) => n.toString(8).padStart(tam - 1, '0') + '\0';
  if (Buffer.byteLength(nome) > 100) throw new Error(`Nome longo demais para o pacote: ${nome}`);
  escrever(nome, 0, 100);
  escrever('0000600\0', 100, 8);
  escrever(octal(0, 8), 108, 8); escrever(octal(0, 8), 116, 8);
  escrever(octal(tamanho, 12), 124, 12);
  escrever(octal(Math.floor(mtimeSeg), 12), 136, 12);
  escrever('        ', 148, 8);
  escrever('0', 156, 1);
  escrever('ustar\0', 257, 6); escrever('00', 263, 2);
  let soma = 0; for (const b of h) soma += b;
  escrever(soma.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}
// entradas: [{ nome, dados (Buffer), mtime (Date opcional) }]
function montarTar(entradas) {
  const partes = [];
  for (const e of entradas) {
    partes.push(cabecalhoTar(e.nome, e.dados.length, (e.mtime ? e.mtime.getTime() : Date.now()) / 1000), e.dados);
    const resto = e.dados.length % 512;
    if (resto) partes.push(Buffer.alloc(512 - resto));
  }
  partes.push(Buffer.alloc(1024));
  return Buffer.concat(partes);
}
function lerTar(buf) {
  const saida = []; let pos = 0;
  while (pos + 512 <= buf.length) {
    const h = buf.subarray(pos, pos + 512);
    if (h.every((b) => b === 0)) break;
    const nome = h.toString('ascii', 0, 100).replace(/\0.*$/s, '');
    const tamanho = parseInt(h.toString('ascii', 124, 136).replace(/\0.*$/s, '').trim(), 8) || 0;
    const mtime = new Date((parseInt(h.toString('ascii', 136, 148).replace(/\0.*$/s, '').trim(), 8) || 0) * 1000);
    pos += 512;
    if (h[156] === 48 || h[156] === 0) saida.push({ nome, dados: buf.subarray(pos, pos + tamanho), mtime });
    pos += Math.ceil(tamanho / 512) * 512;
  }
  return saida;
}

// ---------- criptografia ----------
function senhaValida(senha) { return String(senha || '').length >= 12; }
function cifrar(dados, senha) {
  if (!senhaValida(senha)) throw new Error('A senha do backup precisa ter 12 caracteres ou mais.');
  const sal = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const chave = crypto.scryptSync(String(senha), sal, 32, SCRYPT);
  const c = crypto.createCipheriv('aes-256-gcm', chave, iv);
  const corpo = Buffer.concat([c.update(dados), c.final()]);
  return Buffer.concat([MAGICO, sal, iv, c.getAuthTag(), corpo]);
}
function decifrar(arquivo, senha) {
  if (!Buffer.isBuffer(arquivo) || !arquivo.subarray(0, MAGICO.length).equals(MAGICO)) throw new Error('Este arquivo não é um backup criptografado do gestor (.gsbk).');
  let p = MAGICO.length;
  const sal = arquivo.subarray(p, p += 16); const iv = arquivo.subarray(p, p += 12); const tag = arquivo.subarray(p, p += 16);
  const chave = crypto.scryptSync(String(senha), sal, 32, SCRYPT);
  const d = crypto.createDecipheriv('aes-256-gcm', chave, iv);
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(arquivo.subarray(p)), d.final()]); }
  catch { throw new Error('Senha errada ou arquivo corrompido.'); }
}

// Empacota (tar + gzip + criptografia) e desempacota
const empacotar = (entradas, senha) => cifrar(zlib.gzipSync(montarTar(entradas)), senha);
const desempacotar = (arquivo, senha) => lerTar(zlib.gunzipSync(decifrar(arquivo, senha)));

// Só estes caminhos podem sair de um pacote (impede gravar fora da pasta na restauração)
const caminhoPermitido = (nome) => /^(gestor\.db|chave-senhas\.key|comprovantes\/[\w.-]+)$/.test(nome) && !nome.includes('..');

module.exports = { montarTar, lerTar, cifrar, decifrar, empacotar, desempacotar, senhaValida, caminhoPermitido };
