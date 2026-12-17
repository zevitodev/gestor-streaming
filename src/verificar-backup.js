// Confere se um backup abre de verdade: descompacta, abre o banco, roda a checagem de integridade do SQLite
// e conta membros e pagamentos. Usado depois de cada backup diário e pelo comando de teste (src/restaurar.js --testar).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

function verificarBanco(dados) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-verif-')), 'gestor.db');
  try {
    fs.writeFileSync(tmp, dados, { mode: 0o600 });
    const db = new DatabaseSync(tmp);
    try {
      const integridade = db.prepare('PRAGMA integrity_check').get();
      const valor = integridade && Object.values(integridade)[0];
      if (valor !== 'ok') return { ok: false, erro: `banco com defeito: ${valor}` };
      const conta = (t) => { try { return db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c; } catch { return null; } };
      const membros = conta('membros'), pagamentos = conta('pagamentos'), servicos = conta('servicos');
      if (membros === null || pagamentos === null) return { ok: false, erro: 'o arquivo não é um banco do GroupStreaming (faltam tabelas)' };
      return { ok: true, membros, pagamentos, servicos };
    } finally { db.close(); }
  } catch (e) {
    return { ok: false, erro: `não abriu: ${e.message}` };
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

// Backup do servidor/WhatsApp sem senha (.db.gz)
function verificarGz(buffer) {
  let bruto;
  try { bruto = zlib.gunzipSync(buffer); } catch (e) { return { ok: false, erro: `arquivo compactado com defeito: ${e.message}` }; }
  return verificarBanco(bruto);
}

module.exports = { verificarBanco, verificarGz };
