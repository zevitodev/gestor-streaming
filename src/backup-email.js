// Backup fora do servidor, sem custo: um e-mail por dia para o seu Gmail, com tudo criptografado pela BACKUP_SENHA.
// Cada dia vai o banco completo + a chave das senhas + os comprovantes novos desde o último envio.
// Se passar do limite do Gmail, divide em partes (vários e-mails no mesmo dia).
const fs = require('node:fs');
const path = require('node:path');
const { copiarBanco, getConfig, setConfig, DATA_DIR } = require('./db');
const em = require('./email');
const pacote = require('./pacote');
const u = require('./util');

const PARTE_MAX = 12 * 1024 * 1024;   // ~12 MB por e-mail (o Gmail aceita 25 MB, e o anexo cresce 33% no envio)
const PARTES_POR_DIA = 8;             // o resto dos comprovantes vai no dia seguinte
const senha = () => String(process.env.BACKUP_SENHA || '');
const destino = () => String(process.env.BACKUP_EMAIL_PARA || process.env.GMAIL_USUARIO || '').trim();
const ligado = () => !/^n/i.test(String(process.env.BACKUP_EMAIL || 'sim')) && em.podeEnviar() && pacote.senhaValida(senha()) && !!destino();
function motivoDesligado() {
  if (/^n/i.test(String(process.env.BACKUP_EMAIL || 'sim'))) return 'desligado (BACKUP_EMAIL=nao)';
  if (!em.podeEnviar()) return 'preencha GMAIL_USUARIO e GMAIL_SENHA_APP no .env';
  if (!pacote.senhaValida(senha())) return 'preencha BACKUP_SENHA no .env (12 caracteres ou mais)';
  return null;
}

// Ordem dos comprovantes: pelo horário no nome (pg12-1765000000000.jpg) e depois pelo nome
function chaveComprovante(nome, mtimeMs) {
  const m = /^pg\d+-(\d+)\./.exec(nome);
  return `${String(m ? m[1] : Math.floor(mtimeMs)).padStart(15, '0')}|${nome}`;
}
function comprovantesNovos(desde) {
  const dir = path.join(DATA_DIR, 'comprovantes');
  let nomes = []; try { nomes = fs.readdirSync(dir); } catch { return []; }
  return nomes.map((nome) => {
    const st = fs.statSync(path.join(dir, nome));
    return st.isFile() && /^[\w.-]+$/.test(nome) ? { nome, tamanho: st.size, mtime: st.mtime, chave: chaveComprovante(nome, st.mtimeMs) } : null;
  }).filter((x) => x && x.chave > desde).sort((a, b) => (a.chave < b.chave ? -1 : 1));
}

// Lê o banco e a chave das senhas (cópia consistente, mesmo com o sistema em uso)
function arquivosBase() {
  const tmp = path.join(DATA_DIR, `.bk-${process.pid}-${Date.now()}.db`);
  copiarBanco(tmp);
  try {
    const lista = [{ nome: 'gestor.db', dados: fs.readFileSync(tmp), mtime: new Date() }];
    const chave = path.join(DATA_DIR, 'chave-senhas.key');
    if (fs.existsSync(chave)) lista.push({ nome: 'chave-senhas.key', dados: fs.readFileSync(chave), mtime: new Date() });
    return lista;
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Divide em partes de até PARTE_MAX: a 1ª leva banco + chave; as outras, só comprovantes
function planejarPartes(base, novos) {
  const partes = [{ entradas: [...base], tamanho: base.reduce((t, e) => t + e.dados.length, 0), ultimo: null }];
  const ignorados = [];
  for (const c of novos) {
    if (c.tamanho > PARTE_MAX) { ignorados.push(c.nome); continue; }
    let atual = partes[partes.length - 1];
    if (atual.tamanho + c.tamanho > PARTE_MAX) {
      if (partes.length >= PARTES_POR_DIA) break;
      atual = { entradas: [], tamanho: 0, ultimo: null }; partes.push(atual);
    }
    atual.entradas.push({ nome: `comprovantes/${c.nome}`, caminho: path.join(DATA_DIR, 'comprovantes', c.nome), mtime: c.mtime });
    atual.tamanho += c.tamanho; atual.ultimo = c.chave;
  }
  return { partes, ignorados };
}

let rodando = false;
async function backupPorEmail({ forcar = false } = {}) {
  const motivo = motivoDesligado();
  if (motivo) return { enviado: false, erro: motivo };
  if (rodando) return { enviado: false, erro: 'já há um backup por e-mail em andamento' };
  rodando = true;
  try {
    const hoje = u.isoData(u.hoje());
    if (!forcar && getConfig('backup_email_dia') === hoje) return { enviado: false, pulou: true };
    const desde = getConfig('backup_email_ate') || '';
    const { partes, ignorados } = planejarPartes(arquivosBase(), comprovantesNovos(desde));
    const pendentes = comprovantesNovos(desde).length - partes.reduce((t, p) => t + p.entradas.filter((e) => e.caminho).length, 0) - ignorados.length;
    let enviados = 0;
    for (const [i, p] of partes.entries()) {
      const entradas = p.entradas.map((e) => (e.caminho ? { nome: e.nome, dados: fs.readFileSync(e.caminho), mtime: e.mtime } : e));
      const arquivo = pacote.empacotar(entradas, senha());
      const nome = `gestor-${hoje}-parte${i + 1}de${partes.length}.gsbk`;
      const qtd = entradas.filter((e) => e.nome.startsWith('comprovantes/')).length;
      await em.enviarEmail(destino(), `Backup do gestor ${u.dataBR(hoje)} (parte ${i + 1} de ${partes.length})`,
        `Backup criptografado do gestor de ${u.dataBR(hoje)}, parte ${i + 1} de ${partes.length}.\n\n` +
        `Conteúdo: ${i === 0 ? 'banco de dados completo, chave das senhas e ' : ''}${qtd} comprovante(s).\n` +
        'Só abre com a BACKUP_SENHA. Para restaurar, veja "Restaurar do e-mail" no LEIA-ME.\n\n' +
        'Não apague estes e-mails: o banco mais recente basta, mas os comprovantes ficam espalhados pelos dias.',
        [{ nome, dados: arquivo, tipo: 'application/octet-stream' }]);
      enviados++;
      if (p.ultimo) setConfig('backup_email_ate', p.ultimo); // avança só o que realmente saiu
    }
    setConfig('backup_email_dia', hoje);
    setConfig('backup_email_status', JSON.stringify({ quando: new Date().toISOString(), ok: true, partes: enviados, pendentes: Math.max(0, pendentes), ignorados }));
    return { enviado: true, partes: enviados, pendentes: Math.max(0, pendentes), ignorados };
  } catch (e) {
    setConfig('backup_email_status', JSON.stringify({ quando: new Date().toISOString(), ok: false, erro: e.message }));
    return { enviado: false, erro: e.message };
  } finally { rodando = false; }
}

function statusBackupEmail() {
  let s = null; try { s = JSON.parse(getConfig('backup_email_status') || 'null'); } catch {}
  return { ligado: ligado(), motivo: motivoDesligado(), destino: ligado() ? destino() : null, ultimo: s };
}

module.exports = { backupPorEmail, statusBackupEmail, ligado, planejarPartes, comprovantesNovos, PARTE_MAX };
