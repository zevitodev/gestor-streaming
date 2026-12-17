// Área do cliente: entrada sem senha (código de 6 dígitos no WhatsApp), planos, histórico e Pix para pagar.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { q } = require('./db');
const n = require('./negocio');
const wa = require('./whatsapp');
const mp = require('./mercadopago');
const u = require('./util');
const ex = require('./extras');
const termos = require('./termos');

const SESSAO_DIAS = Math.max(1, Number(process.env.CLIENTE_SESSAO_DIAS) || 7);
const CODIGO_MIN = 10;
const COOKIE = 'vtsessao';
const hash = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
const iguais = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ativa = () => String(process.env.AREA_CLIENTE || 'sim').toLowerCase().startsWith('s');

// ---------- Limites de uso (em memória) ----------
const usos = new Map(); // chave -> [horários]
function limitar(chave, max, janelaMs) {
  const agora = Date.now();
  const lista = (usos.get(chave) || []).filter((t) => agora - t < janelaMs);
  if (lista.length >= max) { usos.set(chave, lista); return false; }
  lista.push(agora); usos.set(chave, lista); return true;
}
setInterval(() => { const a = Date.now(); for (const [k, l] of usos) { const v = l.filter((t) => a - t < 3600000); if (v.length) usos.set(k, v); else usos.delete(k); } }, 600000).unref();

// ---------- Utilidades ----------
const CABECALHOS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
function responder(res, status, obj) {
  res.writeHead(status, { ...CABECALHOS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function lerCookie(req, nome) {
  for (const par of String(req.headers.cookie || '').split(';')) {
    const i = par.indexOf('=');
    if (i > 0 && par.slice(0, i).trim() === nome) return par.slice(i + 1).trim();
  }
  return null;
}
const seguro = (req) => process.env.COOKIE_SEGURO === 'sim' || String(req.headers['x-forwarded-proto'] || '').startsWith('https');
function cookieSessao(req, valor, maxAge) {
  return `${COOKIE}=${valor}; Path=/cliente; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${seguro(req) ? '; Secure' : ''}`;
}
function sessaoDe(req) {
  const t = lerCookie(req, COOKIE);
  if (!t || !/^[a-f0-9]{64}$/.test(t)) return null;
  const s = q('SELECT * FROM cliente_sessoes WHERE token_hash = ?').get(hash(t));
  if (!s) return null;
  if (s.expira < new Date().toISOString()) { q('DELETE FROM cliente_sessoes WHERE token_hash = ?').run(s.token_hash); return null; }
  return s;
}
const aviso = (msg) => ({ ok: true, mensagem: msg });

// ---------- Entrada ----------
async function entrar(req, res, corpo, ip) {
  if (!limitar('ent-ip:' + ip, 12, 3600000)) return responder(res, 429, { erro: 'Muitas tentativas. Tente de novo mais tarde.' });
  const tel = u.normalizarTelefone(corpo.telefone);
  const generico = aviso('Se este número estiver cadastrado, enviamos um código de 6 dígitos para o seu WhatsApp.');
  if (tel.length < 12) return responder(res, 400, { erro: 'Digite o número com DDD, por exemplo 11 99999-8888.' });
  const membros = n.acharMembro(tel);
  const cad = membros.length ? null : ex.cadastroDe(tel);
  if (!membros.length && !cad) return responder(res, 404, { erro: 'Este número não tem cadastro. Confira o número digitado ou crie seu cadastro abaixo.', nao_cadastrado: true });
  const dest = membros.length ? membros[0].telefone : cad.telefone;
  const ultimo = q('SELECT criado_em FROM cliente_codigos WHERE telefone = ?').get(dest);
  if (ultimo && Date.now() - new Date(ultimo.criado_em).getTime() < 60000) return responder(res, 200, generico);
  if (!limitar('ent-tel:' + dest, 5, 3600000)) return responder(res, 200, generico);
  const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const agora = new Date();
  q(`INSERT INTO cliente_codigos (telefone, hash, expira, tentativas, criado_em) VALUES (?,?,?,0,?)
     ON CONFLICT(telefone) DO UPDATE SET hash = excluded.hash, expira = excluded.expira, tentativas = 0, criado_em = excluded.criado_em`)
    .run(dest, hash(`${dest}:${codigo}`), new Date(agora.getTime() + CODIGO_MIN * 60000).toISOString(), agora.toISOString());
  // Código vale poucos minutos: não vai para a fila de reenvio
  const r = await wa.semFila(() => wa.enviarTexto(dest, `Seu código de acesso ao painel do cliente: *${codigo}*\nEle vale por ${CODIGO_MIN} minutos. Não compartilhe com ninguém. Se não foi você, ignore esta mensagem.`), { prioridade: true });
  if (r && r.erro) console.error('Não consegui enviar o código de acesso:', r.erro);
  return responder(res, 200, generico);
}

function verificar(req, res, corpo, ip) {
  if (!limitar('ver-ip:' + ip, 40, 3600000)) return responder(res, 429, { erro: 'Muitas tentativas. Tente de novo mais tarde.' });
  const falha = () => responder(res, 400, { erro: 'Código inválido ou vencido. Peça um novo.' });
  const tel = u.normalizarTelefone(corpo.telefone);
  const codigo = String(corpo.codigo || '').replace(/\D/g, '');
  if (tel.length < 12 || codigo.length !== 6) return falha();
  const membros = n.acharMembro(tel);
  const cad = membros.length ? null : ex.cadastroDe(tel);
  if (!membros.length && !cad) return falha();
  const dest = membros.length ? membros[0].telefone : cad.telefone;
  const c = q('SELECT * FROM cliente_codigos WHERE telefone = ?').get(dest);
  if (!c || c.expira < new Date().toISOString() || c.tentativas >= 5) return falha();
  if (!iguais(c.hash, hash(`${dest}:${codigo}`))) {
    q('UPDATE cliente_codigos SET tentativas = tentativas + 1 WHERE telefone = ?').run(dest);
    return falha();
  }
  q('DELETE FROM cliente_codigos WHERE telefone = ?').run(dest); // código de uso único
  termos.confirmarNumero(dest); // o aceite feito no cadastro passa a valer: o número é mesmo da pessoa
  q('DELETE FROM cliente_sessoes WHERE expira < ?').run(new Date().toISOString());
  const token = crypto.randomBytes(32).toString('hex');
  const agora = new Date();
  q('INSERT INTO cliente_sessoes (token_hash, telefone, expira, criado_em) VALUES (?,?,?,?)')
    .run(hash(token), dest, new Date(agora.getTime() + SESSAO_DIAS * 86400000).toISOString(), agora.toISOString());
  res.setHeader('Set-Cookie', cookieSessao(req, token, SESSAO_DIAS * 86400));
  return responder(res, 200, { ok: true });
}

function sair(req, res) {
  const t = lerCookie(req, COOKIE);
  if (t) q('DELETE FROM cliente_sessoes WHERE token_hash = ?').run(hash(t));
  res.setHeader('Set-Cookie', cookieSessao(req, '', 0));
  return responder(res, 200, { ok: true });
}

// ---------- Dados do cliente ----------
const maxAntecipar = () => Math.min(12, Math.max(1, Math.round(Number(process.env.ANTECIPAR_MAX_MESES)) || 6));

const acessoLiberado = ex.acessoLiberado;

// Próximos meses que o cliente pode adiantar (depois do mês atual, pulando os já pagos)
function proximosDe(m, limite = maxAntecipar()) {
  const atual = u.competenciaDe(u.hoje());
  const existentes = new Map(q('SELECT * FROM pagamentos WHERE membro_id = ? AND competencia > ?').all(m.id, atual).map((p) => [p.competencia, p]));
  const lista = []; let comp = atual;
  for (let i = 0; i < 36 && lista.length < limite; i++) {
    comp = u.somarMes(comp, 1);
    if (m.pausa_de && m.pausado_ate && comp >= m.pausa_de && comp <= m.pausado_ate) continue; // meses pausados não são cobrados
    if (m.encerra_em && u.dataNoMes(comp, m.dia_vencimento) >= m.encerra_em) break;            // depois do cancelamento não há o que adiantar
    const ja = existentes.get(comp);
    if (ja && ja.status !== 'pendente') continue; // pago, isento ou com comprovante em conferência
    lista.push({ competencia: comp, rotulo: n.rotuloCompetencia(comp), vencimento: ja ? ja.vencimento : u.dataNoMes(comp, m.dia_vencimento), valor: ja ? ja.valor : m.valor, id: ja ? ja.id : null });
  }
  return lista;
}
// O que já é devido: mensalidades em aberto do mês atual e de meses anteriores
const devidosDe = (m) => q("SELECT * FROM pagamentos WHERE membro_id = ? AND status = 'pendente' AND competencia <= ? ORDER BY competencia").all(m.id, u.competenciaDe(u.hoje()));

// Quem está no mesmo plano e como está o mês atual de cada um (só primeiro nome, sem telefone).
// Nunca mostra "Atrasado" de outra pessoa: expor a inadimplência de alguém aos colegas é cobrança vexatória
// (CDC, art. 42) e dado desnecessário (LGPD). Para os outros, o que não está pago aparece só como "Em aberto".
function colegasDe(m, competencia, hoje) {
  if (String(process.env.MOSTRAR_MEMBROS || 'sim').toLowerCase() === 'nao') return [];
  const lista = q('SELECT * FROM membros WHERE servico_id = ? AND ativo = 1 AND no_grupo = 1').all(m.servico_id);
  return lista.map((x) => {
    const p = q('SELECT status, vencimento FROM pagamentos WHERE membro_id = ? AND competencia = ?').get(x.id, competencia);
    return { nome: n.primeiroNome(x.nome), voce: x.id === m.id, situacao: situacaoColega(p, x.id === m.id, hoje) };
  }).sort((a, b) => (b.voce - a.voce) || a.nome.localeCompare(b.nome, 'pt-BR'));
}
function situacaoColega(p, voce, hoje) {
  if (!p) return 'sem';
  if (p.status === 'pago' || p.status === 'isento') return 'pago';
  if (p.status === 'comprovante') return 'conferencia';
  return voce && p.vencimento < hoje ? 'atrasado' : 'pendente';
}

function dadosDe(sessao) {
  const membros = n.acharMembro(sessao.telefone);
  const hoje = u.isoData(u.hoje());
  const competenciaAtual = u.competenciaDe(u.hoje());
  const ids = membros.map((m) => m.id);
  const nomePor = new Map(membros.map((m) => [m.id, m]));
  const marcas = ids.map(() => '?').join(',');
  const pgs = ids.length ? q(`SELECT * FROM pagamentos WHERE membro_id IN (${marcas}) AND competencia <= ? ORDER BY vencimento DESC, id DESC LIMIT 60`).all(...ids, competenciaAtual) : [];
  const linha = (p) => ({ id: p.id, servico: nomePor.get(p.membro_id).servico, competencia: n.rotuloCompetencia(p.competencia), valor: p.valor, vencimento: p.vencimento, status: p.status, pago_em: p.pago_em, atrasado: ['pendente', 'comprovante'].includes(p.status) && p.vencimento < hoje });
  // "A pagar": a mensalidade em aberto mais antiga de cada plano (mesmo critério do bot)
  const abertos = membros.map((m) => n.pagamentoAbertoDo(m.id)).filter(Boolean).sort((a, b) => a.vencimento.localeCompare(b.vencimento)).map(linha);

  // Economia em relação ao preço individual oficial (informado por você no cadastro do grupo)
  let economiaTotal = 0; let economiaMes = 0; let temPreco = false;
  const planos = membros.map((m) => {
    const sv = q('SELECT preco_oficial, login, senha, link_convite, contas FROM servicos WHERE id = ?').get(m.servico_id) || {};
    const individual = Number(sv.preco_oficial) || 0;
    let economiaPlano = 0;
    if (individual > 0) {
      temPreco = true;
      economiaPlano = Math.max(0, Math.round((individual - m.valor) * 100) / 100);
      economiaMes += economiaPlano;
      for (const p of q("SELECT valor, avisos FROM pagamentos WHERE membro_id = ? AND status = 'pago' AND competencia <= ?").all(m.id, competenciaAtual)) {
        let taxa = 0; try { taxa = Number(JSON.parse(p.avisos || '{}').taxa) || 0; } catch {}
        economiaTotal += Math.max(0, individual - (p.valor - taxa));
      }
    }
    const temAcesso = !!(ex.contasDe(sv).length || sv.link_convite);
    const liberado = acessoLiberado(m);
    const devidos = devidosDe(m);
    return {
      id: m.id, servico: m.servico, valor: m.valor, dia_vencimento: m.dia_vencimento,
      colegas: colegasDe(m, competenciaAtual, hoje),
      pedido: ex.pedidoDe(ex.pedidoAberto(m.id)),
      chamado: (() => { const c = ex.chamadoAberto(m.id); return c ? { categoria: ex.CATEGORIAS_CHAMADO[c.categoria] || '', desde: u.dataBR(String(c.criado_em).slice(0, 10)) } : null; })(),
      prazo_ate: (() => { const d_ = devidos.find((p) => p.prorrogado_ate && p.prorrogado_ate >= hoje); return d_ ? u.dataBR(d_.prorrogado_ate) : null; })(),
      multa: (() => { const r = devidos.map((p) => { try { return Number(JSON.parse(p.avisos || '{}').multa) || 0; } catch { return 0; } }).reduce((t, x) => t + x, 0); return r > 0 ? r : null; })(),
      pausa: m.pausa_de && m.pausado_ate && m.pausado_ate >= competenciaAtual ? { de: n.rotuloCompetencia(m.pausa_de), ate: n.rotuloCompetencia(m.pausado_ate), agora: ex.pausadoAgora(m) } : null,
      encerra_em: m.encerra_em ? u.dataBR(m.encerra_em) : null,
      aguardando_pagamento: !!m.aguarda_pagamento && !acessoLiberado(m),
      prazo_pagamento: m.aguarda_pagamento ? u.dataBR(u.isoData(new Date(new Date(String(m.criado_em).replace(' ', 'T')).getTime() + ex.prazoCadastro() * 86400000))) : null,
      em_atraso: ex.temAtraso(m.id),
      individual: individual || null, economia_mes: economiaPlano,
      so_link: !!sv.link_convite && !ex.contasDe(sv).length,
      tem_acesso: temAcesso && liberado, acesso_bloqueado: temAcesso && !liberado,
      devido: Math.round(devidos.reduce((t, p) => t + Number(p.valor), 0) * 100) / 100,
      proximos: proximosDe(m).map((x) => ({ rotulo: x.rotulo, vencimento: x.vencimento, valor: x.valor })),
    };
  });
  return {
    max_pausa: ex.maxPausa(),
    categorias_chamado: ex.CATEGORIAS_CHAMADO,
    antecipar_descontos: ex.tabelaAntecipar(),
    indicacao: ex.indicacaoPct() ? ex.indicacoesDe(sessao.telefone) : null,
    nome: n.primeiroNome(ex.nomeDe(sessao.telefone) || ''),
    cadastro_auto: ex.cadastroAutomatico(),
    prazo_dias: ex.prazoCadastro(),
    streamings: ex.streamingsPara(sessao.telefone),
    planos,
    economia: temPreco ? { total: Math.round(economiaTotal * 100) / 100, por_mes: Math.round(economiaMes * 100) / 100 } : null,
    abertos,
    historico: pgs.filter((p) => !(abertos.some((a) => a.id === p.id))).slice(0, 18).map(linha),
    pix_auto: mp.ativo(),
  };
}

// Login e senha só saem quando o cliente pede, e só para quem ainda tem acesso
function acessoDe(sessao, corpo) {
  const m = n.acharMembro(sessao.telefone).find((x) => x.id === Number(corpo.membro_id));
  if (!m) throw new Error('Plano não encontrado');
  if (!acessoLiberado(m)) throw new Error('Regularize o pagamento para ver o acesso.');
  const sv = q('SELECT login, senha, link_convite, senha_alterada_em, contas FROM servicos WHERE id = ?').get(m.servico_id) || {};
  const contas = ex.contasDe(sv);
  if (!contas.length && !sv.link_convite) throw new Error('O acesso deste plano ainda não foi cadastrado. Fale com o responsável.');
  return { servico: m.servico, contas, login: sv.login || '', senha: require('./cripto').dec(sv.senha) || '', link_convite: require('./cripto').dec(sv.link_convite) || '', senha_atualizada_em: sv.senha_alterada_em ? u.dataBR(sv.senha_alterada_em.slice(0, 10)) : null };
}

async function gerarPix(sessao, corpo) {
  const membros = n.acharMembro(sessao.telefone);
  const meus = new Map(membros.map((m) => [m.id, m]));
  let alvo = [];
  const ant = corpo.antecipar && typeof corpo.antecipar === 'object' ? corpo.antecipar : null;
  const pedidos = ant ? Object.entries(ant).map(([mid, k]) => [Number(mid), Math.floor(Number(k))]).filter(([, k]) => k > 0) : [];
  if (pedidos.length) {
    // Em aberto (mês atual e atrasados) + os próximos meses que o cliente escolheu adiantar
    const novas = q('INSERT OR IGNORE INTO pagamentos (membro_id, competencia, valor, vencimento) VALUES (?,?,?,?)');
    for (const [mid, k] of pedidos) {
      const m = meus.get(mid);
      if (!m) throw new Error('Plano não encontrado');
      if (k > maxAntecipar()) throw new Error(`Você pode adiantar no máximo ${maxAntecipar()} meses.`);
      ex.restaurarAntecipar(m.id);
      const prox = proximosDe(m).slice(0, k);
      if (prox.length < k) throw new Error('Não dá para adiantar essa quantidade de meses.');
      for (const x of prox) if (!x.id) novas.run(m.id, x.competencia, m.valor, x.vencimento);
      const idsFuturos = prox.map((x) => x.competencia);
      alvo.push(...devidosDe(m));
      const pct = ex.descontoAntecipar(k);
      for (const c of idsFuturos) { let r = q("SELECT * FROM pagamentos WHERE membro_id = ? AND competencia = ? AND status = 'pendente'").get(m.id, c); if (r) { if (pct > 0) r = ex.aplicarDescontoAntecipar(r, m.valor, pct); alvo.push(r); } }
    }
  } else if (Array.isArray(corpo.ids) && corpo.ids.length) {
    const ids = [...new Set(corpo.ids.map(Number))];
    alvo = ids.map((id) => q('SELECT * FROM pagamentos WHERE id = ?').get(id));
    if (alvo.some((p) => !p || !meus.has(p.membro_id) || p.status !== 'pendente')) throw new Error('Pagamento inválido');
  } else alvo = membros.map((m) => n.pagamentoAbertoDo(m.id)).filter((p) => p && p.status === 'pendente');
  alvo = [...new Map(alvo.map((p) => [p.id, p])).values()];
  if (!alvo.length) throw new Error('Não há nada para pagar agora.');
  const ps = alvo.map((p) => ({ ...p, servico: meus.get(p.membro_id).servico }));
  const total = Math.round(ps.reduce((t, p) => t + Number(p.valor), 0) * 100) / 100;
  const pix = await n.obterPixIds(ps);
  if (ps.length > 1) { const grupo = ps.map((p) => p.id).sort((a, b) => a - b).join(','); for (const p of ps) n.marcarAviso(p, null, { grupo }); }
  return { total, pix, ids: ps.map((p) => p.id), itens: ps.map((p) => ({ servico: p.servico, competencia: n.rotuloCompetencia(p.competencia), valor: p.valor })) };
}

// Situação de um Pix já mostrado na tela: a tela pergunta de poucos em poucos segundos se já foi pago
const ultimaConferencia = new Map();
async function statusPix(sessao, consulta) {
  const meus = new Set(n.acharMembro(sessao.telefone).map((m) => m.id));
  const ids = [...new Set(String(consulta.ids || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 40);
  if (!ids.length) throw new Error('Pagamentos inválidos');
  const ler = () => ids.map((id) => q('SELECT id, membro_id, status, valor FROM pagamentos WHERE id = ?').get(id));
  let linhas = ler();
  if (linhas.some((p) => !p || !meus.has(p.membro_id))) throw new Error('Pagamentos inválidos');
  if (linhas.some((p) => p.status !== 'pago') && mp.ativo()) {
    // pergunta ao Mercado Pago (no máximo a cada 6 s por cobrança), sem esperar a rotina automática
    const chave = ids.slice().sort((a, b) => a - b).join(',');
    for (const c of q("SELECT * FROM pix_cobrancas WHERE status = 'aberta' AND COALESCE(pagamento_ids, CAST(pagamento_id AS TEXT)) = ?").all(chave)) {
      if (Date.now() - (ultimaConferencia.get(c.id) || 0) < 6000) continue;
      ultimaConferencia.set(c.id, Date.now());
      try { await n.conferirCobranca(c); } catch (e) { console.error('Erro ao conferir Pix pela área do cliente:', e.message); }
    }
    if (ultimaConferencia.size > 500) ultimaConferencia.clear();
    linhas = ler();
  }
  const pagos = linhas.filter((p) => p.status === 'pago');
  return { pago: pagos.length === linhas.length, em_conferencia: linhas.some((p) => p.status === 'comprovante'),
    pagos: pagos.map((p) => p.id), valores: pagos.map((p) => ({ id: p.id, valor: p.valor })) };
}

// Criar cadastro (público, com limites). A pessoa só vê streamings e entra depois de confirmar o número com o código no WhatsApp.
function criarCadastro(req, res, corpo, ip) {
  if (!limitar('cad-ip:' + ip, 5, 3600000)) return responder(res, 429, { erro: 'Muitos cadastros deste endereço. Tente de novo mais tarde.' });
  const tel = u.normalizarTelefone(corpo.telefone);
  if (tel.length >= 12 && !limitar('cad-tel:' + tel, 3, 86400000)) return responder(res, 200, { ok: true });
  const t = termos.atual();
  if (t && Number(corpo.aceite_termos) !== t.versao) return responder(res, 400, { erro: corpo.aceite_termos ? 'Os termos foram atualizados. Leia a versão nova e aceite de novo.' : 'Leia e aceite os termos de uso para continuar.', termos: true });
  const r = ex.criarCadastro({ nome: corpo.nome, telefone: tel, indicado_por: corpo.indicado_por });
  if (t && r.ok) termos.registrar({ telefone: tel, nome: corpo.nome, versao: t.versao, ip, navegador: req.headers['user-agent'], origem: 'cadastro', verificado: false });
  return responder(res, 200, { ok: true, existe: !!r.existe });
}

// Escolher um streaming: entrar no plano (se há vaga) ou na lista de espera
async function escolherStreaming(sessao, corpo) {
  const tel = sessao.telefone;
  const id = Number(corpo.servico_id);
  const acao = corpo.acao;
  if (acao === 'entrar') {
    if (!termos.aceitou(tel)) { const e = new Error('Aceite os termos de uso antes de entrar no grupo.'); e.termos = true; throw e; }
    const r = await ex.entrarNoPlano(tel, id); return { ok: true, id: r.id };
  }
  if (acao === 'espera') { ex.entrarNaEspera(tel, id); return { ok: true }; }
  if (acao === 'sair-espera') { ex.sairDaEspera(tel, id); return { ok: true }; }
  throw new Error('Ação inválida');
}

// ---------- Roteador ----------
const ARQUIVOS = { '/cliente/': ['index.html', 'text/html; charset=utf-8'], '/cliente/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/cliente/qr.js': ['qr.js', 'text/javascript; charset=utf-8'], '/cliente/estilo.css': ['estilo.css', 'text/css; charset=utf-8'],
  '/cliente/previa.jpg': ['previa.jpg', 'image/jpeg'], '/cliente/icone.png': ['icone.png', 'image/png'] };

// Endereço público do site, para a prévia do link (WhatsApp exige endereço completo na imagem).
// Usa URL_PUBLICA do .env; sem ela, o endereço pelo qual o site foi aberto (só se tiver formato de domínio válido).
function origemPublica(req) {
  const env = String(process.env.URL_PUBLICA || '').trim();
  if (env) { try { return new URL(env).origin; } catch { /* segue */ } }
  const host = String(req.headers.host || '');
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return '';
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'http' ? 'http' : 'https';
  return `${proto}://${host}`;
}
const escAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

async function tratar(req, res, url, { lerCorpo, ipDe, PUBLIC }) {
  if (!ativa()) { res.writeHead(404, CABECALHOS); return res.end('não encontrado'); }
  if (url.pathname === '/cliente') { res.writeHead(301, { Location: '/cliente/' }); return res.end(); }
  const arq = ARQUIVOS[url.pathname];
  if (arq && req.method === 'GET') {
    return fs.readFile(path.join(PUBLIC, 'cliente', arq[0]), (err, dados) => {
      if (err) { res.writeHead(404, CABECALHOS); return res.end('não encontrado'); }
      if (arq[0] === 'index.html') dados = Buffer.from(dados.toString().replaceAll('%ORIGEM%', escAttr(origemPublica(req))));
      const imagem = arq[1].startsWith('image/');
      res.writeHead(200, { ...CABECALHOS, 'Content-Type': arq[1], 'Cache-Control': imagem ? 'public, max-age=86400' : 'no-cache' });
      res.end(dados);
    });
  }
  if (!url.pathname.startsWith('/cliente/api/')) { res.writeHead(404, CABECALHOS); return res.end('não encontrado'); }
  const rota = url.pathname.slice('/cliente/api/'.length);
  const ip = ipDe(req);
  try {
    if (req.method === 'POST') {
      if (!/^application\/json/i.test(req.headers['content-type'] || '')) return responder(res, 415, { erro: 'Requisição inválida' });
      const origem = req.headers.origin;
      if (origem) { try { if (new URL(origem).host !== req.headers.host) return responder(res, 403, { erro: 'Origem não permitida' }); } catch { return responder(res, 403, { erro: 'Origem não permitida' }); } }
    }
    const corpo = req.method === 'POST' ? JSON.parse((await lerCorpo(req)).toString() || '{}') : {};
    if (rota === 'entrar' && req.method === 'POST') return await entrar(req, res, corpo, ip);
    if (rota === 'verificar' && req.method === 'POST') return verificar(req, res, corpo, ip);
    if (rota === 'sair' && req.method === 'POST') return sair(req, res);
    if (rota === 'cadastro' && req.method === 'POST') return criarCadastro(req, res, corpo, ip);
    if (rota === 'termos' && req.method === 'GET') {
      const t = termos.atual();
      return responder(res, 200, t ? { versao: t.versao, texto: t.texto, publicado_em: t.criado_em } : { versao: null });
    }
    const sessao = sessaoDe(req);
    if (!sessao) return responder(res, 401, { erro: 'Sessão expirada. Entre de novo.' });
    if (rota === 'eu' && req.method === 'GET') {
      const t = termos.atual();
      return responder(res, 200, { ...dadosDe(sessao), termos: t ? { versao: t.versao, pendente: !termos.aceitou(sessao.telefone, t.versao) } : null });
    }
    if (rota === 'termos/aceitar' && req.method === 'POST') {
      if (!limitar('termos:' + sessao.token_hash, 10, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      const m = n.acharMembro(sessao.telefone)[0]; const c = m ? null : ex.cadastroDe(sessao.telefone);
      return responder(res, 200, termos.registrar({ telefone: sessao.telefone, nome: m ? m.nome : c && c.nome, versao: corpo.versao, ip, navegador: req.headers['user-agent'], origem: 'area', verificado: true }) || { ok: true });
    }
    if (rota === 'acesso' && req.method === 'POST') {
      if (!limitar('acesso:' + sessao.token_hash, 30, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      return responder(res, 200, acessoDe(sessao, corpo));
    }
    if (rota === 'status' && req.method === 'GET') {
      if (!limitar('status:' + sessao.token_hash, 1500, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      return responder(res, 200, await statusPix(sessao, Object.fromEntries(url.searchParams)));
    }
    if (rota === 'pedido' && req.method === 'POST') {
      if (!limitar('pedido:' + sessao.token_hash, 10, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      const m = n.acharMembro(sessao.telefone).find((x) => x.id === Number(corpo.membro_id));
      if (!m) throw new Error('Plano não encontrado');
      await ex.criarSolicitacao(m.id, corpo.tipo, corpo.meses, corpo.motivo);
      return responder(res, 200, { ok: true });
    }
    if (rota === 'chamado' && req.method === 'POST') {
      if (!limitar('chamado:' + sessao.token_hash, 5, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      const m = n.acharMembro(sessao.telefone).find((x) => x.id === Number(corpo.membro_id));
      if (!m) throw new Error('Plano não encontrado');
      ex.criarChamado(m.id, String(corpo.categoria || ''), corpo.texto);
      return responder(res, 200, { ok: true });
    }
    if (rota === 'pedido/retirar' && req.method === 'POST') {
      const m = n.acharMembro(sessao.telefone).find((x) => x.id === Number(corpo.membro_id));
      if (!m) throw new Error('Plano não encontrado');
      ex.retirarSolicitacao(m.id);
      return responder(res, 200, { ok: true });
    }
    if (rota === 'streaming' && req.method === 'POST') {
      if (!limitar('stream:' + sessao.token_hash, 20, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      if (corpo.acao === 'entrar' && !limitar('entrar-tel:' + sessao.telefone, 3, 86400000)) return responder(res, 429, { erro: 'Você já fez vários pedidos hoje. Fale com o responsável.' });
      return responder(res, 200, await escolherStreaming(sessao, corpo));
    }
    if (rota === 'pix' && req.method === 'POST') {
      if (!limitar('pix:' + sessao.token_hash, 30, 3600000)) return responder(res, 429, { erro: 'Muitos pedidos. Tente de novo mais tarde.' });
      return responder(res, 200, await gerarPix(sessao, corpo));
    }
    return responder(res, 404, { erro: 'não encontrado' });
  } catch (e) {
    return responder(res, 400, { erro: e.message || 'Erro', termos: !!(e.termos || e.termosDesatualizados) || undefined });
  }
}

module.exports = { tratar, situacaoColega };
