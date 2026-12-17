// Registro de ações: quem fez o quê e quando (painel, bot, WhatsApp do dono e área do cliente).
// Nunca grava senhas, códigos ou chaves.
const { q } = require('./db');

function registrar(origem, texto) {
  try { q('INSERT INTO atividade (origem, texto) VALUES (?, ?)').run(origem, String(texto).slice(0, 400)); } catch (e) { console.error('Erro ao registrar atividade:', e.message); }
}

function limpar(dias = 90) {
  try { q("DELETE FROM atividade WHERE quando < datetime('now','localtime', ?)").run(`-${Math.max(7, dias)} days`); } catch {}
}

function listar({ origem, busca, limite = 300 } = {}) {
  const onde = []; const par = [];
  if (origem && ['painel', 'bot', 'whatsapp', 'cliente', 'ajudante'].includes(origem)) { onde.push('origem = ?'); par.push(origem); }
  if (busca) { onde.push('texto LIKE ?'); par.push(`%${String(busca).slice(0, 60)}%`); }
  return q(`SELECT id, quando, origem, texto FROM atividade ${onde.length ? 'WHERE ' + onde.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...par, Math.min(500, limite));
}

const brl = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
const nomeMembro = (id) => { const m = q('SELECT m.nome, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ?').get(id); return m ? `${m.nome} (${m.servico})` : `membro ${id}`; };
const nomeGrupo = (id) => (q('SELECT nome FROM servicos WHERE id = ?').get(id) || {}).nome || `grupo ${id}`;
const nomePag = (id) => { const p = q(`SELECT p.competencia, m.nome, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id WHERE p.id = ?`).get(id); return p ? `${p.nome} (${p.servico}, ${p.competencia})` : `pagamento ${id}`; };

// Texto da ação do painel, montado ANTES de executar (os nomes ainda existem). Devolve null para o que não vale registrar.
function descreverPainel(m, p, corpo) {
  if (m === 'GET') return null;
  const id = Number((p.match(/\/(\d+)(\/|$)/) || [])[1]);
  let r;
  if (p === '/api/servicos' && m === 'POST') return `Criou o grupo ${corpo.nome || ''}`;
  if ((r = p.match(/^\/api\/servicos\/\d+$/))) {
    if (m === 'DELETE') return `Excluiu o grupo ${nomeGrupo(id)}`;
    if (m === 'PUT') {
      const a = q('SELECT custo_mensal, senha, login FROM servicos WHERE id = ?').get(id) || {};
      const cripto = require('./cripto');
      const extra = [];
      if (a && Number(a.custo_mensal) !== Number(String(corpo.custo_mensal ?? '').replace(',', '.'))) extra.push('custo mudou');
      const novas = Array.isArray(corpo.contas) ? corpo.contas : [{ login: corpo.login, senha: corpo.senha }];
      const atuaisS = require('./extras').contasDe(q('SELECT * FROM servicos WHERE id = ?').get(id) || {});
      const lim = (l) => l.filter((c) => c.login || c.senha);
      if (lim(atuaisS).map((c) => c.senha).join('|') !== lim(novas).map((c) => c.senha || '').join('|')) extra.push('senha alterada');
      if (lim(atuaisS).map((c) => c.login).join('|') !== lim(novas).map((c) => c.login || '').join('|')) extra.push('login alterado');
      return `Editou o grupo ${nomeGrupo(id)}${extra.length ? ' (' + extra.join(', ') + ')' : ''}`;
    }
  }
  if (/^\/api\/servicos\/\d+\/avisar-senha$/.test(p)) return `Avisou a troca de senha do grupo ${nomeGrupo(id)}`;
  if (/^\/api\/servicos\/\d+\/reajustar$/.test(p)) return null; // registrado pela própria função, com o resultado
  if (p === '/api/membros' && m === 'POST') return null; // registrado na própria rota, com o resultado da entrada no grupo
  if (/^\/api\/membros\/\d+$/.test(p)) {
    if (m === 'DELETE') return `Removeu o membro ${nomeMembro(id)}`;
    if (m === 'PUT') {
      const a = q('SELECT valor, dia_vencimento FROM membros WHERE id = ?').get(id) || {};
      const extra = [];
      if (Number(a.valor) !== Number(String(corpo.valor ?? '').replace(',', '.'))) extra.push(`valor ${brl(a.valor)} para ${brl(String(corpo.valor).replace(',', '.'))}`);
      if (Number(a.dia_vencimento) !== Number(corpo.dia_vencimento)) extra.push(`vencimento dia ${a.dia_vencimento} para ${corpo.dia_vencimento}`);
      return `Editou o membro ${nomeMembro(id)}${extra.length ? ' (' + extra.join('; ') + ')' : ''}`;
    }
  }
  if (/^\/api\/membros\/\d+\/grupo$/.test(p)) return `Marcou ${nomeMembro(id)} como ${corpo.no_grupo ? 'dentro' : 'fora'} do grupo`;
  if (/^\/api\/membros\/\d+\/sincronizar$/.test(p)) return null; // registrado em sincronizarGrupo
  if (/^\/api\/membros\/\d+\/convite$/.test(p)) return null; // registrado em enviarConvite
  if (/^\/api\/pagamentos\/\d+\/confirmar$/.test(p)) return null; // registrado em confirmarPagamento
  if (/^\/api\/pagamentos\/\d+\/status$/.test(p)) return `Mudou a mensalidade de ${nomePag(id)} para "${corpo.status}"`;
  if (/^\/api\/pagamentos\/\d+\/cobrar$/.test(p)) return `Enviou cobrança manual: ${nomePag(id)}`;
  if (p === '/api/pix/conferir') return null;
  if (p === '/api/whatsapp/conectar') return 'Pediu a conexão do WhatsApp (QR code)';
  if (p === '/api/whatsapp/desconectar') return 'Desconectou o WhatsApp do bot';
  if (p === '/api/espera' && m === 'POST') return `Adicionou ${corpo.nome || ''} à lista de espera`;
  if (/^\/api\/espera\/\d+\/avisar$/.test(p)) return `Avisou da vaga a pessoa da lista de espera (${(q('SELECT nome FROM espera WHERE id = ?').get(id) || {}).nome || id})`;
  if (/^\/api\/espera\/\d+\/status$/.test(p)) return `Lista de espera: ${(q('SELECT nome FROM espera WHERE id = ?').get(id) || {}).nome || id} marcado como ${corpo.status}`;
  if (/^\/api\/espera\/\d+$/.test(p) && m === 'DELETE') return `Removeu ${(q('SELECT nome FROM espera WHERE id = ?').get(id) || {}).nome || id} da lista de espera`;
  if (/^\/api\/solicitacoes\/\d+\/(aprovar|recusar)$/.test(p)) {
    const s = q('SELECT tipo, membro_id FROM solicitacoes WHERE id = ?').get(id);
    return `${p.endsWith('aprovar') ? 'Aprovou' : 'Recusou'} o pedido de ${s ? s.tipo : '?'} de ${s ? nomeMembro(s.membro_id) : id}`;
  }
  if (/^\/api\/textos\//.test(p)) return `${m === 'DELETE' ? 'Restaurou' : 'Editou'} o texto da mensagem "${p.split('/').pop()}"`;
  if (p === '/api/backup' && m === 'POST') return 'Enviou um backup no WhatsApp';
  if (p === '/api/backup/email' && m === 'POST') return 'Enviou um backup por e-mail';
  if (p === '/api/termos' && m === 'POST') return null; // registrado na hora, com o número da versão
  if (p === '/api/rotina') return 'Rodou a rotina de cobrança agora';
  if (/^\/api\/(comunicados|chamados|importar|ajustes)/.test(p) || /^\/api\/pagamentos\/\d+\/prazo$/.test(p)) return null; // registrados pelas próprias funções
  if (/^\/api\/indicacoes/.test(p)) return null; // registrado pela própria função
  return `${m} ${p}`;
}

module.exports = { registrar, limpar, listar, descreverPainel, nomeMembro, nomeGrupo, nomePag };
