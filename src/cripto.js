// Criptografia das senhas dos streamings guardadas no banco (AES-256-GCM).
// A chave vem de CHAVE_SENHAS no .env ou, se não existir, de um arquivo gerado sozinho em data/chave-senhas.key.
// A chave NÃO entra no backup do banco: quem pegar só o backup não consegue ler as senhas.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const ARQUIVO = path.join(DATA_DIR, 'chave-senhas.key');
const PREFIXO = 'enc1:';
let chave = null;
let criouAgora = false;

function obterChave() {
  if (chave) return chave;
  const env = String(process.env.CHAVE_SENHAS || '').trim();
  if (env) { chave = crypto.createHash('sha256').update(env).digest(); return chave; }
  try { chave = Buffer.from(fs.readFileSync(ARQUIVO, 'utf8').trim(), 'hex'); } catch { chave = null; }
  if (!chave || chave.length !== 32) {
    chave = crypto.randomBytes(32);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(ARQUIVO, chave.toString('hex') + '\n', { mode: 0o600 });
    criouAgora = true;
  }
  return chave;
}

const cifrado = (t) => typeof t === 'string' && t.startsWith(PREFIXO);

function enc(texto) {
  texto = String(texto ?? '');
  if (!texto || cifrado(texto)) return texto;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', obterChave(), iv);
  const dados = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return PREFIXO + Buffer.concat([iv, c.getAuthTag(), dados]).toString('base64');
}

// Texto simples (de antes da criptografia) volta como está. Se a chave não bate, volta vazio.
function dec(texto) {
  if (!cifrado(texto)) return texto || '';
  try {
    const b = Buffer.from(texto.slice(PREFIXO.length), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', obterChave(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}

// Criptografa o que ainda está em texto simples. Devolve quantas senhas foram protegidas.
function migrar(q) {
  let n = 0;
  for (const s of q("SELECT id, senha FROM servicos WHERE senha IS NOT NULL AND senha != '' AND senha NOT LIKE 'enc1:%'").all()) {
    q('UPDATE servicos SET senha = ? WHERE id = ?').run(enc(s.senha), s.id); n++;
  }
  return n;
}

module.exports = { enc, dec, migrar, cifrado, arquivoChave: ARQUIVO, chaveEmArquivo: () => !String(process.env.CHAVE_SENHAS || '').trim(), criouAgora: () => criouAgora, obterChave };
