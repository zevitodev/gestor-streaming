// Regras do negócio: mensalidades, cobranças, comprovantes, avisos e relatórios
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { q, transacao, getConfig, setConfig, logMensagem, limparMensagens, copiarBanco, DATA_DIR } = require('./db');
const wa = require('./whatsapp');
const u = require('./util');
const mp = require('./mercadopago');
const em = require('./email');

const cfg = {
  admin: () => u.normalizarTelefone(process.env.ADMIN_TELEFONE),
  lembreteDias: () => Number(process.env.LEMBRETE_DIAS_ANTES ?? 2),
  atrasoDias: () => Number(process.env.COBRAR_ATRASO_APOS_DIAS ?? 2),
  removerDias: () => Number(process.env.REMOVER_APOS_DIAS ?? 5),
  renovacaoDias: () => Number(process.env.AVISAR_RENOVACAO_DIAS_ANTES ?? 2),
  autoConfirmar: () => String(process.env.AUTO_CONFIRMAR_COMPROVANTE || 'nao').toLowerCase().startsWith('s'),
  horaEnvio: () => Number(process.env.HORA_ENVIO ?? 9),
  taxaReativacao: () => { const t = Number(process.env.TAXA_REATIVACAO ?? 2); return Number.isFinite(t) && t > 0 ? Math.round(t * 100) / 100 : 0; },
};

// Tipos de mensagem automática (os textos ficam em whatsapp.js)
const T = { lembrete: 'lembrete', atraso: 'atraso', confirmado: 'confirmado', admin: 'admin' };
const autoGrupos = () => wa.suportaGrupos() && String(process.env.AUTO_GRUPOS || 'sim').toLowerCase().startsWith('s');

// Adiciona ou remove o membro do grupo do WhatsApp (se o grupo estiver vinculado) e atualiza o cadastro
// Link do grupo no privado: nas tentativas automáticas vai UMA vez por pessoa e grupo (até ela entrar).
// Pelo botão do painel sempre manda. Nunca manda para o seu número (ADMIN_TELEFONE).
async function sincronizarGrupo(membroId, acao, origem = 'bot') {
  const m = q('SELECT m.*, s.grupo_jid FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.id = ?').get(membroId);
  if (!m || !m.grupo_jid || !autoGrupos()) return { feito: false };
  const chave = `link_grupo:${membroId}:${m.grupo_jid}`;
  const ehAdmin = !!cfg.admin() && u.normalizarTelefone(m.telefone) === cfg.admin();
  const mandarLink = acao === 'add' && !ehAdmin && (origem !== 'bot' || !getConfig(chave));
  acoesDoBot.set(membroId, Date.now()); // o aviso do WhatsApp sobre esta mudança não deve virar alerta
  const r = await wa.alterarParticipante(m.grupo_jid, acao, m.telefone, { mandarLink });
  if (r.linkEnviado) setConfig(chave, new Date().toISOString());
  if (r.ok) {
    q('UPDATE membros SET no_grupo = ? WHERE id = ?').run(acao === 'add' ? 1 : 0, membroId);
    if (acao === 'add') q('DELETE FROM config WHERE chave IN (?, ?)').run(chave, `saiu_grupo:${membroId}`);
    require('./atividade').registrar(origem, r.jaEstava ? `Já estava no grupo: ${m.nome}` : `${acao === 'add' ? 'Adicionou ao' : 'Removeu do'} grupo: ${m.nome}`);
  }
  return { feito: !!r.ok, erro: r.erro, jaEstava: !!r.jaEstava };
}

// ---------- Entradas e saídas do grupo avisadas pelo WhatsApp (na hora) ----------
const acoesDoBot = new Map(); // membroId -> quando o bot mexeu nele (ignora o aviso do próprio movimento)
const feitoPeloBot = (id) => Date.now() - (acoesDoBot.get(id) || 0) < 3 * 60000;
const ultimaConferenciaGrupo = new Map();
async function eventoGrupo(ev) {
  if (!ev || !['add', 'remove'].includes(ev.acao)) return { ignorado: true };
  setConfig('wa_evento_grupo_em', new Date().toISOString());
  const membros = q('SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE s.grupo_jid = ? AND m.ativo = 1').all(ev.grupo);
  const r = { entraram: [], sairam: [], conferidos: 0 };
  if (!membros.length) return r;
  if (acoesDoBot.size > 200) for (const [k, t] of acoesDoBot) if (Date.now() - t > 3 * 60000) acoesDoBot.delete(k);
  const achar = (tel) => membros.filter((m) => u.mesmoTelefone(m.telefone, tel));
  const at = require('./atividade');
  for (const tel of ev.telefones) {
    for (const m of achar(tel)) {
      if (ev.acao === 'add' && !m.no_grupo) {
        q('UPDATE membros SET no_grupo = 1 WHERE id = ?').run(m.id);
        q('DELETE FROM config WHERE chave IN (?, ?)').run(`link_grupo:${m.id}:${ev.grupo}`, `saiu_grupo:${m.id}`);
        if (!feitoPeloBot(m.id)) at.registrar('bot', `Entrou no grupo ${m.servico}: ${m.nome}`);
        r.entraram.push(m.id);
      } else if (ev.acao === 'remove' && m.no_grupo && !feitoPeloBot(m.id)) {
        q('UPDATE membros SET no_grupo = 0 WHERE id = ?').run(m.id);
        // Não coloca de volta sozinho: pode ter sido de propósito
        setConfig(`saiu_grupo:${m.id}`, new Date().toISOString());
        const porVoce = ev.autor && cfg.admin() && u.mesmoTelefone(ev.autor, cfg.admin());
        const quem = porVoce ? 'foi removido por você' : ev.autor && !u.mesmoTelefone(ev.autor, tel) ? 'foi removido por um administrador' : 'saiu';
        at.registrar('bot', `${m.nome} ${quem} do grupo ${m.servico} pelo WhatsApp`);
        r.sairam.push(m.id);
        if (!porVoce) avisarAdmin(`${m.nome} ${quem} do grupo ${m.servico} pelo WhatsApp. O cadastro continua ativo e as mensalidades seguem sendo cobradas. Se desistiu, encerre no painel; se foi engano, use "Adicionar ao grupo" em Membros.`).catch(() => {});
      }
    }
  }
  // WhatsApp escondeu o número (@lid): confere quem recebeu o link e ainda consta fora (no máx. a cada 2 min por grupo)
  if (ev.acao === 'add' && ev.anonimos && Date.now() - (ultimaConferenciaGrupo.get(ev.grupo) || 0) > 2 * 60000) {
    ultimaConferenciaGrupo.set(ev.grupo, Date.now());
    const esperando = membros.filter((m) => !m.no_grupo && !r.entraram.includes(m.id) && getConfig(`link_grupo:${m.id}:${ev.grupo}`)).slice(0, 3);
    for (const m of esperando) {
      const x = await sincronizarGrupo(m.id, 'add');
      r.conferidos++;
      if (x.feito) r.entraram.push(m.id);
      if (x.erro) break;
    }
  }
  return r;
}

// ---------- Backup ----------
const backupWhatsapp = () => String(process.env.BACKUP_WHATSAPP || 'sim').toLowerCase().startsWith('s');
const backupManter = () => Math.max(1, Number(process.env.BACKUP_DIAS_MANTER ?? 14));

// Gera uma cópia compactada do banco. guardar=false só devolve o arquivo (usado no download pelo painel).
async function fazerBackup({ enviar = false, guardar = true } = {}) {
  const dir = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const agora = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const nome = `gestor-${u.isoData(agora)}-${p2(agora.getHours())}${p2(agora.getMinutes())}${p2(agora.getSeconds())}.db.gz`;
  const tmp = path.join(dir, `.tmp-${process.pid}-${Date.now()}.db`);
  copiarBanco(tmp);
  const bruto = fs.readFileSync(tmp);
  const buffer = zlib.gzipSync(bruto);
  fs.unlinkSync(tmp);
  if (guardar) {
    fs.writeFileSync(path.join(dir, nome), buffer);
    const antigos = fs.readdirSync(dir).filter((f) => /^gestor-.*\.db\.gz$/.test(f)).sort();
    while (antigos.length > backupManter()) fs.unlinkSync(path.join(dir, antigos.shift()));
  }
  let enviado = false, erro = null;
  if (enviar) {
    if (!cfg.admin()) erro = 'ADMIN_TELEFONE não configurado';
    else if (!backupWhatsapp()) erro = 'envio por WhatsApp desligado (BACKUP_WHATSAPP=nao)';
    else {
      // Com BACKUP_SENHA no .env, o arquivo que vai pelo WhatsApp sai criptografado (tem nome e telefone dos clientes)
      const pacote = require('./pacote');
      const senha = process.env.BACKUP_SENHA;
      const r = pacote.senhaValida(senha)
        ? await wa.enviarArquivo(cfg.admin(), pacote.empacotar([{ nome: 'gestor.db', dados: bruto, mtime: agora }], senha), nome.replace(/\.db\.gz$/, '.gsbk'), 'application/octet-stream',
          `Backup criptografado do gestor de ${u.dataBR(u.isoData(agora))}. Só abre com a sua BACKUP_SENHA. Guarde este arquivo.`)
        : await wa.enviarArquivo(cfg.admin(), buffer, nome, 'application/gzip',
          `Backup do gestor de ${u.dataBR(u.isoData(agora))}. Guarde este arquivo: é com ele que tudo volta se o servidor for perdido.`);
      enviado = !r.erro; erro = r.erro || null;
    }
  }
  return { nome, tamanho: buffer.length, buffer, enviado, erro };
}

async function backupDiario() {
  const hojeIso = u.isoData(u.hoje());
  if (getConfig('ultimo_backup_auto') === hojeIso) return null;
  setConfig('ultimo_backup_auto', hojeIso);
  const monitor = require('./monitor');
  let b;
  try { b = await fazerBackup({ enviar: true }); }
  catch (e) {
    setConfig('backup_status', JSON.stringify({ data: hojeIso, ok: false, erro: e.message }));
    await monitor.alertar('o backup de hoje falhou', `Não consegui gerar o backup do dia: ${e.message}.\nO mais comum é o disco do servidor cheio: rode "df -h" no servidor. Os backups anteriores continuam guardados.`);
    return { erro: e.message };
  }
  // Teste de restauração: abre o backup recém-criado e confere o banco
  const v = require('./verificar-backup').verificarGz(b.buffer);
  const vivos = q('SELECT COUNT(*) AS c FROM membros').get().c;
  if (v.ok && vivos > 0 && v.membros === 0) { v.ok = false; v.erro = 'o backup saiu sem nenhum membro, mas o sistema tem membros'; }
  b.verificacao = v;
  // Cópia fora do servidor por e-mail (grátis), com comprovantes; se falhar, você é avisado no WhatsApp
  const be = require('./backup-email');
  if (be.ligado()) {
    b.email = await be.backupPorEmail();
    if (!b.email.enviado && !b.email.pulou) await avisarAdmin(`O backup por e-mail falhou hoje: ${b.email.erro}. O backup do servidor e o do WhatsApp continuam normais. Tente pelo painel (Mensagens > Backup).`);
  }
  const foraHoje = !!b.enviado || !!(b.email && b.email.enviado);
  if (foraHoje) setConfig('backup_fora_em', hojeIso);
  setConfig('backup_status', JSON.stringify({ data: hojeIso, ok: v.ok, erro: v.erro || null, membros: v.membros, pagamentos: v.pagamentos, tamanho: b.tamanho, whatsapp: !!b.enviado, email: !!(b.email && b.email.enviado) }));
  if (!v.ok) await monitor.alertar('o backup de hoje não passou no teste', `Gerei o backup, mas ao abrir para conferir deu problema: ${v.erro}.\nGuarde os backups anteriores e me procure antes de apagar qualquer coisa.`);
  // Nenhuma cópia fora do servidor há 3 dias ou mais: se o servidor for perdido, os dados vão junto
  const fora = getConfig('backup_fora_em');
  const dias = fora ? u.diasEntre(fora, hojeIso) : null;
  if (!foraHoje && (dias === null || dias >= 3)) {
    await monitor.alertar('backup só dentro do servidor', `${fora ? `A última cópia fora do servidor foi em ${u.dataBR(fora)}` : 'Ainda não houve nenhuma cópia do backup fora do servidor'}. Se o servidor for perdido, os dados vão junto.\nLigue o backup por e-mail (Mensagens > Backup) ou confira se o WhatsApp está conectado e com ADMIN_TELEFONE certo.`);
  }
  return b;
}
const statusBackup = () => { try { return { ...JSON.parse(getConfig('backup_status') || 'null'), fora_em: getConfig('backup_fora_em') || null }; } catch { return null; } };

function rotuloCompetencia(c) {
  const [y, m] = c.split('-');
  return `${m}/${y}`;
}

// Pix estático (chave do dono). Usado quando o Mercado Pago está desligado ou fora do ar.
function pixEstatico(p) {
  return u.pixCopiaECola({
    chave: process.env.PIX_CHAVE,
    nome: process.env.PIX_NOME,
    cidade: process.env.PIX_CIDADE,
    valor: p.valor,
    txid: p.txid || `M${p.membro_id}C${p.competencia.replace('-', '')}`,
  });
}

// Pix do pagamento: reaproveita a cobrança aberta do Mercado Pago ou cria uma nova; se falhar, usa o Pix estático
const travas = new Map();
// Um Pix que cobre um ou vários pagamentos (cliente em mais de um plano paga o total de uma vez)
async function obterPixIds(ps) {
  const ids = ps.map((p) => p.id).sort((a, b) => a - b);
  const chave = ids.join(',');
  const total = Math.round(ps.reduce((t, p) => t + Number(p.valor), 0) * 100) / 100;
  const base = ps.length === 1 ? { ...ps[0], valor: total } : { ...ps[0], valor: total, txid: `G${ids[0]}N${ids.length}` };
  if (!mp.ativo()) return pixEstatico(base);
  while (travas.has(chave)) await travas.get(chave).catch(() => {});
  const trabalho = (async () => {
    const aberta = q("SELECT * FROM pix_cobrancas WHERE status = 'aberta' AND expira > ? AND valor = ? AND COALESCE(pagamento_ids, CAST(pagamento_id AS TEXT)) = ? ORDER BY id DESC")
      .get(new Date().toISOString(), total, chave);
    if (aberta) return aberta.qr;
    try {
      const descricao = ps.length === 1 ? `${ps[0].servico || 'Mensalidade'} ${rotuloCompetencia(ps[0].competencia)}`
        : `Mensalidades: ${ps.map((p) => p.servico).filter(Boolean).join(' + ')}`;
      const o = await mp.criarOrdem({ referencia: 'pg' + ids.join('_'), valor: total, descricao });
      q('INSERT INTO pix_cobrancas (pagamento_id, pagamento_ids, order_id, qr, valor, expira) VALUES (?,?,?,?,?,?)').run(ids[0], chave, o.orderId, o.qr, total, o.expira);
      return o.qr;
    } catch (e) {
      console.error('Pix automático falhou, usando a chave Pix fixa:', e.message);
      return pixEstatico(base);
    }
  })();
  travas.set(chave, trabalho);
  try { return await trabalho; } finally { travas.delete(chave); }
}
const obterPix = (p) => obterPixIds([p]);

// Confere uma cobrança no Mercado Pago e confirma o pagamento se já caiu
async function conferirCobranca(c) {
  const o = await mp.consultarOrdem(c.order_id);
  // outra conferência (a rotina ou a tela do cliente) pode ter tratado esta cobrança enquanto esperávamos o Mercado Pago
  const atual = q('SELECT status FROM pix_cobrancas WHERE id = ?').get(c.id);
  if (!atual || atual.status !== 'aberta') return 'ja-tratada';
  if (o.pago) {
    q("UPDATE pix_cobrancas SET status = 'paga' WHERE id = ?").run(c.id);
    const ids = (c.pagamento_ids || String(c.pagamento_id)).split(',').map(Number);
    const existentes = ids.map((id) => pagamentoCompleto(id)).filter(Boolean);
    if (!existentes.length) { await avisarAdmin(`Entrou um Pix de R$ ${u.brl(c.valor)} no Mercado Pago de um cliente que já foi apagado (pedido ${c.order_id}). Confira e devolva se for o caso.`); return 'orfa'; }
    const pendentes = existentes.filter((p) => p.status !== 'pago');
    const lista = existentes.map((p) => `${p.servico} ${rotuloCompetencia(p.competencia)}`).join(' + ');
    if (!pendentes.length) { await avisarAdmin(`Pix repetido: ${existentes[0].nome} pagou R$ ${u.brl(c.valor)} (${lista}) que já estava pago (pedido ${c.order_id}). Confira e devolva se for o caso.`); return 'duplicada'; }
    const itens = [];
    const rs = await confirmarVarios(pendentes.map((p) => p.id), { origem: 'bot' });
    rs.forEach((r, i) => {
      const p = pendentes[i];
      itens.push(`${p.servico} ${rotuloCompetencia(p.competencia)}${r.adicionadoAuto ? ' (já adicionei ao grupo)' : r.precisaAdicionar ? ` (está fora do grupo: adicione e responda dentro ${p.membro_id})` : ''}`);
    });
    const valorAtual = pendentes.reduce((t, p) => t + Number(p.valor), 0);
    const parcial = existentes.length < ids.length || pendentes.length < existentes.length || Math.abs(valorAtual - Number(c.valor)) > 0.009;
    await avisarAdmin(`Pix recebido e confirmado: ${pendentes[0].nome} - R$ ${u.brl(c.valor)}. ${itens.join('; ')}.${parcial ? ` ATENÇÃO: o valor pago (R$ ${u.brl(c.valor)}) não bate com o valor atual dos pagamentos (R$ ${u.brl(valorAtual)}), por exemplo um Pix antigo pago depois da taxa de reativação, ou parte já paga ou apagada. Confira.` : ''}`);
    return 'paga';
  }
  if (o.cancelada) { q("UPDATE pix_cobrancas SET status = 'cancelada' WHERE id = ?").run(c.id); return 'cancelada'; }
  if (c.expira < new Date().toISOString()) { q("UPDATE pix_cobrancas SET status = 'expirada' WHERE id = ?").run(c.id); return 'expirada'; }
  return 'aberta';
}

let conferindo = false;
async function conferirPixPendentes() {
  if (!mp.ativo() || conferindo) return { pulou: true };
  conferindo = true;
  const r = { paga: 0, aberta: 0, outras: 0, erros: 0 };
  try {
    for (const c of q("SELECT * FROM pix_cobrancas WHERE status = 'aberta'").all()) {
      try { const s = await conferirCobranca(c); if (s === 'paga') r.paga++; else if (s === 'aberta') r.aberta++; else r.outras++; }
      catch (e) { r.erros++; console.error('Erro ao conferir Pix', c.order_id, e.message); }
    }
  } finally { conferindo = false; }
  return r;
}

function pagamentoCompleto(id) {
  return q(`SELECT p.*, m.nome, m.telefone, m.no_grupo, m.servico_id, s.nome AS servico
            FROM pagamentos p JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id
            WHERE p.id = ?`).get(id);
}

// ---------- Geração do mês ----------
function gerarMes(competencia) { return transacao(() => gerarMesSemTransacao(competencia)); }
function gerarMesSemTransacao(competencia) {
  const membros = q('SELECT * FROM membros WHERE ativo = 1').all();
  const ins = q('INSERT OR IGNORE INTO pagamentos (membro_id, competencia, valor, vencimento) VALUES (?,?,?,?)');
  for (const m of membros) {
    if (m.pausa_de && m.pausado_ate && competencia >= m.pausa_de && competencia <= m.pausado_ate) continue; // pausa aprovada: não cobra
    const venc = u.dataNoMes(competencia, m.dia_vencimento);
    if (m.encerra_em && venc >= m.encerra_em) continue; // cancelamento aprovado: sem novas cobranças
    ins.run(m.id, competencia, m.valor, venc);
  }
  const servicos = q('SELECT * FROM servicos WHERE ativo = 1').all();
  const insC = q('INSERT OR IGNORE INTO custos (servico_id, competencia, valor) VALUES (?,?,?)');
  for (const s of servicos) insC.run(s.id, competencia, s.custo_mensal);
}

function garantirMeses() {
  const h = u.hoje();
  const atual = u.competenciaDe(h);
  // Limpeza de sobras: custo de grupos excluídos e pagamentos (do mês atual em diante) de clientes excluídos
  transacao(() => {
    q('DELETE FROM custos WHERE competencia >= ? AND servico_id IN (SELECT id FROM servicos WHERE ativo = 0)').run(atual);
    q('DELETE FROM pagamentos WHERE competencia >= ? AND membro_id IN (SELECT id FROM membros WHERE ativo = 0)').run(atual);
    gerarMes(atual);
    // Perto do fim do mês, já cria o próximo para os lembretes de quem vence dia 1, 2...
    const ultimoDia = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate();
    if (ultimoDia - h.getDate() <= 7) gerarMes(u.somarMes(atual, 1));
  });
}

// ---------- Confirmação ----------
async function confirmarPagamento(id, { avisarCliente = true, origem = 'bot' } = {}) {
  const p = pagamentoCompleto(id);
  if (!p) throw new Error('Pagamento não encontrado');
  if (p.status === 'pago') return { p, jaPago: true };
  transacao(() => {
    q("UPDATE pagamentos SET status = 'pago', pago_em = datetime('now','localtime') WHERE id = ?").run(id);
    q('UPDATE membros SET aguarda_pagamento = 0 WHERE id = ?').run(p.membro_id);
    require('./atividade').registrar(origem, `Pagamento confirmado: ${p.nome} (${p.servico}, ${rotuloCompetencia(p.competencia)}) ${'R$ ' + u.brl(p.valor)}`);
  });
  try { await require('./extras').indicadoPagou(p.membro_id); } catch (e) { console.error('Erro na indicação:', e.message); }
  if (avisarCliente) {
    await wa.enviarModelo(p.telefone, T.confirmado, [primeiroNome(p.nome), p.servico, rotuloCompetencia(p.competencia)]);
  }
  let precisaAdicionar = !p.no_grupo;
  let auto = null;
  if (precisaAdicionar) {
    auto = await sincronizarGrupo(p.membro_id, 'add');
    if (auto.feito) precisaAdicionar = false;
  }
  let conviteEnviado = false;
  try { conviteEnviado = await require('./extras').conviteAposPagar(p.membro_id); } catch (e) { console.error('Convite:', e.message); }
  return { p: pagamentoCompleto(id), precisaAdicionar, adicionadoAuto: !!auto?.feito, erroGrupo: auto?.erro, conviteEnviado };
}

// Confirma vários pagamentos de uma vez (Pix único de vários planos/meses) com UMA mensagem ao cliente
async function confirmarVarios(ids, { avisarCliente = true, origem = 'bot' } = {}) {
  const resultados = [];
  for (const id of ids) resultados.push(await confirmarPagamento(id, { avisarCliente: false, origem }));
  const novos = resultados.filter((r) => !r.jaPago);
  if (avisarCliente && novos.length) {
    const p0 = novos[0].p;
    if (novos.length === 1) await wa.enviarModelo(p0.telefone, T.confirmado, [primeiroNome(p0.nome), p0.servico, rotuloCompetencia(p0.competencia)]);
    else {
      const linhas = novos.map((r) => `• ${r.p.servico} - ${rotuloCompetencia(r.p.competencia)}`).join('\n');
      const total = novos.reduce((t, r) => t + Number(r.p.valor), 0);
      await wa.enviarModelo(p0.telefone, 'confirmado_multi', [primeiroNome(p0.nome), linhas, u.brl(total), String(novos.length)]);
    }
  }
  return resultados;
}

function primeiroNome(n) {
  return String(n || '').trim().split(/\s+/)[0] || 'tudo bem';
}

// ---------- Rotina diária ----------
function marcarAviso(p, chave, extra = {}) {
  const av = JSON.parse(p.avisos || '{}');
  if (chave) av[chave] = u.isoData(u.hoje());
  Object.assign(av, extra);
  if (extra.grupo) av.grupo_em = Date.now(); // para saber qual foi o último Pix de vários itens pedido pelo cliente
  q('UPDATE pagamentos SET avisos = ? WHERE id = ?').run(JSON.stringify(av), p.id);
}

function proximaRenovacao(servico, ref = u.hoje()) {
  const comp = u.competenciaDe(ref);
  let data = u.dataNoMes(comp, servico.dia_cobranca);
  if (u.diasEntre(u.isoData(ref), data) < 0) data = u.dataNoMes(u.somarMes(comp, 1), servico.dia_cobranca);
  return { data, dias: u.diasEntre(u.isoData(ref), data) };
}

function acoesPendentes() {
  const hojeIso = u.isoData(u.hoje());
  const abertos = q(`SELECT p.*, m.nome, m.telefone, m.no_grupo, s.nome AS servico
                     FROM pagamentos p JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id
                     WHERE m.ativo = 1 AND p.status IN ('pendente','comprovante') AND p.vencimento < ?
                     ORDER BY p.vencimento`).all(hojeIso);
  const atrasados = abertos.map((p) => ({ ...p, dias_atraso: u.diasEntre(p.vencimento, hojeIso) }));
  // Prazo extra combinado: não remove até o dia passar; depois que passou, remove sem esperar mais
  const emPrazo = (p) => p.prorrogado_ate && p.prorrogado_ate >= hojeIso;
  const remover = atrasados.filter((p) => p.no_grupo && p.status === 'pendente' && !emPrazo(p) && (p.dias_atraso >= cfg.removerDias() || p.prorrogado_ate));
  // Quem está fora do grupo e não deve nada: precisa ser adicionado
  const adicionar = q(`SELECT m.id AS membro_id, m.nome, m.telefone, s.nome AS servico FROM membros m
                       JOIN servicos s ON s.id = m.servico_id
                       WHERE m.ativo = 1 AND m.no_grupo = 0
                         AND NOT (m.pausa_de IS NOT NULL AND ? >= m.pausa_de AND ? <= m.pausado_ate)
                         AND NOT EXISTS (
                         SELECT 1 FROM pagamentos p WHERE p.membro_id = m.id AND p.status IN ('pendente','comprovante') AND p.vencimento < ?)`).all(u.competenciaDe(u.hoje()), u.competenciaDe(u.hoje()), hojeIso);
  const comprovantes = q(`SELECT p.*, m.nome, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id
                          JOIN servicos s ON s.id = m.servico_id WHERE p.status = 'comprovante' ORDER BY p.vencimento`).all();
  const renovacoes = q('SELECT * FROM servicos WHERE ativo = 1').all()
    .map((s) => ({ ...s, ...proximaRenovacao(s) }))
    .filter((s) => s.dias <= cfg.renovacaoDias())
    .sort((a, b) => a.dias - b.dias);
  const ex = require('./extras');
  return { atrasados, remover, adicionar, comprovantes, renovacoes, solicitacoes: ex.listarSolicitacoes(), chamados: ex.listarChamados() };
}

// Cobranças em lotes: a cada conferência (10 min) sai um lote pequeno, até o limite do dia.
// O fechamento (grupos + resumo) roda uma vez, quando não restam cobranças para enviar hoje.
// Último aviso, um dia antes da remoção (só se houver pelo menos um dia entre a cobrança de atraso e a remoção)
const ultimoAplicavel = () => wa.PROVEDOR !== 'meta' && cfg.removerDias() - 1 > cfg.atrasoDias();
const falhasEnvio = new Map();
const limiteDia = () => Math.max(1, Number(process.env.LIMITE_COBRANCAS_DIA) || 30);
const tamanhoLote = () => Math.max(1, Number(process.env.COBRANCAS_POR_LOTE) || 5);
function enviadosHoje(hojeIso) {
  try { const x = JSON.parse(getConfig('cobrancas_dia') || '{}'); return x.d === hojeIso ? x.n : 0; } catch { return 0; }
}

// Valor na mensagem; se houver multa, avisa que ela está incluída
function valorTxt(p) {
  let multa = 0; try { multa = Number(JSON.parse(p.avisos || '{}').multa) || 0; } catch {}
  return u.brl(p.valor) + (multa ? ` (inclui multa por atraso de R$ ${u.brl(multa)})` : '');
}
async function rotinaDiaria({ forcar = false } = {}) {
  garantirMeses();
  const hojeIso = u.isoData(u.hoje());
  await require('./extras').encerrarVencidos(); // cancelamentos aprovados cuja data chegou
  await require('./extras').expirarCadastros().catch((e) => console.error('Cadastros vencidos:', e.message));
  if (!forcar && getConfig('ultima_rotina') === hojeIso) return { pulou: true };
  require('./atividade').limpar(90);
  try { limparMensagens(Number(process.env.MENSAGENS_DIAS_MANTER) || 90); } catch (e) { console.error('Limpeza de mensagens:', e.message); }
  await require('./extras').aplicarDescontos().catch((e) => console.error('Descontos de indicação:', e.message));
  require('./extras').restaurarAntecipar();
  require('./extras').aplicarMultas();

  const enviados = { lembretes: 0, cobrancas: 0 };
  const abertos = q(`SELECT p.*, m.nome, m.telefone, s.nome AS servico FROM pagamentos p
                     JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id
                     WHERE m.ativo = 1 AND p.status = 'pendente' ORDER BY p.vencimento, p.id`).all();
  // Quem precisa de mensagem hoje (e qual)
  const fila = [];
  for (const p of abertos) {
    const dias = u.diasEntre(hojeIso, p.vencimento); // positivo = faltam X dias
    const av = JSON.parse(p.avisos || '{}');
    if (p.prorrogado_ate) { // prazo extra: sem cobrança de atraso; só lembra no último dia
      if (p.prorrogado_ate === hojeIso && !av.prorrog_hoje) fila.push({ p, tipo: 'lembrete', chave: 'prorrog_hoje', quando: `hoje (${u.dataBR(p.prorrogado_ate)})` });
      continue;
    }
    if (dias > 0 && dias <= cfg.lembreteDias() && !av.lembrete) fila.push({ p, tipo: 'lembrete', chave: 'lembrete', quando: `${u.dataBR(p.vencimento)} (em ${dias} dia${dias > 1 ? 's' : ''})` });
    else if (dias === 0 && !av.hoje) fila.push({ p, tipo: 'lembrete', chave: 'hoje', quando: `hoje (${u.dataBR(p.vencimento)})` });
    else if (dias <= -cfg.atrasoDias() && !av.atraso) fila.push({ p, tipo: 'atraso', chave: 'atraso' });
    else if (ultimoAplicavel() && av.atraso && av.atraso !== hojeIso && !av.ultimo && dias <= -(cfg.removerDias() - 1)) fila.push({ p, tipo: 'ultimo', chave: 'ultimo' });
  }
  // Cada "unidade" é um cliente: se ele tem mais de um plano vencendo, recebe UMA mensagem com o total e UM Pix
  const juntar = wa.PROVEDOR !== 'meta';
  const porTel = new Map();
  for (const x of fila) {
    const k = juntar ? u.normalizarTelefone(x.p.telefone) : 'p' + x.p.id;
    if (!porTel.has(k)) porTel.set(k, []);
    porTel.get(k).push(x);
  }
  const unidades = [...porTel.values()];
  const jaEnviados = enviadosHoje(hojeIso);
  const vagas = Math.max(0, limiteDia() - jaEnviados);
  // Quem já falhou 2 vezes hoje sai da fila (ex.: número que não tem WhatsApp) para não travar o fechamento do dia
  const chaveFalha = (un) => `${hojeIso}:${un.map((x) => x.p.id + x.chave).join(',')}`;
  const filaViva = unidades.filter((un) => (falhasEnvio.get(chaveFalha(un)) || 0) < 2);
  const lote = filaViva.slice(0, forcar ? vagas : Math.min(vagas, tamanhoLote()));
  let mandados = 0; let seguidas = 0; let interrompido = null;
  // WhatsApp desconectado: não gasta a fila do dia (nem gera Pix); tenta de novo no próximo lote, quando voltar
  if (lote.length && !wa.MODO_TESTE && wa.PROVEDOR === 'evolution' && (await wa.estado()).estado !== 'open') {
    return { parcial: true, enviados, erro: 'WhatsApp desconectado: as cobranças saem quando ele reconectar', restantes: filaViva.length };
  }
  const espera = lote.length && !wa.MODO_TESTE ? wa.motivoEspera() : null;
  if (espera && !forcar) return { parcial: true, enviados, erro: `Cobranças adiadas: ${espera}`, restantes: filaViva.length };
  for (const un of lote) {
    // O Pix só é gerado (e o pedido criado no Mercado Pago) quando uma mensagem realmente vai ser enviada
    const ps = un.map((x) => x.p);
    const pix = await obterPixIds(ps);
    const algumUltimo = un.some((x) => x.tipo === 'ultimo');
    const algumAtraso = algumUltimo || un.some((x) => x.tipo === 'atraso');
    let r; let extra = {};
    if (un.length === 1) {
      const { p, tipo, quando } = un[0];
      const params = tipo === 'lembrete'
        ? [primeiroNome(p.nome), p.servico, valorTxt(p), quando, pix]
        : [primeiroNome(p.nome), p.servico, valorTxt(p), u.dataBR(p.vencimento), pix];
      r = await wa.semFila(() => wa.enviarModelo(p.telefone, tipo, params));
    } else {
      const total = ps.reduce((t, p) => t + Number(p.valor), 0);
      const linhas = un.map((x) => `• ${x.p.servico} - R$ ${valorTxt(x.p)} - ${x.tipo !== 'lembrete' ? `venceu em ${u.dataBR(x.p.vencimento)}` : `vence ${x.quando}`}`).join('\n');
      r = await wa.semFila(() => wa.enviarModelo(ps[0].telefone, algumUltimo ? 'ultimo_multi' : algumAtraso ? 'atraso_multi' : 'lembrete_multi', [primeiroNome(ps[0].nome), linhas, u.brl(total), String(un.length), pix]));
      extra = { grupo: ps.map((p) => p.id).sort((a, b) => a - b).join(',') };
    }
    if (r && r.erro && (r.desconectado || r.adiado)) { interrompido = r.erro; break; } // caiu ou freou no meio: não conta como falha do cliente
    if (r && r.erro) {
      // Não marca como enviado: tenta de novo no próximo lote. Dois erros seguidos = WhatsApp provavelmente fora do ar.
      falhasEnvio.set(chaveFalha(un), (falhasEnvio.get(chaveFalha(un)) || 0) + 1);
      if (++seguidas >= 2) { interrompido = r.erro; break; }
      await wa.pausa(); continue;
    }
    seguidas = 0; mandados++;
    for (const x of un) marcarAviso(x.p, x.chave, extra);
    if (algumAtraso) enviados.cobrancas++; else enviados.lembretes++;
    await wa.pausa();
  }
  setConfig('cobrancas_dia', JSON.stringify({ d: hojeIso, n: jaEnviados + mandados }));
  if (interrompido && !forcar) return { parcial: true, enviados, erro: interrompido, restantes: filaViva.length - mandados };
  const restantes = filaViva.length - mandados;
  const limiteBateu = jaEnviados + mandados >= limiteDia();
  // Ainda há o que enviar e ainda cabe no limite: continua no próximo lote (não fecha o dia)
  if (!forcar && restantes > 0 && !limiteBateu) return { parcial: true, enviados, restantes };
  setConfig('ultima_rotina', hojeIso);

  // Grupos: remove quem passou do prazo e adiciona quem já está em dia
  const feitos = [];
  if (autoGrupos()) {
    const pre = acoesPendentes();
    const removidosHoje = [];
    for (const p of pre.remover) {
      // Só remove depois de o cliente já ter recebido a cobrança de atraso em outro dia
      const av = JSON.parse(p.avisos || '{}');
      if (!p.prorrogado_ate) { // com prazo extra o cliente já foi avisado por você
        if (!av.atraso || av.atraso === hojeIso) continue;
        if (ultimoAplicavel() && (!av.ultimo || av.ultimo === hojeIso)) continue; // só remove depois do último aviso, enviado em outro dia
      }
      const r = await sincronizarGrupo(p.membro_id, 'remove');
      if (r.feito) { feitos.push(`Removido do grupo: ${p.nome} (${p.servico})`); removidosHoje.push(p); } await wa.pausa();
    }
    await avisarRemovidos(removidosHoje, feitos);
    for (const m of pre.adicionar) {
      const r = await sincronizarGrupo(m.membro_id, 'add');
      if (r.feito) feitos.push(`Adicionado ao grupo: ${m.nome} (${m.servico})`); await wa.pausa();
    }
  }

  // Pausas aprovadas que já começaram: tira do grupo
  const pausas = await require('./extras').aplicarPausas();
  feitos.push(...pausas.feitos);

  // Resumo do dia para você (só manda se tiver algo a fazer)
  const a = acoesPendentes();
  const partes = [];
  if (pausas.manuais.length) partes.push(`Pausa em andamento, remova do grupo: ${pausas.manuais.map((m) => `${m.nome} - ${m.servico} (depois responda fora ${m.id})`).join('; ')}`);
  if (a.chamados.length) partes.push(`Pedidos de ajuda: ${a.chamados.map((c) => `${c.nome} (${c.servico}) ${c.rotulo}${c.texto ? ': ' + c.texto : ''} -> resolvido ${c.id}`).join('; ')}`);
  if (a.solicitacoes.length) partes.push(`Pedidos de clientes: ${a.solicitacoes.map((x) => `${x.nome} (${x.servico}) ${x.tipo === 'pausa' ? `pausa de ${x.meses}m` : 'cancelamento'} -> aprovar ${x.id} ou recusar ${x.id}`).join('; ')}`);
  if (feitos.length) partes.push(`Feito automaticamente: ${feitos.join('; ')}`);
  if (a.comprovantes.length) partes.push(`Comprovantes para conferir: ${a.comprovantes.map((p) => `${p.nome} (${p.servico}) responda ok ${p.id}`).join('; ')}`);
  if (a.remover.length) partes.push(`Remover do grupo: ${a.remover.map((p) => `${p.nome} - ${p.servico}, ${p.dias_atraso}d atraso (depois responda fora ${p.membro_id})`).join('; ')}`);
  if (a.adicionar.length) partes.push(`Adicionar ao grupo: ${a.adicionar.map((m) => `${m.nome} - ${m.servico} (depois responda dentro ${m.membro_id})`).join('; ')}`);
  if (a.renovacoes.length) partes.push(`Renovações: ${a.renovacoes.map((s) => `${s.nome} R$ ${u.brl(s.custo_mensal)} ${s.dias === 0 ? 'hoje' : `em ${s.dias}d (${u.dataBR(s.data)})`}`).join('; ')}`);
  const outrosAtrasados = a.atrasados.filter((p) => !a.remover.includes(p) && p.status === 'pendente');
  if (outrosAtrasados.length) partes.push(`Em atraso: ${outrosAtrasados.map((p) => `${p.nome} (${p.dias_atraso}d${p.prorrogado_ate ? `, prazo até ${u.dataBR(p.prorrogado_ate)}` : ''})`).join(', ')}`);
  if (restantes > 0) partes.push(`${restantes} cobrança(s) ficaram para amanhã (limite de ${limiteDia()} por dia)`);
  if (partes.length && cfg.admin()) {
    const r = resumoFinanceiro(u.competenciaDe(u.hoje()));
    const texto = `${u.dataBR(hojeIso)}. Recebido no mês R$ ${u.brl(r.recebido)} de R$ ${u.brl(r.previsto)}. ` + partes.join(' | ');
    await wa.enviarModelo(cfg.admin(), T.admin, [texto.slice(0, 900)]);
  }
  if (enviados.lembretes || enviados.cobrancas) require('./atividade').registrar('bot', `Cobranças enviadas: ${enviados.lembretes} lembrete(s) e ${enviados.cobrancas} cobrança(s) de atraso`);
  return { enviados, restantes, grupos: feitos.length, acoes: { comprovantes: a.comprovantes.length, remover: a.remover.length, adicionar: a.adicionar.length, renovacoes: a.renovacoes.length } };
}

// ---------- Vigia da conexão do WhatsApp ----------
// Se o bot ficar desconectado por 2 conferências seguidas (~10 min), avisa por e-mail (o WhatsApp não pode avisar de si mesmo).
// ---------- Quedas do WhatsApp: motivo e reconexão ----------
// Códigos que a Evolution repassa do WhatsApp (biblioteca Baileys) quando a conexão cai.
const MOTIVOS_QUEDA = {
  401: { texto: 'O WhatsApp desconectou este aparelho: alguém tirou em "Aparelhos conectados" no celular, ou o número sofreu restrição. Precisa ler o QR de novo.', qr: true },
  403: { texto: 'O WhatsApp recusou o acesso deste número (possível restrição ou bloqueio). Abra o WhatsApp no celular e veja se há algum aviso.', qr: true },
  440: { texto: 'A mesma conexão foi aberta em outro lugar: outra Evolution, outro servidor ou um teste usando este número. Feche a outra; duas ao mesmo tempo ficam derrubando uma à outra.' },
  428: { texto: 'A conexão caiu (internet do servidor ou instabilidade do WhatsApp). O bot tenta reconectar sozinho.' },
  408: { texto: 'A conexão demorou demais para responder (rede do servidor lenta ou sem internet). O bot tenta reconectar sozinho.' },
  515: { texto: 'O WhatsApp pediu para reiniciar a conexão. É normal logo depois de ler o QR; se acontece sempre, atualize a Evolution.' },
  500: { texto: 'A sessão salva ficou corrompida. Desconecte o número no painel e leia o QR de novo.', qr: true },
  411: { texto: 'A sessão não bate com os aparelhos conectados do celular. Desconecte e leia o QR de novo.', qr: true },
};
const motivoQueda = (codigo) => MOTIVOS_QUEDA[codigo]?.texto || (codigo ? `A conexão caiu (código ${codigo}).` : 'A conexão caiu (sem motivo informado).');

function historicoConexao() { try { return JSON.parse(getConfig('wa_historico') || '[]'); } catch { return []; } }

// Registra mudanças de estado (vindas do aviso da Evolution ou da checagem a cada minuto). Guarda as últimas 30.
function registrarConexao({ estado, codigo = null }) {
  if (estado !== 'open' && estado !== 'close') return; // "connecting" é passageiro (inclusive enquanto lê o QR)
  const hist = historicoConexao();
  const ult = hist[0];
  if (ult && ult.estado === estado) {
    // A checagem por minuto registrou a queda sem motivo; o aviso da Evolution chegou depois com o código
    if (codigo && !ult.codigo && Date.now() - new Date(ult.quando).getTime() < 10 * 60000) {
      ult.codigo = codigo; ult.motivo = motivoQueda(codigo); setConfig('wa_historico', JSON.stringify(hist));
    }
    return;
  }
  const item = { quando: new Date().toISOString(), estado, codigo: codigo || null, motivo: estado === 'open' ? 'Conectado' : motivoQueda(codigo) };
  setConfig('wa_historico', JSON.stringify([item, ...hist].slice(0, 30)));
  if (estado === 'close') require('./atividade').registrar('bot', `WhatsApp desconectou: ${item.motivo}`);
  else if (ult) require('./atividade').registrar('bot', 'WhatsApp conectado de novo');
}

let webhookConferido = false;
async function vigiarWhatsApp() {
  if (wa.MODO_TESTE || wa.PROVEDOR === 'meta') return;
  const e = await wa.estado();
  if (e.estado === 'open' || e.estado === 'close') registrarConexao({ estado: e.estado });
  // Instalações antigas: liga o aviso de queda (CONNECTION_UPDATE) na Evolution uma vez por início do servidor
  if (e.estado === 'open' && !webhookConferido) {
    webhookConferido = true;
    wa.configurarWebhook().catch((err) => console.error('Webhook da Evolution:', err.message));
    wa.ajustarInstancia().catch((err) => console.error('Ajuste da Evolution:', err.message));
  }
  // Caiu sem ser desconexão definitiva: tenta reabrir a sessão salva, no máximo a cada 5 minutos
  if (e.estado === 'close') {
    const ult = historicoConexao()[0];
    const definitivo = ult && MOTIVOS_QUEDA[ult.codigo]?.qr;
    const tentou = Number(getConfig('wa_reconectou_em') || 0);
    if (!definitivo && Date.now() - tentou > 5 * 60000) {
      setConfig('wa_reconectou_em', String(Date.now()));
      try { const r = await wa.reconectar(); console.log(r.pedeQr ? 'WhatsApp: a sessão foi perdida, precisa ler o QR de novo' : 'WhatsApp: tentando reconectar'); }
      catch (err) { console.error('WhatsApp: falha ao reconectar:', err.message); }
    }
  }
  const desde = getConfig('wa_caiu_desde');
  if (e.estado === 'open') {
    if (desde) {
      const avisou = getConfig('wa_caiu_avisado');
      setConfig('wa_caiu_desde', ''); setConfig('wa_caiu_avisado', '');
      if (avisou) await avisarAdmin('O WhatsApp do bot voltou a funcionar. As cobranças pendentes continuam normalmente.');
    }
    return;
  }
  if (!desde) { setConfig('wa_caiu_desde', new Date().toISOString()); return; }
  if (getConfig('wa_caiu_avisado')) return;
  if (Date.now() - new Date(desde).getTime() < 8 * 60000) return;
  setConfig('wa_caiu_avisado', '1');
  const para = process.env.ALERTA_EMAIL || process.env.GMAIL_USUARIO;
  const texto = `O WhatsApp do bot está desconectado (estado: ${e.estado}${e.erro ? ', ' + e.erro : ''}) desde ${new Date(desde).toLocaleString('pt-BR')}.\n\nAbra o painel, vá na aba WhatsApp e leia o QR code de novo. Enquanto isso, nenhuma cobrança ou código é enviado.`;
  if (para && em.ativo()) {
    try { await em.enviarEmail(para, 'WhatsApp do bot desconectado', texto); console.log('Alerta de desconexão enviado por e-mail'); }
    catch (err) { console.error('Não consegui enviar o e-mail de alerta:', err.message); }
  } else console.warn('ALERTA: ' + texto.split('\n')[0] + ' (configure GMAIL_USUARIO e GMAIL_SENHA_APP para receber por e-mail)');
}

// Depois de remover do grupo: soma a taxa de reativação ao pagamento em aberto e manda ao cliente o valor e o Pix para voltar.
// Cliente removido de mais de um grupo recebe uma mensagem só, com o total.
async function avisarRemovidos(removidos, feitos) {
  if (!removidos.length) return;
  const taxa = cfg.taxaReativacao();
  const hojeIso = u.isoData(u.hoje());
  const porTel = new Map();
  for (const r of removidos) {
    const k = u.normalizarTelefone(r.telefone);
    if (!porTel.has(k)) porTel.set(k, []);
    porTel.get(k).push(r);
  }
  for (const grupo of porTel.values()) {
    const ids = grupo.map((r) => r.id).sort((a, b) => a - b);
    const chave = ids.join(',');
    transacao(() => {
      for (const r of grupo) {
        const atual = pagamentoCompleto(r.id);
        const av = JSON.parse(atual.avisos || '{}');
        // A taxa de reativação não se soma à multa por atraso: quem já pagou multa nesta mensalidade não paga taxa
        if (taxa > 0 && !av.taxa && !av.multa) { q('UPDATE pagamentos SET valor = ? WHERE id = ?').run(Math.round((atual.valor + taxa) * 100) / 100, atual.id); av.taxa = taxa; }
        av.removido = hojeIso;
        if (grupo.length > 1) av.grupo = chave;
        q('UPDATE pagamentos SET avisos = ? WHERE id = ?').run(JSON.stringify(av), atual.id);
      }
    });
    const ps = ids.map((id) => pagamentoCompleto(id));
    const taxaDe = (p) => JSON.parse(p.avisos || '{}').taxa || 0;
    const total = ps.reduce((t, p) => t + Number(p.valor), 0);
    const pix = await obterPixIds(ps);
    let resp;
    if (ps.length === 1) {
      const p = ps[0];
      const detalhe = taxaDe(p) ? `mensalidade de R$ ${u.brl(p.valor - taxaDe(p))} + taxa de reativação de R$ ${u.brl(taxaDe(p))}` : `mensalidade de R$ ${u.brl(p.valor)}`;
      resp = await wa.enviarModelo(p.telefone, 'removido', [primeiroNome(p.nome), p.servico, u.brl(total), detalhe, pix]);
    } else {
      const linhas = ps.map((p) => `• ${p.servico} - R$ ${u.brl(p.valor)}${taxaDe(p) ? ` (com taxa de reativação de R$ ${u.brl(taxaDe(p))})` : ''}`).join('\n');
      resp = await wa.enviarModelo(ps[0].telefone, 'removido_multi', [primeiroNome(ps[0].nome), linhas, u.brl(total), String(ps.length), pix]);
    }
    if (resp && resp.erro) feitos.push(`(não consegui avisar ${ps[0].nome} da remoção: ${resp.erro})`);
    await wa.pausa();
  }
}

// ---------- Relatórios ----------
function resumoFinanceiro(competencia) {
  const pg = q(`SELECT COALESCE(SUM(valor),0) AS previsto,
                       COALESCE(SUM(CASE WHEN status = 'pago' THEN valor END),0) AS recebido,
                       COUNT(*) AS total,
                       SUM(status = 'pago') AS pagos
                FROM pagamentos WHERE competencia = ? AND status != 'isento'`).get(competencia);
  const custo = q('SELECT COALESCE(SUM(valor),0) AS c FROM custos WHERE competencia = ?').get(competencia).c;
  return {
    competencia,
    previsto: pg.previsto, recebido: pg.recebido, custo,
    lucro: pg.recebido - custo, lucro_previsto: pg.previsto - custo,
    pagos: pg.pagos || 0, total: pg.total, a_receber: pg.previsto - pg.recebido,
  };
}

function painel(competencia) {
  competencia = competencia || u.competenciaDe(u.hoje());
  const historico = [];
  for (let i = -5; i <= 0; i++) historico.push(resumoFinanceiro(u.somarMes(competencia, i)));
  const servicos = q(`SELECT s.*,
        (SELECT COUNT(*) FROM membros m WHERE m.servico_id = s.id AND m.ativo = 1) AS ocupadas,
        (SELECT COALESCE(SUM(p.valor),0) FROM pagamentos p JOIN membros m ON m.id = p.membro_id
           WHERE m.servico_id = s.id AND p.competencia = ? AND p.status != 'isento') AS previsto,
        (SELECT COALESCE(SUM(p.valor),0) FROM pagamentos p JOIN membros m ON m.id = p.membro_id
           WHERE m.servico_id = s.id AND p.competencia = ? AND p.status = 'pago') AS recebido,
        COALESCE((SELECT c.valor FROM custos c WHERE c.servico_id = s.id AND c.competencia = ?), s.custo_mensal) AS custo
      FROM servicos s WHERE s.ativo = 1 ORDER BY s.nome`).all(competencia, competencia, competencia)
    .map((s) => ({ ...s, senha: require('./cripto').dec(s.senha), contas: require('./extras').contasDe(s), link_convite: require('./cripto').dec(s.link_convite), lucro_previsto: s.previsto - s.custo, renovacao: proximaRenovacao(s) }));
  return { competencia, hoje: u.isoData(u.hoje()), resumo: resumoFinanceiro(competencia), historico, servicos, indicadores: require('./indicadores').indicadores(competencia, servicos), acoes: acoesPendentes(), indicacao_pct: require('./extras').indicacaoPct(), auto_grupos: autoGrupos(), prazo_max: require('./extras').prazoMax(), modo_teste: wa.MODO_TESTE, pix_auto: mp.ativo(), backup_email: require('./backup-email').statusBackupEmail(), backup_status: statusBackup(), wa_caiu_desde: getConfig('wa_caiu_desde') || null, backup_ultimo: getConfig('ultimo_backup_auto') };
}

// ---------- Mensagens recebidas ----------
function pagamentoAbertoDo(membroId) {
  return q(`SELECT * FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante')
            ORDER BY vencimento LIMIT 1`).get(membroId);
}

function acharMembro(telefone) {
  return q('SELECT m.*, s.nome AS servico, s.plataforma FROM membros m JOIN servicos s ON s.id = m.servico_id WHERE m.ativo = 1').all()
    .filter((m) => u.mesmoTelefone(m.telefone, telefone));
}

async function avisarAdmin(texto) {
  if (cfg.admin()) await wa.enviarModelo(cfg.admin(), T.admin, [texto.slice(0, 900)]);
}

async function tratarMensagem(msg) {
  const de = msg.from;
  const tipo = msg.type;
  const texto = (msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '').trim();
  logMensagem({ direcao: 'recebida', telefone: de, tipo, conteudo: texto || `[${tipo}]` });
  wa.marcarComoLida(msg);

  if (cfg.admin() && u.mesmoTelefone(de, cfg.admin())) return comandoAdmin(de, texto);

  const membros = acharMembro(de);
  if (!membros.length) {
    return wa.enviarTexto(de, 'Olá! Este número é usado só para cobranças automáticas e não encontrei seu cadastro. Fale com o responsável pelo seu plano.');
  }
  // Mesma pessoa pode estar em mais de um serviço: pega a cobrança mais antiga em aberto
  const abertos = membros.map((m) => ({ m, p: pagamentoAbertoDo(m.id) })).filter((x) => x.p)
    .sort((a, b) => a.p.vencimento.localeCompare(b.p.vencimento));

  if (tipo === 'image' || tipo === 'document') {
    if (!abertos.length) return wa.enviarTexto(de, 'Recebemos seu arquivo, mas você não tem nenhuma mensalidade em aberto. Está tudo certo!');
    const { m, p } = abertos[0];
    // Se o cliente recebeu uma cobrança única (vários planos), o comprovante vale para o grupo todo
    // (o último Pix de vários itens pedido por ele; pode incluir meses adiantados)
    let alvos = [{ m, p }];
    {
      const porMembro = new Map(membros.map((x) => [x.id, x]));
      const marcados = [];
      for (const x of membros) {
        for (const r of q("SELECT * FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante')").all(x.id)) {
          let av = {}; try { av = JSON.parse(r.avisos || '{}'); } catch {}
          if (av.grupo) marcados.push({ r, grupo: av.grupo, em: av.grupo_em || 0 });
        }
      }
      if (marcados.length) {
        const recente = marcados.reduce((a, b) => (b.em > a.em ? b : a));
        alvos = marcados.filter((x) => x.grupo === recente.grupo).map((x) => ({ m: porMembro.get(x.r.membro_id), p: x.r }));
      }
    }
    const totalAlvos = alvos.reduce((t, x) => t + Number(x.p.valor), 0);
    const servicosAlvos = alvos.map((x) => x.m.servico).join(' + ');
    let arquivo = null;
    try {
      const midia = await wa.baixarMidia(msg);
      if (midia) {
        // A extensão vem do conteúdo real do arquivo, nunca do tipo informado (que o cliente pode falsificar)
        const ext = u.extensaoComprovante(midia.buffer);
        if (ext) {
          arquivo = `pg${p.id}-${Date.now()}.${ext}`;
          fs.writeFileSync(path.join(DATA_DIR, 'comprovantes', arquivo), midia.buffer, { mode: 0o600 });
        } else {
          console.warn(`Comprovante recusado (não é imagem nem PDF) de ${de}, tipo informado: ${String(midia.mime).slice(0, 60)}`);
          return wa.enviarTexto(de, 'Não consegui abrir esse arquivo. Envie o comprovante como *foto* (print da tela) ou em *PDF*.');
        }
      }
    } catch (e) { console.error('Erro ao baixar comprovante:', e.message); }
    transacao(() => { for (const x of alvos) q("UPDATE pagamentos SET status = 'comprovante', comprovante_arquivo = COALESCE(?, comprovante_arquivo) WHERE id = ?").run(arquivo, x.p.id); });
    if (cfg.autoConfirmar()) {
      const faltam = [];
      await confirmarVarios(alvos.map((x) => x.p.id));
      for (const x of alvos) if (!x.m.no_grupo) faltam.push(x.m.id);
      await avisarAdmin(`${m.nome} enviou comprovante de R$ ${u.brl(totalAlvos)} (${servicosAlvos}, ${rotuloCompetencia(p.competencia)}) e foi confirmado automaticamente.${faltam.length ? ` Adicione ao grupo e responda dentro ${faltam.join(' ')}.` : ''}`);
    } else {
      await wa.enviarTexto(de, `Recebemos seu comprovante do ${servicosAlvos} (R$ ${u.brl(totalAlvos)}). Assim que for conferido você recebe a confirmação aqui.`);
      await avisarAdmin(`Comprovante de ${m.nome}: R$ ${u.brl(totalAlvos)} - ${servicosAlvos} ${rotuloCompetencia(p.competencia)}. Confira no banco e responda ok ${alvos.map((x) => x.p.id).join(' ')} para confirmar.`);
    }
    return;
  }

  const t = texto.toLowerCase();
  if (em.ativo() && /\b(c[oó]digo|code)\b/.test(t) && !/\b(pix|pagar|pagamento|copia|chave)\b/.test(t)) return entregarCodigoEmail(de, membros, t);
  if (/\b(pix|chave|pagar|codigo|código|copia)\b/.test(t)) {
    if (!abertos.length) return wa.enviarTexto(de, 'Você está em dia, não há nada para pagar agora. Obrigado!');
    if (abertos.length === 1) {
      const { m, p } = abertos[0];
      await wa.enviarTexto(de, `${m.servico} - R$ ${u.brl(p.valor)} - vence ${u.dataBR(p.vencimento)}. Pix copia e cola na próxima mensagem:`);
      await wa.enviarTexto(de, await obterPix({ ...p, servico: m.servico }));
    } else {
      // Mais de um plano: um Pix só, com o total
      const ps = abertos.map(({ m, p }) => ({ ...p, servico: m.servico }));
      const total = ps.reduce((t, p) => t + Number(p.valor), 0);
      const grupo = ps.map((p) => p.id).sort((a, b) => a - b).join(',');
      await wa.enviarTexto(de, `Suas mensalidades:\n${ps.map((p) => `• ${p.servico} - R$ ${u.brl(p.valor)} - vence ${u.dataBR(p.vencimento)}`).join('\n')}\n\nTotal: *R$ ${u.brl(total)}*. Pix copia e cola do total na próxima mensagem:`);
      await wa.enviarTexto(de, await obterPixIds(ps));
      for (const p of ps) marcarAviso(p, null, { grupo });
    }
    return wa.enviarTexto(de, 'Depois de pagar, envie o comprovante aqui.');
  }
  if (/\b(atendente|humano|ajuda|problema|senha)\b/.test(t)) {
    await avisarAdmin(`${membros[0].nome} (${membros.map((m) => m.servico).join(', ')}) pediu atendimento: "${texto.slice(0, 200)}"`);
    return wa.enviarTexto(de, 'Avisei o responsável, ele vai te responder em breve.');
  }
  const situacao = abertos.length
    ? abertos.map(({ m, p }) => `${m.servico}: R$ ${u.brl(p.valor)} vence ${u.dataBR(p.vencimento)}${p.status === 'comprovante' ? ' (comprovante em conferência)' : ''}`).join('\n')
    : 'Você está em dia.';
  return wa.enviarTexto(de, `Olá, ${primeiroNome(membros[0].nome)}!\n${situacao}\n\nDigite *PIX* para receber o código de pagamento, envie a *foto do comprovante* depois de pagar,${em.ativo() ? ' digite *CÓDIGO* para receber o código de verificação do streaming,' : ''} ou digite *ATENDENTE* para falar com o responsável.`);
}


// ---------- Código de verificação do e-mail (Netflix, Disney+, Prime, HBO) ----------
const pedidosCodigo = new Map(); // telefone -> horários dos últimos pedidos (limite contra abuso)
let ultimoAlertaEmail = 0;
async function entregarCodigoEmail(de, membros, t) {
  const stm = (m) => em.streamingDoServico(`${m.servico} ${m.plataforma || ''}`);
  const agora = Date.now();
  const recentes = (pedidosCodigo.get(de) || []).filter((x) => agora - x < 3600000);
  if (recentes.length >= 6) return wa.enviarTexto(de, 'Você já pediu vários códigos na última hora. Se ainda não conseguiu entrar, digite *ATENDENTE*.');
  // Recebe quem ainda tem acesso: sem mensalidade em aberto vencida há mais de REMOVER_APOS_DIAS (o mesmo prazo da remoção do grupo)
  const hoje = u.isoData(new Date(u.hoje().getTime() - cfg.removerDias() * 86400000));
  const aptos = membros.filter((m) => {
    const atrasado = q("SELECT 1 FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante') AND vencimento <= ?").get(m.id, hoje);
    return !atrasado && stm(m);
  });
  if (!aptos.length) {
    const temAtraso = membros.some((m) => q("SELECT 1 FROM pagamentos WHERE membro_id = ? AND status IN ('pendente','comprovante') AND vencimento <= ?").get(m.id, hoje));
    return wa.enviarTexto(de, temAtraso ? 'Não consegui liberar o código porque sua mensalidade está atrasada. Digite *PIX* para pagar e, depois da confirmação, peça o código de novo.' : 'Não encontrei um plano seu com envio automático de código. Digite *ATENDENTE* para falar com o responsável.');
  }
  let alvo = aptos.find((m) => t.includes(stm(m).id) || new RegExp(stm(m).nome.source, 'i').test(t));
  if (!alvo && aptos.length === 1) alvo = aptos[0];
  if (!alvo) return wa.enviarTexto(de, `De qual serviço é o código? Responda, por exemplo: *código ${aptos[0].servico}*.\nSeus serviços: ${[...new Set(aptos.map((m) => m.servico))].join(', ')}.`);
  recentes.push(agora); pedidosCodigo.set(de, recentes);
  try {
    const r = await em.buscarCodigo(stm(alvo));
    if (!r) return wa.enviarTexto(de, `Não achei nenhum código recente do ${alvo.servico} (procuro nos últimos ${em.janelaMin()} minutos). Peça o código na tela de login e, em cerca de 1 minuto, mande *código* de novo.`);
    if (r.codigo) return wa.enviarTexto(de, `*${alvo.servico}*: seu código é *${r.codigo}*\n(e-mail de ${r.quando.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}). Ele vale por poucos minutos e é só seu: não compartilhe.`);
    return wa.enviarTexto(de, `*${alvo.servico}*: abra este link para confirmar o acesso (você precisa estar logado no aparelho):\n${r.link}`);
  } catch (e) {
    console.error('Erro ao ler o e-mail dos códigos:', e.message);
    if (agora - ultimoAlertaEmail > 3600000) { ultimoAlertaEmail = agora; await avisarAdmin(`Não consegui ler o Gmail dos códigos: ${e.message}. Confira o usuário e a senha de app no .env.`); }
    return wa.enviarTexto(de, 'Não consegui consultar o e-mail agora. Já avisei o responsável, tente de novo em alguns minutos.');
  }
}

async function comandoAdmin(de, texto) {
  const [cmd, ...args] = texto.toLowerCase().split(/\s+/);
  const ids = args.map(Number).filter((x) => Number.isInteger(x) && x > 0);
  const id = ids[0];
  if (['ok', 'aprovar', 'recusar', 'resolvido', 'resolvi', 'prazo', 'resumo', 'pix'].includes(cmd) || ids.length) require('./atividade').registrar('whatsapp', `Comando do dono: ${cmd}${ids.length ? ' ' + ids.join(' ') : ''}`);
  try {
    if (cmd === 'ok' && id) {
      const linhas = [];
      const todos = await confirmarVarios(ids, { origem: 'whatsapp' });
      for (const [i, r] of todos.entries()) {
        const pid = ids[i];
        linhas.push(r.jaPago ? `Pagamento ${pid} já estava confirmado.` :
          `Confirmado: ${r.p.nome} - ${r.p.servico} R$ ${u.brl(r.p.valor)}.${r.adicionadoAuto ? ' Já adicionei ao grupo.' : r.precisaAdicionar ? ` Ele está fora do grupo: adicione e responda dentro ${r.p.membro_id}.` : ''}`);
      }
      return wa.enviarTexto(de, linhas.join('\n'));
    }
    if ((cmd === 'fora' || cmd === 'dentro') && id) {
      const m = q('SELECT * FROM membros WHERE id = ?').get(id);
      if (!m) return wa.enviarTexto(de, `Membro ${id} não encontrado.`);
      q('UPDATE membros SET no_grupo = ? WHERE id = ?').run(cmd === 'dentro' ? 1 : 0, id);
      return wa.enviarTexto(de, `${m.nome} marcado como ${cmd === 'dentro' ? 'dentro do' : 'fora do'} grupo.`);
    }
    if (cmd === 'prazo' && id) {
      const dias = ids[1] || 3;
      const r = await require('./extras').darPrazo(id, { dias }, 'whatsapp');
      const pg = q('SELECT m.nome FROM pagamentos p JOIN membros m ON m.id = p.membro_id WHERE p.id = ?').get(id);
      return wa.enviarTexto(de, `Prazo dado a ${pg ? pg.nome : 'o cliente'} até ${r.ate_br}. Não cobro atraso nem removo até lá, e o cliente foi avisado.`);
    }
    if ((cmd === 'resolvido' || cmd === 'resolvi') && id) {
      await require('./extras').resolverChamado(id, 'whatsapp');
      return wa.enviarTexto(de, `Pedido de ajuda ${id} marcado como resolvido. O cliente foi avisado.`);
    }
    if ((cmd === 'aprovar' || cmd === 'recusar') && id) {
      const ex = require('./extras');
      const r = cmd === 'aprovar' ? await ex.aprovarSolicitacao(id) : await ex.recusarSolicitacao(id);
      return wa.enviarTexto(de, cmd === 'aprovar' ? `Pedido ${id} aprovado (${r.tipo}). O cliente foi avisado.` : `Pedido ${id} recusado. O cliente foi avisado.`);
    }
    if (cmd === 'pendentes' || cmd === 'resumo') {
      const a = acoesPendentes();
      const r = resumoFinanceiro(u.competenciaDe(u.hoje()));
      const linhas = [
        `*${rotuloCompetencia(r.competencia)}*: recebido R$ ${u.brl(r.recebido)} de R$ ${u.brl(r.previsto)} | custo R$ ${u.brl(r.custo)} | lucro R$ ${u.brl(r.lucro)}`,
        a.comprovantes.length ? `\n*Comprovantes:*\n${a.comprovantes.map((p) => `- ${p.nome} (${p.servico}) R$ ${u.brl(p.valor)} -> ok ${p.id}`).join('\n')}` : '',
        a.atrasados.length ? `\n*Atrasados:*\n${a.atrasados.map((p) => `- ${p.nome} (${p.servico}) ${p.dias_atraso}d`).join('\n')}` : '',
        a.remover.length ? `\n*Remover:*\n${a.remover.map((p) => `- ${p.nome} (${p.servico}) -> fora ${p.membro_id}`).join('\n')}` : '',
        a.adicionar.length ? `\n*Adicionar:*\n${a.adicionar.map((m) => `- ${m.nome} (${m.servico}) -> dentro ${m.membro_id}`).join('\n')}` : '',
        a.solicitacoes.length ? `\n*Pedidos:*\n${a.solicitacoes.map((x) => `- ${x.nome} (${x.servico}) ${x.tipo === 'pausa' ? `pausa ${x.meses}m` : 'cancelamento'} -> aprovar ${x.id}`).join('\n')}` : '',
        a.renovacoes.length ? `\n*Renovações:*\n${a.renovacoes.map((s) => `- ${s.nome} R$ ${u.brl(s.custo_mensal)} ${u.dataBR(s.data)}`).join('\n')}` : '',
      ];
      return wa.enviarTexto(de, linhas.filter(Boolean).join('\n'));
    }
    return wa.enviarTexto(de, 'Comandos:\n*resumo* - situação do mês\n*ok 12* - confirma o pagamento 12 (ou *ok 12 13* para vários de uma vez)\n*prazo 12 3* - dá 3 dias a mais ao pagamento 12 (o bot não cobra atraso nem remove até lá)\n*fora 5* - marca o membro 5 como removido do grupo\n*dentro 5* - marca o membro 5 como adicionado\n*aprovar 3* ou *recusar 3* - responde ao pedido 3 de pausa/cancelamento');
  } catch (e) {
    return wa.enviarTexto(de, `Erro: ${e.message}`);
  }
}

module.exports = {
  fazerBackup, backupDiario, avisarAdmin, sincronizarGrupo, eventoGrupo, registrarConexao, historicoConexao, autoGrupos, gerarMes, garantirMeses, confirmarPagamento, rotinaDiaria, painel, resumoFinanceiro,
  tratarMensagem, acoesPendentes, confirmarVarios, acharMembro, pagamentoAbertoDo, pagamentoCompleto, marcarAviso, rotuloCompetencia, primeiroNome, obterPix, obterPixIds, pixEstatico, conferirCobranca, conferirPixPendentes, vigiarWhatsApp, proximaRenovacao, cfg, T,
};
