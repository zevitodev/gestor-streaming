// Recursos extras: aviso de troca de senha, lista de espera, pausa/cancelamento e exportação em CSV.
const { q, transacao, getConfig, setConfig } = require('./db');
const u = require('./util');
const wa = require('./whatsapp');
const n = require('./negocio');
const at = require('./atividade');

const hojeIso = () => u.isoData(u.hoje());
const compAtual = () => u.competenciaDe(u.hoje());
const maxPausa = () => Math.min(12, Math.max(1, Number(process.env.PAUSA_MAX_MESES) || 3));

// ---------- Estado do membro ----------
function pausadoAgora(m, comp = compAtual()) {
  return !!(m.pausa_de && m.pausado_ate && comp >= m.pausa_de && comp <= m.pausado_ate);
}
// Quem ainda tem acesso: no grupo, sem mensalidade vencida além do prazo de remoção e sem pausa em andamento
function acessoLiberado(m) {
  const limite = u.isoData(new Date(u.hoje().getTime() - n.cfg.removerDias() * 86400000));
  const atrasado = q("SELECT 1 FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante') AND vencimento <= ? AND (prorrogado_ate IS NULL OR prorrogado_ate < ?)").get(m.id, limite, hojeIso());
  return Number(m.no_grupo) === 1 && !atrasado && !pausadoAgora(m);
}
const temAtraso = (membroId) => !!q("SELECT 1 FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante') AND vencimento < ?").get(membroId, hojeIso());
const diaAnterior = (iso) => u.isoData(new Date(new Date(iso + 'T12:00:00').getTime() - 86400000));

// ---------- Aviso de troca de senha ----------
function avisarTrocaSenha(servicoId, base = '') {
  const s = q('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(servicoId);
  if (!s) throw new Error('Grupo não encontrado');
  if (!contasDe(s).length) throw new Error('Cadastre o login e a senha do grupo antes de avisar os clientes.');
  if (Date.now() - Number(getConfig('senha_aviso:' + servicoId) || 0) < 10 * 60000) throw new Error('O aviso deste grupo já foi enviado há poucos minutos.');
  const vistos = new Set();
  const destinos = q('SELECT * FROM membros WHERE servico_id = ? AND ativo = 1 ORDER BY nome').all(servicoId).filter((m) => {
    const t = u.normalizarTelefone(m.telefone);
    if (!acessoLiberado(m) || vistos.has(t)) return false;
    vistos.add(t); return true;
  });
  if (!destinos.length) return { enviando: 0 };
  setConfig('senha_aviso:' + servicoId, String(Date.now()));
  const link = String(process.env.URL_PUBLICA || base || '').replace(/\/+$/, '').replace(/\/cliente$/, '') + '/cliente/';
  // Envio em segundo plano, com pausa entre as mensagens (como nas cobranças)
  (async () => {
    for (const m of destinos) {
      try { await wa.enviarModelo(m.telefone, 'senha_trocada', [n.primeiroNome(m.nome), s.nome, link]); } catch (e) { console.error('Aviso de senha:', e.message); }
      await wa.pausa();
    }
  })();
  return { enviando: destinos.length };
}

// ---------- Lista de espera ----------
function vagasLivres(servicoId) {
  const s = q('SELECT vagas FROM servicos WHERE id = ? AND ativo = 1').get(servicoId);
  if (!s) return 0;
  return Math.max(0, s.vagas - q('SELECT COUNT(*) AS c FROM membros WHERE servico_id = ? AND ativo = 1').get(servicoId).c);
}
function listarEspera() {
  return q(`SELECT e.*, s.nome AS servico FROM espera e LEFT JOIN servicos s ON s.id = e.servico_id
            WHERE e.status IN ('aguardando','avisado') ORDER BY e.criado_em, e.id`).all();
}
function adicionarEspera({ nome, telefone, servico_id = null, origem = 'painel' }) {
  nome = String(nome || '').trim().slice(0, 60);
  if (!nome) throw new Error('Informe o nome');
  const tel = u.normalizarTelefone(telefone);
  if (tel.length < 12) throw new Error('Telefone inválido. Use DDD + número, ex: 11 99999-8888');
  const sid = servico_id ? Number(servico_id) : null;
  if (sid && !q('SELECT 1 FROM servicos WHERE id = ? AND ativo = 1').get(sid)) throw new Error('Grupo não encontrado');
  const ja = q("SELECT id FROM espera WHERE telefone = ? AND status IN ('aguardando','avisado') AND COALESCE(servico_id,0) = COALESCE(?,0)").get(tel, sid);
  if (ja) return { id: ja.id, duplicado: true };
  const r = q('INSERT INTO espera (nome, telefone, servico_id, origem) VALUES (?,?,?,?)').run(nome, tel, sid, origem);
  if (origem === 'cliente') at.registrar('cliente', `${nome} entrou na lista de espera pela página do cliente`);
  return { id: Number(r.lastInsertRowid) };
}
// Contas (login/senha) do grupo: vários streamings, cada um com a sua senha. Sem lista salva, usa o login/senha antigos.
function contasDe(s) {
  const cripto = require('./cripto');
  try {
    const l = JSON.parse(s.contas || 'null');
    if (Array.isArray(l) && l.length) return l.map((c) => ({ nome: c.nome || '', login: c.login || '', senha: cripto.dec(c.senha || '') || '' }));
  } catch {}
  if (s.login || s.senha) return [{ nome: '', login: s.login || '', senha: cripto.dec(s.senha || '') || '' }];
  return [];
}
function valorSugerido(servicoId) {
  const def = q('SELECT valor_membro FROM servicos WHERE id = ?').get(servicoId);
  if (def && Number(def.valor_membro) > 0) return Number(def.valor_membro); // o valor que você definiu no grupo
  const ult = q('SELECT valor FROM membros WHERE servico_id = ? AND ativo = 1 ORDER BY id DESC LIMIT 1').get(servicoId);
  if (ult) return ult.valor;
  const s = q('SELECT custo_mensal, vagas FROM servicos WHERE id = ?').get(servicoId);
  return s ? Math.ceil(s.custo_mensal / Math.max(1, s.vagas)) : 0;
}
async function avisarEspera(id, servicoId) {
  const e = q('SELECT * FROM espera WHERE id = ?').get(id);
  if (!e || !['aguardando', 'avisado'].includes(e.status)) throw new Error('Pessoa não está mais na lista de espera');
  const sid = Number(servicoId || e.servico_id);
  const s = sid && q('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(sid);
  if (!s) throw new Error('Escolha o grupo da vaga');
  const r = await wa.enviarModelo(e.telefone, 'vaga_aberta', [n.primeiroNome(e.nome), s.nome, u.brl(valorSugerido(sid))]);
  if (r && r.erro) throw new Error(r.erro);
  q("UPDATE espera SET status = 'avisado', avisado_em = datetime('now','localtime') WHERE id = ?").run(id);
  return { ok: true, teste: !!(r && r.teste) };
}
function statusEspera(id, status) {
  if (!['aguardando', 'avisado', 'entrou', 'removido'].includes(status)) throw new Error('Situação inválida');
  q('UPDATE espera SET status = ? WHERE id = ?').run(status, id);
}
// Chamado quando uma vaga abre: avisa você se houver gente esperando
async function vagaAberta(servicoId) {
  try {
    if (!vagasLivres(servicoId) || !n.cfg.admin()) return;
    const fila = q("SELECT * FROM espera WHERE status = 'aguardando' AND (servico_id = ? OR servico_id IS NULL) ORDER BY criado_em, id LIMIT 5").all(servicoId);
    if (!fila.length) return;
    const s = q('SELECT nome FROM servicos WHERE id = ?').get(servicoId);
    await wa.enviarModelo(n.cfg.admin(), n.T.admin, [`Abriu vaga no ${s.nome}. Na lista de espera: ${fila.map((e) => e.nome).join(', ')}. Avise pelo painel (aba Grupos, Lista de espera).`]);
  } catch (e) { console.error('Aviso de vaga aberta:', e.message); }
}

// ---------- Pausa e cancelamento ----------
function pedidoAberto(membroId) {
  return q("SELECT * FROM solicitacoes WHERE membro_id = ? AND status = 'pendente' ORDER BY id DESC").get(membroId) || null;
}
function pedidoDe(sol) { return sol ? { id: sol.id, tipo: sol.tipo, meses: sol.meses } : null; }

async function criarSolicitacao(membroId, tipo, meses, motivo) {
  const m = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(membroId);
  if (!m) throw new Error('Plano não encontrado');
  if (!['pausa', 'cancelamento'].includes(tipo)) throw new Error('Pedido inválido');
  if (pedidoAberto(m.id)) throw new Error('Você já tem um pedido em análise neste plano.');
  if (m.encerra_em) throw new Error('O cancelamento deste plano já foi aprovado.');
  if (pausadoAgora(m) || (m.pausa_de && m.pausa_de > compAtual() && m.pausado_ate >= m.pausa_de)) throw new Error('Este plano já tem uma pausa aprovada.');
  if (temAtraso(m.id)) throw new Error('Pague as mensalidades em atraso antes de pedir pausa ou cancelamento.');
  let qtd = null;
  if (tipo === 'pausa') {
    qtd = Math.round(Number(meses));
    if (!(qtd >= 1 && qtd <= maxPausa())) throw new Error(`Escolha de 1 a ${maxPausa()} meses de pausa.`);
  }
  const mot = String(motivo || '').trim().slice(0, 200) || null;
  at.registrar('cliente', `${m.nome} pediu ${tipo === 'pausa' ? `pausa de ${qtd} ${qtd === 1 ? 'mês' : 'meses'}` : 'cancelamento'} (${m.servico})`);
  const r = q('INSERT INTO solicitacoes (membro_id, tipo, meses, motivo) VALUES (?,?,?,?)').run(m.id, tipo, qtd, mot);
  const id = Number(r.lastInsertRowid);
  if (n.cfg.admin()) {
    await wa.enviarModelo(n.cfg.admin(), n.T.admin, [`${m.nome} (${m.servico}) pediu ${tipo === 'pausa' ? `pausa de ${qtd} ${qtd === 1 ? 'mês' : 'meses'}` : 'cancelamento'}${mot ? `. Motivo: ${mot}` : ''}. Responda aprovar ${id} ou recusar ${id}, ou decida no painel.`]).catch(() => {});
  }
  return { id };
}
function retirarSolicitacao(membroId) {
  const s = pedidoAberto(membroId);
  if (!s) throw new Error('Não há pedido em análise.');
  q("UPDATE solicitacoes SET status = 'retirada', resolvido_em = datetime('now','localtime') WHERE id = ?").run(s.id);
  at.registrar('cliente', `${at.nomeMembro(membroId)} retirou o pedido de ${s.tipo}`);
}
function listarSolicitacoes() {
  return q(`SELECT x.*, m.nome, m.telefone, s.nome AS servico FROM solicitacoes x JOIN membros m ON m.id = x.membro_id
            JOIN servicos s ON s.id = m.servico_id WHERE x.status = 'pendente' AND m.ativo = 1 ORDER BY x.id`).all();
}

async function aprovarSolicitacao(id) {
  const x = q("SELECT * FROM solicitacoes WHERE id = ? AND status = 'pendente'").get(id);
  if (!x) throw new Error('Pedido não encontrado ou já resolvido');
  const m = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(x.membro_id);
  if (!m) throw new Error('Membro não encontrado');
  if (temAtraso(m.id)) throw new Error('O cliente tem mensalidade em atraso. Recuse o pedido ou confirme o pagamento antes.');
  const atual = compAtual(); const hoje = hojeIso();
  let aviso;
  if (x.tipo === 'pausa') {
    // A pausa começa depois do último mês já pago (inclusive adiantado) e não cobra os meses pausados
    const ultimoPago = q("SELECT MAX(competencia) AS c FROM pagamentos WHERE membro_id = ? AND status = 'pago' AND competencia >= ?").get(m.id, atual).c || atual;
    const de = u.somarMes(ultimoPago, 1), ate = u.somarMes(ultimoPago, x.meses);
    transacao(() => {
      q('UPDATE membros SET pausa_de = ?, pausado_ate = ? WHERE id = ?').run(de, ate, m.id);
      q("DELETE FROM pagamentos WHERE membro_id = ? AND competencia >= ? AND competencia <= ? AND status = 'pendente'").run(m.id, de, ate);
      q("UPDATE solicitacoes SET status = 'aprovada', resolvido_em = datetime('now','localtime') WHERE id = ?").run(id);
    });
    aviso = ['pausa_ok', [n.primeiroNome(m.nome), m.servico, n.rotuloCompetencia(ate)]];
  } else {
    const pagoAtual = q("SELECT 1 FROM pagamentos WHERE membro_id = ? AND competencia = ? AND status = 'pago'").get(m.id, atual);
    // Quem já pagou o mês atual fica até o próximo vencimento; quem não pagou sai hoje
    const fim = pagoAtual ? u.dataNoMes(u.somarMes(atual, 1), m.dia_vencimento) : hoje;
    transacao(() => {
      q('UPDATE membros SET encerra_em = ? WHERE id = ?').run(fim, m.id);
      q("DELETE FROM pagamentos WHERE membro_id = ? AND status = 'pendente' AND vencimento >= ?").run(m.id, fim);
      q("UPDATE solicitacoes SET status = 'aprovada', resolvido_em = datetime('now','localtime') WHERE id = ?").run(id);
    });
    aviso = ['cancelamento_ok', [n.primeiroNome(m.nome), m.servico, fim === hoje ? 'hoje' : u.dataBR(diaAnterior(fim))]];
  }
  await wa.enviarModelo(m.telefone, aviso[0], aviso[1]).catch(() => {});
  if (x.tipo === 'cancelamento') await encerrarVencidos();
  return { ok: true, tipo: x.tipo };
}
async function recusarSolicitacao(id) {
  const x = q("SELECT * FROM solicitacoes WHERE id = ? AND status = 'pendente'").get(id);
  if (!x) throw new Error('Pedido não encontrado ou já resolvido');
  const m = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ?').get(x.membro_id);
  q("UPDATE solicitacoes SET status = 'recusada', resolvido_em = datetime('now','localtime') WHERE id = ?").run(id);
  if (m) await wa.enviarModelo(m.telefone, 'pedido_recusado', [n.primeiroNome(m.nome), m.servico, x.tipo === 'pausa' ? 'pausa' : 'cancelamento']).catch(() => {});
  return { ok: true };
}

// Cancelamentos aprovados cuja data chegou: tira do grupo, libera a vaga e avisa você
async function encerrarVencidos() {
  const lista = q(`SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id
                   WHERE m.ativo = 1 AND m.encerra_em IS NOT NULL AND m.encerra_em <= ?`).all(hojeIso());
  const feitos = [];
  for (const m of lista) {
    let removido = false;
    if (m.no_grupo && n.autoGrupos()) { const r = await n.sincronizarGrupo(m.id, 'remove'); removido = !!r.feito; }
    q("UPDATE membros SET ativo = 0, saiu_em = ?, saiu_motivo = 'cancelou' WHERE id = ?").run(hojeIso(), m.id);
    at.registrar('bot', `Cancelamento concluído: ${m.nome} saiu do ${m.servico}`);
    feitos.push(`${m.nome} encerrou o ${m.servico}. ${m.no_grupo && !removido ? 'Remova do grupo do WhatsApp.' : 'Vaga liberada.'}`);
    if (n.cfg.admin()) await wa.enviarModelo(n.cfg.admin(), n.T.admin, [feitos[feitos.length - 1]]).catch(() => {});
    await vagaAberta(m.servico_id);
  }
  return feitos;
}
// Pausas que começaram: tira do grupo (ou lista para você fazer na mão)
async function aplicarPausas() {
  const comp = compAtual(); const manuais = []; const feitos = [];
  const lista = q(`SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id
                   WHERE m.ativo = 1 AND m.no_grupo = 1 AND m.pausa_de IS NOT NULL AND ? >= m.pausa_de AND ? <= m.pausado_ate`).all(comp, comp);
  for (const m of lista) {
    if (n.autoGrupos()) {
      const r = await n.sincronizarGrupo(m.id, 'remove');
      if (r.feito) { feitos.push(`Pausa iniciada, removido do grupo: ${m.nome} (${m.servico})`); await wa.pausa(); continue; }
    }
    manuais.push(m);
  }
  return { feitos, manuais };
}

// ---------- CSV (abre direto no Excel em português) ----------
function celula(v) {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // evita fórmula maliciosa na planilha
  return /[;"\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
const dec = (v) => (Math.round(Number(v || 0) * 100) / 100).toFixed(2).replace('.', ',');
const dt = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
function montarCsv(cabecalho, linhas) {
  return '﻿' + [cabecalho, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n') + '\r\n';
}
function csvPagamentos(comp) {
  if (!/^\d{4}-\d{2}$/.test(comp || '')) throw new Error('Mês inválido');
  const rows = q(`SELECT p.*, m.nome, m.telefone, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id
                  JOIN servicos s ON s.id = m.servico_id WHERE p.competencia = ? ORDER BY s.nome, m.nome`).all(comp);
  const hoje = hojeIso();
  const rot = (p) => (p.status === 'pendente' && p.vencimento < hoje ? 'Atrasado' : { pago: 'Pago', pendente: 'A vencer', comprovante: 'Comprovante enviado', isento: 'Isento' }[p.status] || p.status);
  return montarCsv(['Mês', 'Grupo', 'Cliente', 'Telefone', 'Vencimento', 'Valor (R$)', 'Situação', 'Pago em'],
    rows.map((p) => [comp, p.servico, p.nome, p.telefone, dt(p.vencimento), dec(p.valor), rot(p), dt(p.pago_em)]));
}
function csvMembros() {
  const rows = q(`SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.ativo = 1 ORDER BY s.nome, m.nome`).all();
  return montarCsv(['Cliente', 'Telefone', 'Grupo', 'Mensalidade (R$)', 'Dia do vencimento', 'No grupo do WhatsApp', 'Pausa até', 'Cancelamento em', 'Cadastrado em'],
    rows.map((m) => [m.nome, m.telefone, m.servico, dec(m.valor), m.dia_vencimento, m.no_grupo ? 'Sim' : 'Não', m.pausado_ate ? n.rotuloCompetencia(m.pausado_ate) : '', dt(m.encerra_em), dt(m.criado_em)]));
}
function csvFinanceiro(meses = 12) {
  const atual = compAtual(); const linhas = [];
  for (let i = -(meses - 1); i <= 0; i++) {
    const r = n.resumoFinanceiro(u.somarMes(atual, i));
    linhas.push([r.competencia, dec(r.previsto), dec(r.recebido), dec(r.a_receber), dec(r.custo), dec(r.lucro), dec(r.lucro_previsto), `${r.pagos}/${r.total}`]);
  }
  return montarCsv(['Mês', 'Previsto (R$)', 'Recebido (R$)', 'A receber (R$)', 'Custo das assinaturas (R$)', 'Lucro (R$)', 'Lucro previsto (R$)', 'Pagos'], linhas);
}


// ---------- Reajuste de preço em massa ----------
const arred = (v) => Math.round(Number(v) * 100) / 100;
const compRotulo = (c) => n.rotuloCompetencia(c);
// modo "fixo": todos passam a pagar `valor`. modo "percentual": cada um paga o valor atual mais `valor`% (negativo reduz).
function reajustarGrupo(servicoId, { modo, valor, desde, avisar = true, simular = false } = {}) {
  const sv = q('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(servicoId);
  if (!sv) throw new Error('Grupo não encontrado');
  const v = Number(String(valor ?? '').replace(',', '.'));
  if (!Number.isFinite(v)) throw new Error('Informe o valor');
  if (modo === 'fixo') { if (!(v > 0 && v <= 1000)) throw new Error('Informe um valor de mensalidade entre R$ 0,01 e R$ 1.000,00'); }
  else if (modo === 'percentual') { if (!(v >= -50 && v <= 100) || v === 0) throw new Error('Informe um percentual entre -50 e 100 (diferente de zero)'); }
  else throw new Error('Escolha como reajustar');
  const atual = compAtual();
  const inicio = desde || u.somarMes(atual, 1);
  if (!/^\d{4}-\d{2}$/.test(inicio) || inicio < atual || inicio > u.somarMes(atual, 6)) throw new Error('Mês de início inválido (do mês atual até 6 meses à frente)');
  const lista = q('SELECT * FROM membros WHERE servico_id = ? AND ativo = 1 ORDER BY nome').all(servicoId)
    .map((m) => ({ id: m.id, nome: m.nome, telefone: m.telefone, de: arred(m.valor), para: modo === 'fixo' ? arred(v) : Math.max(0.01, arred(m.valor * (1 + v / 100))) }))
    .filter((x) => x.de !== x.para);
  const resumo = { desde: inicio, desde_rotulo: compRotulo(inicio), alterados: lista.length, lista: lista.map(({ nome, de, para }) => ({ nome, de, para })) };
  if (simular || !lista.length) return { ...resumo, simulado: true };
  transacao(() => {
    for (const x of lista) {
      q('UPDATE membros SET valor = ? WHERE id = ?').run(x.para, x.id);
      for (const pg of q("SELECT * FROM pagamentos WHERE membro_id = ? AND status = 'pendente' AND competencia >= ?").all(x.id, inicio)) {
        let desc = 0; try { desc = Number(JSON.parse(pg.avisos || '{}').desconto) || 0; } catch {}
        q('UPDATE pagamentos SET valor = ? WHERE id = ?').run(Math.max(0, arred(x.para - desc)), pg.id);
      }
    }
  });
  at.registrar('painel', `Reajustou as mensalidades do grupo ${sv.nome}: ${lista.length} ${lista.length === 1 ? 'membro' : 'membros'}, a partir de ${compRotulo(inicio)} (${modo === 'fixo' ? 'valor fixo R$ ' + u.brl(v) : (v > 0 ? '+' : '') + v + '%'})`);
  let avisando = 0;
  if (avisar) {
    const vistos = new Set();
    const destinos = lista.filter((x) => { const t = u.normalizarTelefone(x.telefone) + ':' + x.para; if (vistos.has(t)) return false; vistos.add(t); return true; });
    avisando = destinos.length;
    (async () => {
      for (const x of destinos) {
        try { await wa.enviarModelo(x.telefone, 'reajuste', [n.primeiroNome(x.nome), sv.nome, u.brl(x.de), u.brl(x.para), compRotulo(inicio)]); } catch (e) { console.error('Aviso de reajuste:', e.message); }
        await wa.pausa();
      }
    })();
  }
  return { ...resumo, simulado: false, avisando };
}

// ---------- Indicação (amigo indicado paga a 1ª mensalidade, o indicador ganha desconto) ----------
const indicacaoPct = () => { const v = Number(process.env.INDICACAO_DESCONTO_PERCENT ?? 50); return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 50; };
function registrarIndicacao(indicadoId, indicadorId) {
  if (!indicacaoPct() || !indicadorId) return null;
  const a = q('SELECT * FROM membros WHERE id = ? AND ativo = 1').get(Number(indicadorId));
  const b = q('SELECT * FROM membros WHERE id = ? AND ativo = 1').get(indicadoId);
  if (!a || !b) throw new Error('Quem indicou não foi encontrado');
  if (u.normalizarTelefone(a.telefone) === u.normalizarTelefone(b.telefone)) throw new Error('Quem indica e quem é indicado não podem ser a mesma pessoa');
  if (q('SELECT 1 FROM pagamentos WHERE membro_id IN (SELECT id FROM membros WHERE telefone = ?) AND status = ? AND membro_id != ?').get(b.telefone, 'pago', b.id)) throw new Error('Esta pessoa já é cliente: indicação vale só para clientes novos');
  q('INSERT OR IGNORE INTO indicacoes (indicador_id, indicado_id) VALUES (?, ?)').run(a.id, b.id);
  at.registrar('painel', `Indicação registrada: ${a.nome} indicou ${b.nome}`);
  return true;
}
// Chamado quando um pagamento é confirmado: se o cliente foi indicado e é a primeira mensalidade paga, o desconto fica garantido
async function indicadoPagou(membroId) {
  if (!indicacaoPct()) return;
  const ind = q("SELECT * FROM indicacoes WHERE indicado_id = ? AND status = 'aguardando'").get(membroId);
  if (ind) { q("UPDATE indicacoes SET status = 'ganha' WHERE id = ?").run(ind.id); at.registrar('bot', `Indicação confirmada: ${at.nomeMembro(membroId)} pagou a 1ª mensalidade`); }
  await aplicarDescontos();
}
// Aplica o desconto na próxima mensalidade em aberto e ainda sem Pix gerado do indicador
async function aplicarDescontos() {
  const pct = indicacaoPct();
  if (!pct) return 0;
  let feitos = 0;
  for (const ind of q("SELECT * FROM indicacoes WHERE status = 'ganha' ORDER BY id").all()) {
    const doador = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(ind.indicador_id);
    if (!doador) { q("UPDATE indicacoes SET status = 'cancelada' WHERE id = ?").run(ind.id); continue; }
    const candidatos = q("SELECT * FROM pagamentos WHERE membro_id IN (SELECT id FROM membros WHERE telefone = ? AND ativo = 1) AND status = 'pendente' AND vencimento >= ? ORDER BY vencimento, id").all(doador.telefone, hojeIso());
    const alvo = candidatos.find((p) => {
      let av = {}; try { av = JSON.parse(p.avisos || '{}'); } catch {}
      if (av.desconto || av.taxa) return false;
      const aberta = q("SELECT 1 FROM pix_cobrancas WHERE status = 'aberta' AND (',' || COALESCE(pagamento_ids, CAST(pagamento_id AS TEXT)) || ',') LIKE ?").get(`%,${p.id},%`);
      return !aberta;
    });
    if (!alvo) continue; // tenta de novo amanhã
    const desc = arred(alvo.valor * pct / 100);
    let av = {}; try { av = JSON.parse(alvo.avisos || '{}'); } catch {}
    av.desconto = desc;
    transacao(() => {
      q('UPDATE pagamentos SET valor = ?, avisos = ? WHERE id = ?').run(arred(alvo.valor - desc), JSON.stringify(av), alvo.id);
      q("UPDATE indicacoes SET status = 'aplicada', desconto = ?, pagamento_id = ?, aplicada_em = datetime('now','localtime') WHERE id = ?").run(desc, alvo.id, ind.id);
    });
    const amigo = q('SELECT nome FROM membros WHERE id = ?').get(ind.indicado_id);
    const dono = q('SELECT m.nome, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id WHERE p.id = ?').get(alvo.id);
    at.registrar('bot', `Desconto de indicação aplicado: ${dono.nome} (${dono.servico}, ${alvo.competencia}) R$ ${u.brl(desc)}`);
    try { await wa.enviarModelo(doador.telefone, 'indicacao_ganha', [n.primeiroNome(doador.nome), n.primeiroNome(amigo ? amigo.nome : 'seu amigo'), u.brl(desc), dono.servico, compRotulo(alvo.competencia)]); } catch (e) { console.error('Aviso de indicação:', e.message); }
    feitos++;
  }
  return feitos;
}
function listarIndicacoes() {
  return q(`SELECT i.id, i.status, i.desconto, i.criado_em, a.nome AS indicador, b.nome AS indicado
            FROM indicacoes i JOIN membros a ON a.id = i.indicador_id JOIN membros b ON b.id = i.indicado_id ORDER BY i.id DESC LIMIT 100`).all();
}
// Resumo para a área do cliente: quantos amigos ele indicou e quanto já ganhou
function indicacoesDe(telefone) {
  const r = q(`SELECT i.status, i.desconto FROM indicacoes i JOIN membros a ON a.id = i.indicador_id WHERE a.telefone = ?`).all(telefone);
  return { pct: indicacaoPct(), indicados: r.length, ganhos: arred(r.filter((x) => x.status === 'aplicada').reduce((t, x) => t + Number(x.desconto || 0), 0)), em_espera: r.filter((x) => x.status === 'aguardando' || x.status === 'ganha').length };
}


// ---------- Cadastro pela área do cliente, escolha de streaming e entrada automática ----------
const cadastroAutomatico = () => !/^n/i.test(String(process.env.CADASTRO_AUTOMATICO || 'sim'));
const prazoCadastro = () => Math.min(14, Math.max(1, Math.round(Number(process.env.CADASTRO_PRAZO_DIAS)) || 2));
const cadastroDe = (tel) => q('SELECT * FROM cadastros').all().find((c) => u.mesmoTelefone(c.telefone, tel)) || null;
const membrosDe = (tel) => n.acharMembro(tel);
const nomeDe = (tel) => { const m = membrosDe(tel)[0]; if (m) return m.nome; const c = cadastroDe(tel); return c ? c.nome : ''; };
const minhaEspera = (tel, servicoId) => q("SELECT * FROM espera WHERE status IN ('aguardando','avisado') AND servico_id = ?").all(servicoId).find((e) => u.mesmoTelefone(e.telefone, tel)) || null;

function criarCadastro({ nome, telefone, indicado_por }) {
  nome = String(nome || '').trim().slice(0, 60);
  if (!nome) throw new Error('Informe seu nome.');
  const tel = u.normalizarTelefone(telefone);
  if (tel.length < 12) throw new Error('Digite o número com DDD, por exemplo 11 99999-8888.');
  if (membrosDe(tel).length || cadastroDe(tel)) return { existe: true };
  if (q('SELECT COUNT(*) AS c FROM cadastros').get().c >= 500) throw new Error('Os cadastros estão temporariamente fechados. Fale com o responsável.');
  let ind = u.normalizarTelefone(indicado_por || '');
  if (ind.length < 12 || ind.length > 13 || u.mesmoTelefone(ind, tel)) ind = null;
  q('INSERT INTO cadastros (telefone, nome, indicado_por) VALUES (?, ?, ?)').run(tel, nome, ind);
  at.registrar('cliente', `Novo cadastro pela página do cliente: ${nome}`);
  if (n.cfg.admin()) wa.enviarModelo(n.cfg.admin(), n.T.admin, [`${nome} (${tel}) criou cadastro pela página do cliente.`]).catch(() => {});
  return { ok: true };
}

// Streamings que a pessoa pode escolher (só aparecem depois do login com código no WhatsApp)
function streamingsPara(tel) {
  const meus = new Set(membrosDe(tel).map((m) => m.servico_id));
  return q('SELECT id, nome FROM servicos WHERE ativo = 1 ORDER BY nome').all().filter((s) => !meus.has(s.id)).map((s) => ({
    id: s.id, nome: s.nome, valor: valorSugerido(s.id), livres: vagasLivres(s.id), na_espera: !!minhaEspera(tel, s.id),
  }));
}

function entrarNaEspera(tel, servicoId) {
  const sv = q('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(Number(servicoId));
  if (!sv) throw new Error('Streaming não encontrado.');
  if (membrosDe(tel).some((m) => m.servico_id === sv.id)) throw new Error('Você já participa deste streaming.');
  if (q("SELECT COUNT(*) AS c FROM espera WHERE status IN ('aguardando','avisado')").get().c >= 300) throw new Error('A lista de espera está cheia no momento. Fale com o responsável.');
  const r = adicionarEspera({ nome: nomeDe(tel) || 'Cliente', telefone: tel, servico_id: sv.id, origem: 'cliente' });
  if (!r.duplicado && n.cfg.admin()) wa.enviarModelo(n.cfg.admin(), n.T.admin, [`${nomeDe(tel)} (${u.normalizarTelefone(tel)}) entrou na lista de espera do ${sv.nome}.`]).catch(() => {});
  return r;
}
function sairDaEspera(tel, servicoId) {
  const e = minhaEspera(tel, Number(servicoId));
  if (!e) throw new Error('Você não está na lista de espera deste streaming.');
  q("UPDATE espera SET status = 'removido' WHERE id = ?").run(e.id);
  at.registrar('cliente', `${e.nome} saiu da lista de espera`);
}

// Vaga livre + escolha da pessoa: cria o plano (sem acesso). Ela entra no grupo e vê a senha só depois de pagar.
async function entrarNoPlano(tel, servicoId) {
  if (!cadastroAutomatico()) throw new Error('As entradas são aprovadas pelo responsável. Entre na lista de espera.');
  const sv = q('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(Number(servicoId));
  if (!sv) throw new Error('Streaming não encontrado.');
  if (membrosDe(tel).some((m) => m.servico_id === sv.id)) throw new Error('Você já participa deste streaming.');
  if (vagasLivres(sv.id) < 1) throw new Error('Este streaming está sem vagas agora. Entre na lista de espera.');
  const nome = nomeDe(tel);
  if (!nome) throw new Error('Cadastro não encontrado.');
  const valor = valorSugerido(sv.id);
  if (!(valor > 0)) throw new Error('O valor deste streaming ainda não foi definido. Fale com o responsável.');
  const dia = Math.min(28, u.hoje().getDate());
  const r = q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo, aguarda_pagamento) VALUES (?,?,?,?,?,0,1)')
    .run(nome, u.normalizarTelefone(tel), sv.id, valor, dia);
  const id = Number(r.lastInsertRowid);
  // Indicação: se o cadastro informou quem indicou (e essa pessoa é cliente ativa), liga as duas
  let indicador = null;
  try {
    const c = cadastroDe(tel);
    if (c && c.indicado_por && indicacaoPct()) {
      const a = membrosDe(c.indicado_por)[0];
      if (a && registrarIndicacao(id, a.id)) indicador = a.nome;
    }
  } catch (e) { console.error('Indicação pelo cadastro:', e.message); }
  n.garantirMeses();
  for (const e of q("SELECT * FROM espera WHERE status IN ('aguardando','avisado') AND servico_id = ?").all(sv.id)) if (u.mesmoTelefone(e.telefone, tel)) q("UPDATE espera SET status = 'entrou' WHERE id = ?").run(e.id);
  at.registrar('cliente', `${nome} escolheu o ${sv.nome} pela página do cliente (aguardando pagamento)`);
  if (n.cfg.admin()) wa.enviarModelo(n.cfg.admin(), n.T.admin, [`${nome} escolheu o ${sv.nome} (R$ ${u.brl(valor)}) pela página do cliente. Entra no grupo quando pagar, em até ${prazoCadastro()} dia(s).${indicador ? ` Indicado por ${indicador}.` : ''}`]).catch(() => {});
  return { id };
}

// Quem escolheu e não pagou no prazo perde a vaga reservada
async function expirarCadastros() {
  const lista = q(`SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id
                   WHERE m.ativo = 1 AND m.aguarda_pagamento = 1 AND m.criado_em < datetime('now','localtime', ?)
                     AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.membro_id = m.id AND p.status IN ('pago','comprovante'))`).all(`-${prazoCadastro()} days`);
  for (const m of lista) {
    transacao(() => {
      q("UPDATE membros SET ativo = 0, saiu_em = ?, saiu_motivo = 'nao_pagou' WHERE id = ?").run(hojeIso(), m.id);
      q("DELETE FROM pagamentos WHERE membro_id = ? AND status = 'pendente'").run(m.id);
    });
    at.registrar('bot', `Vaga liberada: ${m.nome} não pagou o ${m.servico} no prazo`);
    if (n.cfg.admin()) await wa.enviarModelo(n.cfg.admin(), n.T.admin, [`${m.nome} não pagou o ${m.servico} em ${prazoCadastro()} dia(s). A vaga foi liberada.`]).catch(() => {});
    await vagaAberta(m.servico_id);
  }
  q("DELETE FROM cadastros WHERE criado_em < datetime('now','localtime','-30 days') AND NOT EXISTS (SELECT 1 FROM espera e WHERE e.telefone = cadastros.telefone AND e.status IN ('aguardando','avisado'))").run();
  return lista.length;
}

// Quem já pagou este mês e está fora do grupo (ex.: falha ao adicionar) entra de novo, sozinho
const ultimaTentativaGrupo = new Map();
async function adicionarPagosAoGrupo(max = 5) {
  if (!n.autoGrupos() || wa.motivoEspera({ prioridade: true })) return 0; // freio do WhatsApp: nem tenta
  const lista = q(`SELECT m.* FROM membros m JOIN servicos s ON s.id = m.servico_id
                   WHERE m.ativo = 1 AND m.no_grupo = 0 AND m.aguarda_pagamento = 0 AND COALESCE(s.grupo_jid, '') != ''
                     AND EXISTS (SELECT 1 FROM pagamentos p WHERE p.membro_id = m.id AND p.competencia = ? AND p.status = 'pago')
                     AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.membro_id = m.id AND p.status IN ('pendente','comprovante') AND p.vencimento < ?)
                     AND NOT EXISTS (SELECT 1 FROM config c WHERE c.chave = 'saiu_grupo:' || m.id)`).all(compAtual(), hojeIso())
    .filter((m) => !pausadoAgora(m));
  let feitos = 0;
  for (const m of lista) {
    if (feitos >= max) break;
    // Depois de uma falha (ex.: privacidade do contato), só tenta de novo 6 horas depois
    if (Date.now() < (ultimaTentativaGrupo.get(m.id) || 0)) continue;
    const r = await n.sincronizarGrupo(m.id, 'add');
    ultimaTentativaGrupo.set(m.id, Date.now() + (r.feito ? 3600000 : 6 * 3600000));
    if (r.feito) { feitos++; await wa.pausa(); }
  }
  return feitos;
}

// Novo membro cadastrado no painel: entra no grupo se houver vaga
async function entradaAoCadastrar(membroId) {
  const m = q('SELECT m.*, s.grupo_jid, s.vagas, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ?').get(membroId);
  if (!m || m.no_grupo) return 'ja';
  const ocupadas = q('SELECT COUNT(*) AS c FROM membros WHERE servico_id = ? AND ativo = 1').get(m.servico_id).c;
  if (!n.autoGrupos() || !m.grupo_jid) return 'manual';
  if (ocupadas > m.vagas) return 'cheio';
  const r = await n.sincronizarGrupo(membroId, 'add');
  return r.feito ? 'adicionado' : 'erro';
}


// ---------- Convite por link (Spotify Família, YouTube Premium etc.) ----------
const conviteAutomatico = () => !/^n/i.test(String(process.env.CONVITE_AUTOMATICO || 'sim'));
async function enviarConvite(membroId, origem = 'painel') {
  const m = q('SELECT m.*, s.nome AS servico, s.link_convite FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(membroId);
  if (!m) throw new Error('Membro não encontrado');
  const link = require('./cripto').dec(m.link_convite || '');
  if (!link) throw new Error('Este grupo não tem link de convite. Cadastre em Editar grupo.');
  const r = await wa.enviarModelo(m.telefone, 'convite', [n.primeiroNome(m.nome), m.servico, link]);
  if (r && r.erro) throw new Error(r.erro);
  q("UPDATE membros SET convite_enviado_em = datetime('now','localtime') WHERE id = ?").run(m.id);
  at.registrar(origem, `Convite por link enviado: ${m.nome} (${m.servico})`);
  return { ok: true };
}
// Depois do 1º pagamento confirmado, manda o convite sozinho (uma vez)
async function conviteAposPagar(membroId) {
  if (!conviteAutomatico()) return false;
  const m = q('SELECT m.convite_enviado_em, s.link_convite FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(membroId);
  if (!m || m.convite_enviado_em || !m.link_convite) return false;
  await enviarConvite(membroId, 'bot');
  return true;
}


// ---------- Comunicado em massa (agora ou agendado) ----------
const comunicadoMax = () => Math.min(500, Math.max(10, Math.round(Number(process.env.COMUNICADO_MAX)) || 150));
const AGENDA_MAX_DIAS = 90;      // até quantos dias à frente dá para agendar
const AGENDA_MAX_PENDENTES = 50; // quantos agendamentos podem esperar ao mesmo tempo
const ATRASO_MAX_HORAS = 12;     // se o WhatsApp ficar fora mais que isso depois do horário, o agendamento não sai (evita mensagem fora de hora)

// alvo: "todos", id do grupo ou "membro:ID" (um cliente só)
function destinatariosComunicado(alvo) {
  alvo = String(alvo ?? '');
  const mem = /^membro:(\d+)$/.exec(alvo);
  if (mem) {
    const m = q('SELECT m.nome, m.telefone FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1 AND s.ativo = 1').get(Number(mem[1]));
    if (!m) throw new Error('Cliente não encontrado ou não está mais ativo');
    return [{ nome: m.nome, telefone: u.normalizarTelefone(m.telefone) }];
  }
  const filtro = alvo === 'todos' ? null : Number(alvo);
  if (filtro !== null && !q('SELECT 1 FROM servicos WHERE id = ? AND ativo = 1').get(filtro)) throw new Error('Grupo não encontrado');
  const vistos = new Set(); const out = [];
  for (const m of q('SELECT m.nome, m.telefone, m.servico_id FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.ativo = 1 AND s.ativo = 1 ORDER BY m.nome').all()) {
    if (filtro !== null && m.servico_id !== filtro) continue;
    const t = u.normalizarTelefone(m.telefone);
    if (!t || vistos.has(t)) continue;
    vistos.add(t); out.push({ nome: m.nome, telefone: t });
  }
  return out;
}
function rotuloAlvo(alvo) {
  const mem = /^membro:(\d+)$/.exec(String(alvo));
  if (mem) { const m = q('SELECT nome FROM membros WHERE id = ?').get(Number(mem[1])); return `o cliente ${m ? m.nome : mem[1]}`; }
  return alvo === 'todos' ? 'todos os clientes' : `o grupo ${at.nomeGrupo(Number(alvo))}`;
}
function validarTextoComunicado(texto) {
  texto = String(texto || '').trim();
  if (texto.length < 5) throw new Error('Escreva a mensagem (mínimo de 5 letras).');
  if (texto.length > 1000) throw new Error('A mensagem pode ter no máximo 1000 caracteres.');
  const x = (texto.match(/\{\w+\}/g) || []).find((v) => v !== '{nome}');
  if (x) throw new Error(`A variável ${x} não existe. Só {nome} está disponível.`);
  return texto;
}
// Valida a data e hora do agendamento ("AAAA-MM-DDTHH:MM", horário local do servidor). Devolve no mesmo formato.
function validarAgendamento(quando) {
  const d = u.lerDataHora(quando);
  if (!d) throw new Error('Data e hora do agendamento inválidas.');
  const agora = Date.now();
  if (d.getTime() < agora + 60000) throw new Error('Escolha um horário pelo menos 1 minuto à frente.');
  if (d.getTime() > agora + AGENDA_MAX_DIAS * 86400000) throw new Error(`Dá para agendar até ${AGENDA_MAX_DIAS} dias à frente.`);
  return u.dataHoraLocal(d);
}
const textoDoComunicado = (texto, nome) => texto.replace(/\{nome\}/g, n.primeiroNome(nome));
function previaComunicado({ alvo, texto }) {
  const t = validarTextoComunicado(texto); const d = destinatariosComunicado(alvo);
  return { total: d.length, max: comunicadoMax(), excede: d.length > comunicadoMax(), exemplo: d[0] ? textoDoComunicado(t, d[0].nome) : t };
}
function enviarComunicado({ alvo, texto, agendar_para }, origem = 'painel') {
  if (wa.PROVEDOR === 'meta') throw new Error('Comunicado livre só funciona com o WhatsApp por QR code (Evolution). Com a API oficial da Meta, a mensagem precisa de modelo aprovado.');
  alvo = String(alvo ?? '');
  const t = validarTextoComunicado(texto); const d = destinatariosComunicado(alvo);
  if (!d.length) throw new Error('Nenhum cliente para receber esta mensagem.');
  if (d.length > comunicadoMax()) throw new Error(`São ${d.length} pessoas e o limite por comunicado é ${comunicadoMax()}. Envie por grupo, em partes.`);
  const rotulo = rotuloAlvo(alvo);
  if (agendar_para) {
    const quando = validarAgendamento(agendar_para);
    if (q("SELECT COUNT(*) AS c FROM comunicados WHERE status = 'agendado'").get().c >= AGENDA_MAX_PENDENTES) throw new Error(`Já há ${AGENDA_MAX_PENDENTES} comunicados agendados. Cancele algum antes.`);
    const id = Number(q("INSERT INTO comunicados (alvo, alvo_ref, texto, total, status, agendado_para) VALUES (?,?,?,?,'agendado',?)").run(rotulo, alvo, t, d.length, quando).lastInsertRowid);
    at.registrar(origem, `Agendou um comunicado para ${rotulo} em ${u.dataBR(quando.slice(0, 10))} às ${quando.slice(11)} (${d.length} ${d.length === 1 ? 'pessoa' : 'pessoas'})`);
    return { id, total: d.length, agendado_para: quando };
  }
  if (q("SELECT 1 FROM comunicados WHERE status = 'enviando'").get()) throw new Error('Já existe um comunicado sendo enviado. Espere terminar.');
  const id = Number(q("INSERT INTO comunicados (alvo, alvo_ref, texto, total) VALUES (?,?,?,?)").run(rotulo, alvo, t, d.length).lastInsertRowid);
  at.registrar(origem, `Enviou um comunicado para ${rotulo} (${d.length} ${d.length === 1 ? 'pessoa' : 'pessoas'})`);
  return { id, total: d.length, pronto: dispararComunicado(id, t, d) };
}
// Envia uma por vez, com pausa; 3 falhas seguidas (ex.: WhatsApp caiu) interrompem
async function dispararComunicado(id, t, d) {
  let ok = 0; let falhas = 0; let seguidas = 0; let status = 'concluido';
  try {
    for (let i = 0; i < d.length; i++) {
      const x = d[i];
      const r = await wa.enviarTexto(x.telefone, textoDoComunicado(t, x.nome));
      if (r && r.enfileirado) {
        // WhatsApp caiu: este e os próximos vão para a fila e saem quando ele voltar
        for (const y of d.slice(i + 1)) wa.enfileirarTexto(y.telefone, textoDoComunicado(t, y.nome));
        ok = d.length; status = 'concluido';
        q('UPDATE comunicados SET nota = ? WHERE id = ?').run(`${d.length - i} ficaram na fila de envio: saem ${r.adiado ? 'aos poucos, respeitando o limite do WhatsApp' : 'quando o WhatsApp reconectar'}`, id);
        break;
      }
      if (r && r.erro) { falhas++; if (++seguidas >= 3) { status = 'interrompido'; break; } } else { ok++; seguidas = 0; }
      q('UPDATE comunicados SET enviados = ?, falhas = ? WHERE id = ?').run(ok, falhas, id);
      await wa.pausa();
    }
  } catch (e) { console.error('Comunicado:', e.message); status = 'interrompido'; }
  q('UPDATE comunicados SET enviados = ?, falhas = ?, status = ?, nota = COALESCE(nota, ?) WHERE id = ?')
    .run(ok, falhas, status, status === 'interrompido' ? 'parou depois de 3 falhas seguidas no WhatsApp' : null, id);
}
function cancelarComunicado(id, origem = 'painel') {
  const c = q("SELECT * FROM comunicados WHERE id = ? AND status = 'agendado'").get(Number(id));
  if (!c) throw new Error('Comunicado não encontrado ou já enviado.');
  q("UPDATE comunicados SET status = 'cancelado' WHERE id = ?").run(c.id);
  at.registrar(origem, `Cancelou o comunicado agendado para ${c.alvo} (${u.dataBR(c.agendado_para.slice(0, 10))} às ${c.agendado_para.slice(11)})`);
  return { ok: true };
}
// Chamado a cada minuto: dispara o agendamento mais antigo que já chegou na hora (um por vez).
// Devolve a promessa do envio (usada nos testes) ou null se nada saiu agora.
let conferindoAgenda = false;
async function processarAgendados() {
  if (conferindoAgenda || q("SELECT 1 FROM comunicados WHERE status = 'enviando'").get()) return null;
  const c = q("SELECT * FROM comunicados WHERE status = 'agendado' AND agendado_para <= ? ORDER BY agendado_para, id LIMIT 1").get(u.dataHoraLocal());
  if (!c) return null;
  conferindoAgenda = true;
  try {
    const marcar = (status, nota) => q('UPDATE comunicados SET status = ?, nota = ? WHERE id = ?').run(status, nota, c.id);
    const atrasoH = (Date.now() - u.lerDataHora(c.agendado_para).getTime()) / 3600000;
    if (!wa.MODO_TESTE) {
      const e = await wa.estado();
      if (e.estado !== 'open') {
        if (atrasoH > ATRASO_MAX_HORAS) {
          marcar('interrompido', `não saiu: WhatsApp desconectado por mais de ${ATRASO_MAX_HORAS}h depois do horário`);
          at.registrar('bot', `Comunicado agendado para ${c.alvo} não foi enviado: WhatsApp desconectado`);
        }
        return null; // tenta de novo no próximo minuto
      }
    }
    let d;
    try { d = destinatariosComunicado(c.alvo_ref || 'todos'); } catch (e) { marcar('interrompido', `não saiu: ${e.message}`); return null; }
    if (!d.length) { marcar('concluido', 'ninguém para receber na hora do envio'); q('UPDATE comunicados SET total = 0 WHERE id = ?').run(c.id); return null; }
    if (d.length > comunicadoMax()) { marcar('interrompido', `não saiu: ${d.length} pessoas passam do limite de ${comunicadoMax()}`); return null; }
    q("UPDATE comunicados SET status = 'enviando', total = ? WHERE id = ?").run(d.length, c.id);
    at.registrar('bot', `Começou o comunicado agendado para ${c.alvo} (${d.length} ${d.length === 1 ? 'pessoa' : 'pessoas'})`);
    return dispararComunicado(c.id, c.texto, d);
  } finally { conferindoAgenda = false; }
}
// Agendados primeiro (do mais próximo ao mais distante), depois os últimos envios
const listarComunicados = () => [
  ...q("SELECT * FROM comunicados WHERE status = 'agendado' ORDER BY agendado_para, id").all(),
  ...q("SELECT * FROM comunicados WHERE status != 'agendado' ORDER BY id DESC LIMIT 20").all(),
];
const limparComunicadosPresos = () => q("UPDATE comunicados SET status = 'interrompido', nota = 'o sistema reiniciou durante o envio' WHERE status = 'enviando'").run();

// ---------- Pedido de ajuda (chamado) ----------
const CATEGORIAS_CHAMADO = { senha: 'Login ou senha não funciona', convite: 'Convite ou perfil com problema', grupo: 'Não estou no grupo do WhatsApp', pagamento: 'Dúvida sobre pagamento', outro: 'Outro assunto' };
const chamadoAberto = (membroId) => q("SELECT * FROM chamados WHERE membro_id = ? AND status = 'aberto' ORDER BY id DESC").get(membroId) || null;
function criarChamado(membroId, categoria, texto) {
  const m = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ? AND m.ativo = 1').get(membroId);
  if (!m) throw new Error('Plano não encontrado');
  if (!CATEGORIAS_CHAMADO[categoria]) throw new Error('Escolha o tipo de problema.');
  if (chamadoAberto(membroId)) throw new Error('Você já tem um pedido de ajuda aberto para este plano. Aguarde, vamos responder.');
  texto = String(texto || '').trim().slice(0, 300) || null;
  const id = Number(q('INSERT INTO chamados (membro_id, categoria, texto) VALUES (?,?,?)').run(membroId, categoria, texto).lastInsertRowid);
  at.registrar('cliente', `${m.nome} pediu ajuda no ${m.servico}: ${CATEGORIAS_CHAMADO[categoria]}`);
  if (n.cfg.admin()) wa.enviarModelo(n.cfg.admin(), n.T.admin, [`🛠 Pedido de ajuda ${id}: ${m.nome} (${m.servico}, ${u.normalizarTelefone(m.telefone)})\n${CATEGORIAS_CHAMADO[categoria]}${texto ? `: ${texto}` : ''}\nQuando resolver, responda *resolvido ${id}*.`]).catch(() => {});
  return { id };
}
const listarChamados = () => q(`SELECT c.id, c.membro_id, c.categoria, c.texto, c.criado_em, m.nome, m.telefone, s.nome AS servico
  FROM chamados c JOIN membros m ON m.id = c.membro_id JOIN servicos s ON s.id = m.servico_id WHERE c.status = 'aberto' ORDER BY c.id`).all()
  .map((c) => ({ ...c, rotulo: CATEGORIAS_CHAMADO[c.categoria] || c.categoria }));
async function resolverChamado(id, origem = 'painel') {
  const c = q("SELECT c.*, m.nome, m.telefone, s.nome AS servico FROM chamados c JOIN membros m ON m.id = c.membro_id JOIN servicos s ON s.id = m.servico_id WHERE c.id = ? AND c.status = 'aberto'").get(Number(id));
  if (!c) throw new Error('Pedido de ajuda não encontrado ou já resolvido');
  q("UPDATE chamados SET status = 'resolvido', resolvido_em = datetime('now','localtime') WHERE id = ?").run(c.id);
  at.registrar(origem, `Resolveu o pedido de ajuda de ${c.nome} (${c.servico})`);
  try { await wa.enviarModelo(c.telefone, 'chamado_resolvido', [n.primeiroNome(c.nome), c.servico]); } catch (e) { console.error('Aviso de chamado resolvido:', e.message); }
  return { ok: true };
}

// ---------- Importar membros por CSV ----------
function lerCsv(texto) {
  texto = String(texto || '').replace(/^﻿/, '');
  const primeira = texto.split(/\r?\n/, 1)[0] || '';
  const delim = [';', '\t', ','].map((d) => [d, primeira.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const linhas = []; let campo = ''; let linha = []; let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) { if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c; }
    else if (c === '"') aspas = true;
    else if (c === delim) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; linha.push(campo); campo = ''; if (linha.some((x) => x.trim())) linhas.push(linha); linha = []; }
    else campo += c;
  }
  linha.push(campo); if (linha.some((x) => x.trim())) linhas.push(linha);
  return linhas;
}
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const COLUNAS_IMPORTAR = { nome: ['nome', 'cliente'], telefone: ['telefone', 'whatsapp', 'celular', 'fone'], grupo: ['grupo', 'streaming', 'servico', 'plano'], valor: ['valor', 'mensalidade', 'mensalidade (r$)', 'mensalidade r$'], dia: ['dia', 'vencimento', 'dia do vencimento', 'dia vencimento'], obs: ['observacao', 'obs'] };
function importarMembros({ csv, simular = true, jaNoGrupo = true, mesPago = false } = {}, origem = 'painel') {
  csv = String(csv || '');
  if (!csv.trim()) throw new Error('Escolha um arquivo CSV.');
  if (csv.length > 300000) throw new Error('Arquivo grande demais (máximo 300 KB).');
  const linhas = lerCsv(csv);
  if (linhas.length < 2) throw new Error('O arquivo precisa ter o cabeçalho e pelo menos uma linha.');
  if (linhas.length - 1 > 500) throw new Error('No máximo 500 linhas por importação.');
  const cab = linhas[0].map(semAcento); const col = {};
  for (const [k, nomes] of Object.entries(COLUNAS_IMPORTAR)) col[k] = cab.findIndex((c) => nomes.includes(c));
  const faltam = ['nome', 'telefone', 'grupo'].filter((k) => col[k] < 0);
  if (faltam.length) throw new Error(`Faltam colunas no cabeçalho: ${faltam.map((k) => COLUNAS_IMPORTAR[k][0]).join(', ')}. Use o CSV exportado em Membros como modelo.`);
  const grupos = new Map(q('SELECT * FROM servicos WHERE ativo = 1').all().map((s) => [semAcento(s.nome), s]));
  const ocupadas = new Map(q('SELECT servico_id, COUNT(*) AS c FROM membros WHERE ativo = 1 GROUP BY servico_id').all().map((r) => [r.servico_id, r.c]));
  const existentes = new Set(q('SELECT telefone, servico_id FROM membros WHERE ativo = 1').all().map((m) => `${u.normalizarTelefone(m.telefone)}:${m.servico_id}`));
  const validos = []; const erros = [];
  linhas.slice(1).forEach((l, i) => {
    const num = i + 2; const get = (k) => (col[k] >= 0 ? String(l[col[k]] ?? '').trim() : '');
    const nome = get('nome').slice(0, 60); const tel = u.normalizarTelefone(get('telefone')); const sv = grupos.get(semAcento(get('grupo')));
    const falha = (e) => erros.push({ linha: num, erro: e });
    if (!nome) return falha('Sem nome');
    if (tel.length < 12 || tel.length > 13) return falha(`Telefone inválido (${get('telefone') || 'vazio'})`);
    if (!sv) return falha(`Grupo "${get('grupo')}" não existe`);
    if (existentes.has(`${tel}:${sv.id}`)) return falha('Já cadastrado neste grupo');
    if ((ocupadas.get(sv.id) || 0) >= sv.vagas) return falha(`Grupo ${sv.nome} está cheio`);
    let valor = null;
    if (get('valor')) {
      let v = get('valor').replace(/R\$|\s/g, '');
      v = v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v;
      valor = Math.round(Number(v) * 100) / 100;
      if (!(valor > 0 && valor <= 1000)) return falha(`Valor inválido (${get('valor')})`);
    } else valor = valorSugerido(sv.id);
    let dia = 10;
    if (get('dia')) { dia = Math.round(Number(get('dia').replace(/\D/g, ''))); if (!(dia >= 1 && dia <= 31)) return falha(`Dia de vencimento inválido (${get('dia')})`); }
    existentes.add(`${tel}:${sv.id}`); ocupadas.set(sv.id, (ocupadas.get(sv.id) || 0) + 1);
    validos.push({ nome, telefone: tel, servico_id: sv.id, grupo: sv.nome, valor, dia, obs: get('obs').slice(0, 200) || null });
  });
  const resumo = { total: linhas.length - 1, validos: validos.length, erros: erros.slice(0, 100), erros_total: erros.length, previa: validos.slice(0, 30).map(({ nome, telefone, grupo, valor, dia }) => ({ nome, telefone, grupo, valor, dia })) };
  if (simular || !validos.length) return { ...resumo, simulado: true, importados: 0 };
  const ins = q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo, observacao) VALUES (?,?,?,?,?,?,?)');
  // Tudo ou nada: se uma linha falhar no meio, nenhuma fica gravada pela metade
  const ids = transacao(() => {
    const novos = validos.map((v) => Number(ins.run(v.nome, v.telefone, v.servico_id, v.valor, v.dia, jaNoGrupo ? 1 : 0, v.obs).lastInsertRowid));
    n.garantirMeses();
    if (mesPago) for (const id of novos) q("UPDATE pagamentos SET status = 'pago', pago_em = datetime('now','localtime') WHERE membro_id = ? AND competencia = ? AND status = 'pendente'").run(id, compAtual());
    return novos;
  });
  at.registrar(origem, `Importou ${ids.length} ${ids.length === 1 ? 'membro' : 'membros'} por CSV${erros.length ? ` (${erros.length} linhas ignoradas)` : ''}`);
  return { ...resumo, simulado: false, importados: ids.length };
}

// ---------- Desconto ao antecipar vários meses ----------
// ANTECIPAR_DESCONTO="3:5,6:10" = 3 meses ou mais: 5%; 6 meses: 10%
// Ajustes do painel (tabela config) têm prioridade sobre o .env; sem ajuste salvo, vale o .env
function tabelaAntecipar() {
  const flag = getConfig('antecipar_ativo');
  if (flag === '0') return [];
  const texto = getConfig('antecipar_tabela') !== null ? getConfig('antecipar_tabela') : (process.env.ANTECIPAR_DESCONTO || '');
  return String(texto).split(',').map((x) => x.split(':').map((v) => Number(v.trim())))
    .filter(([m, p]) => Number.isInteger(m) && m >= 2 && m <= 12 && Number.isFinite(p) && p > 0 && p <= 50).map(([meses, pct]) => ({ meses, pct })).sort((a, b) => a.meses - b.meses);
}
const descontoAntecipar = (k) => tabelaAntecipar().reduce((pct, t) => (k >= t.meses ? t.pct : pct), 0);
function aplicarDescontoAntecipar(pg, valorMembro, pct) {
  let av = {}; try { av = JSON.parse(pg.avisos || '{}'); } catch {}
  const novo = Math.max(0.01, arred((Number(valorMembro) - (Number(av.desconto) || 0)) * (1 - pct / 100)));
  av.desc_antecipar = pct; av.desc_antecipar_em = hojeIso();
  q('UPDATE pagamentos SET valor = ?, avisos = ? WHERE id = ?').run(novo, JSON.stringify(av), pg.id);
  return { ...pg, valor: novo, avisos: JSON.stringify(av) };
}
// Desfaz o desconto de meses que o cliente não chegou a pagar (Pix expirou ou foi trocado)
function restaurarAntecipar(membroId = null) {
  const lista = q(`SELECT p.*, m.valor AS valor_membro FROM pagamentos p JOIN membros m ON m.id = p.membro_id
                   WHERE p.status = 'pendente' AND p.avisos LIKE '%desc_antecipar%'${membroId ? ' AND p.membro_id = ?' : ''}`).all(...(membroId ? [membroId] : []));
  let n_ = 0;
  for (const p of lista) {
    let av = {}; try { av = JSON.parse(p.avisos || '{}'); } catch {}
    if (!av.desc_antecipar) continue;
    if (av.desc_antecipar_em && u.diasEntre(av.desc_antecipar_em, hojeIso()) < 3) continue; // Pix estático e comprovante podem demorar
    const aberta = q("SELECT 1 FROM pix_cobrancas WHERE status = 'aberta' AND expira > ? AND (',' || COALESCE(pagamento_ids, CAST(pagamento_id AS TEXT)) || ',') LIKE ?").get(new Date().toISOString(), `%,${p.id},%`);
    if (aberta) continue;
    delete av.desc_antecipar; delete av.desc_antecipar_em;
    q('UPDATE pagamentos SET valor = ?, avisos = ? WHERE id = ?').run(Math.max(0.01, arred(Number(p.valor_membro) - (Number(av.desconto) || 0))), JSON.stringify(av), p.id); n_++;
  }
  return n_;
}

// ---------- Multa por atraso (opcional, desligada por padrão) ----------
// Teto de 2% do valor da mensalidade (limite usual da multa de mora em relações de consumo, art. 52, § 1º, do CDC).
// O valor fixo, se configurado, também fica limitado a esse teto.
const MULTA_MAX_PCT = 2;
function configMulta() {
  const num = (v, max) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.min(max, x) : 0; };
  const pega = (chave, env) => (getConfig(chave) !== null ? getConfig(chave) : env);
  const off = getConfig('multa_ativo') === '0';
  return { pct: off ? 0 : num(pega('multa_pct', process.env.MULTA_ATRASO_PERCENT), MULTA_MAX_PCT), valor: off ? 0 : num(pega('multa_valor', process.env.MULTA_ATRASO_VALOR), 50), apos: Math.max(1, Math.round(Number(pega('multa_apos', process.env.MULTA_APOS_DIAS))) || 3) };
}
// Valor da multa de uma mensalidade: o maior entre o percentual e o valor fixo, nunca acima de 2% da mensalidade
function valorMulta(valorMensalidade, c = configMulta()) {
  const v = Number(valorMensalidade) || 0;
  const teto = arred(v * MULTA_MAX_PCT / 100);
  return Math.min(teto, arred(Math.max(v * c.pct / 100, c.valor)));
}

// ---------- Ajustes pelo painel (liga/desliga) ----------
function ajustes() {
  const faixas = tabelaAntecipar();
  const tab = faixas.length ? faixas : (String(getConfig('antecipar_tabela') || process.env.ANTECIPAR_DESCONTO || '3:5,6:10').split(',').map((x) => x.split(':').map(Number)).filter(([m, p]) => m && p).map(([meses, pct]) => ({ meses, pct })));
  const mu = configMulta();
  const mu_ref = getConfig('multa_ativo') === '0' ? { pct: Math.min(MULTA_MAX_PCT, Number(getConfig('multa_pct') ?? process.env.MULTA_ATRASO_PERCENT) || MULTA_MAX_PCT), valor: Number(getConfig('multa_valor') ?? process.env.MULTA_ATRASO_VALOR) || 0 } : mu;
  return {
    antecipar: { ativo: faixas.length > 0, faixas: tab.slice(0, 3) },
    multa: { ativo: !!(mu.pct || mu.valor), pct: mu_ref.pct || 0, valor: mu_ref.valor || 0, apos: mu.apos },
  };
}
function salvarAjustes(d, origem = 'painel') {
  if (d && d.antecipar) {
    const a = d.antecipar;
    if (a.ativo) {
      const faixas = (a.faixas || []).map((f) => ({ meses: Math.round(Number(f.meses)), pct: Number(f.pct) })).filter((f) => f.meses || f.pct);
      if (!faixas.length) throw new Error('Informe pelo menos uma faixa de desconto (meses e %).');
      for (const f of faixas) if (!(f.meses >= 2 && f.meses <= 12) || !(f.pct > 0 && f.pct <= 50)) throw new Error('Cada faixa precisa de 2 a 12 meses e desconto de 1% a 50%.');
      if (new Set(faixas.map((f) => f.meses)).size !== faixas.length) throw new Error('Não repita a quantidade de meses.');
      setConfig('antecipar_tabela', faixas.map((f) => `${f.meses}:${f.pct}`).join(','));
      setConfig('antecipar_ativo', '1');
    } else setConfig('antecipar_ativo', '0');
    at.registrar(origem, `Desconto ao antecipar: ${a.ativo ? 'ligado' : 'desligado'}`);
  }
  if (d && d.multa) {
    const m = d.multa;
    if (m.ativo) {
      const pct = Number(m.pct) || 0, valor = Number(m.valor) || 0, apos = Math.round(Number(m.apos)) || 0;
      if (!(pct > 0 || valor > 0)) throw new Error('Informe o percentual ou o valor fixo da multa.');
      if (pct < 0 || pct > MULTA_MAX_PCT) throw new Error(`O percentual da multa vai de 0 a ${MULTA_MAX_PCT}% (limite da multa por atraso para consumidor).`);
      if (valor < 0 || valor > 50) throw new Error('O valor fixo da multa vai de R$ 0 a R$ 50.');
      if (apos < 1 || apos > 30) throw new Error('A multa vale a partir de 1 a 30 dias de atraso.');
      setConfig('multa_pct', pct); setConfig('multa_valor', valor); setConfig('multa_apos', apos); setConfig('multa_ativo', '1');
    } else setConfig('multa_ativo', '0');
    at.registrar(origem, `Multa por atraso: ${m.ativo ? 'ligada' : 'desligada'}`);
  }
  return ajustes();
}
function aplicarMultas() { return transacao(aplicarMultasSemTransacao); }
function aplicarMultasSemTransacao() {
  const c = configMulta();
  if (!c.pct && !c.valor) return 0;
  let feitas = 0;
  for (const p of q(`SELECT p.*, m.nome, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id WHERE m.ativo = 1 AND p.status = 'pendente'`).all()) {
    if (u.diasEntre(p.prorrogado_ate && p.prorrogado_ate > p.vencimento ? p.prorrogado_ate : p.vencimento, hojeIso()) < c.apos) continue; // prazo extra adia a multa
    let av = {}; try { av = JSON.parse(p.avisos || '{}'); } catch {}
    if (av.multa || av.taxa) continue;
    const multa = valorMulta(p.valor, c);
    if (!(multa > 0)) continue;
    av.multa = multa;
    q('UPDATE pagamentos SET valor = ?, avisos = ? WHERE id = ?').run(arred(Number(p.valor) + multa), JSON.stringify(av), p.id);
    at.registrar('bot', `Multa por atraso: ${p.nome} (${p.servico}, ${p.competencia}) R$ ${u.brl(multa)}`);
    feitas++;
  }
  return feitas;
}

// ---------- Prazo extra para pagar ----------
const prazoMax = () => Math.min(60, Math.max(1, Math.round(Number(process.env.PRAZO_MAX_DIAS)) || 15));
async function darPrazo(pagId, { dias, cancelar, avisar = true } = {}, origem = 'painel') {
  const p = q(`SELECT p.*, m.nome, m.telefone, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id
               JOIN servicos s ON s.id = m.servico_id WHERE p.id = ?`).get(pagId);
  if (!p) throw new Error('Pagamento não encontrado');
  if (p.status !== 'pendente') throw new Error('Só dá para dar prazo a uma mensalidade pendente.');
  if (cancelar) {
    q('UPDATE pagamentos SET prorrogado_ate = NULL WHERE id = ?').run(p.id);
    at.registrar(origem, `Cancelou o prazo extra: ${p.nome} (${p.servico})`);
    return { ok: true, ate: null };
  }
  dias = Math.round(Number(dias));
  if (!(dias >= 1 && dias <= prazoMax())) throw new Error(`Escolha de 1 a ${prazoMax()} dias.`);
  const ate = u.isoData(new Date(u.hoje().getTime() + dias * 86400000));
  q('UPDATE pagamentos SET prorrogado_ate = ? WHERE id = ?').run(ate, p.id);
  at.registrar(origem, `Deu prazo extra até ${u.dataBR(ate)}: ${p.nome} (${p.servico})`);
  if (avisar !== false) wa.enviarModelo(p.telefone, 'prazo_dado', [n.primeiroNome(p.nome), p.servico, u.dataBR(ate)]).catch(() => {});
  return { ok: true, ate, ate_br: u.dataBR(ate) };
}

module.exports = {
  contasDe, valorSugerido,
  ajustes, salvarAjustes,
  darPrazo, prazoMax,
  destinatariosComunicado, previaComunicado, enviarComunicado, dispararComunicado, cancelarComunicado, processarAgendados, validarAgendamento, listarComunicados, limparComunicadosPresos, comunicadoMax,
  CATEGORIAS_CHAMADO, chamadoAberto, criarChamado, listarChamados, resolverChamado,
  importarMembros, tabelaAntecipar, descontoAntecipar, aplicarDescontoAntecipar, restaurarAntecipar, configMulta, valorMulta, MULTA_MAX_PCT, aplicarMultas,
  enviarConvite, conviteAposPagar, conviteAutomatico,
  cadastroAutomatico, prazoCadastro, cadastroDe, nomeDe, criarCadastro, streamingsPara, entrarNaEspera, sairDaEspera, entrarNoPlano, expirarCadastros, adicionarPagosAoGrupo, entradaAoCadastrar,
  reajustarGrupo, indicacaoPct, registrarIndicacao, indicadoPagou, aplicarDescontos, listarIndicacoes, indicacoesDe,
  pausadoAgora, acessoLiberado, temAtraso, avisarTrocaSenha,
  vagasLivres, listarEspera, adicionarEspera, avisarEspera, statusEspera, vagaAberta,
  pedidoAberto, pedidoDe, maxPausa, criarSolicitacao, retirarSolicitacao, listarSolicitacoes, aprovarSolicitacao, recusarSolicitacao, encerrarVencidos, aplicarPausas,
  csvPagamentos, csvMembros, csvFinanceiro,
};
