// Servidor: painel + API + webhook do WhatsApp. Rode com: node src/server.js
require('./env');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { q, transacao, getConfig, DATA_DIR } = require('./db');
const mp = require('./mercadopago');
const n = require('./negocio');
const ex = require('./extras');
const cripto = require('./cripto');
const at = require('./atividade');
const monitor = require('./monitor');
const wa = require('./whatsapp');
const u = require('./util');
const cliente = require('./cliente');

const PORTA = Number(process.env.PORTA || 3000);
const PUBLIC = path.join(__dirname, '..', 'public');
const USUARIO = process.env.PAINEL_USUARIO || 'admin';
const SENHA = process.env.PAINEL_SENHA;
if (!SENHA) console.warn('ATENÇÃO: defina PAINEL_SENHA no arquivo .env');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf', '.ico': 'image/x-icon' };

function json(res, status, obj) {
  if (res.papel === 'ajudante' && status === 200) obj = sanearAjudante(res.caminho, obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function lerCorpo(req) {
  return new Promise((ok, falha) => {
    const partes = []; let tam = 0;
    req.on('data', (c) => { tam += c.length; if (tam > 2e6) { falha(new Error('corpo grande demais')); req.destroy(); } else partes.push(c); });
    req.on('end', () => ok(Buffer.concat(partes)));
    req.on('error', falha);
  });
}
// Devolve o papel de quem entrou: 'admin' (você), 'ajudante' (acesso limitado) ou null
const AJ_USUARIO = process.env.AJUDANTE_USUARIO || '';
const AJ_SENHA = process.env.AJUDANTE_SENHA || '';
const AJUDANTE_ATIVO = !!(AJ_USUARIO && AJ_SENHA && !(AJ_USUARIO === USUARIO && AJ_SENHA === SENHA));
const digCred = (a, b) => crypto.createHash('sha256').update(`${a}:${b}`).digest();
function papelDe(usr, senha) {
  if (!SENHA) return null;
  const x = digCred(usr, senha);
  const ehAdmin = crypto.timingSafeEqual(x, digCred(USUARIO, SENHA));
  const ehAjud = AJUDANTE_ATIVO && crypto.timingSafeEqual(x, digCred(AJ_USUARIO, AJ_SENHA));
  return ehAdmin ? 'admin' : ehAjud ? 'ajudante' : null;
}
// Sessão por cookie assinado: papel.validade.assinatura. Trocar a senha invalida todas as sessões; "Sair" invalida a sessão daquele navegador.
const SESSAO_MS = 7 * 24 * 3600 * 1000;
const chaveSessao = () => crypto.createHash('sha256').update(`${USUARIO}:${SENHA}|${AJ_USUARIO}:${AJ_SENHA}|sessao-v1`).digest();
const assinar = (txt) => crypto.createHmac('sha256', chaveSessao()).update(txt).digest('base64url');
const criarSessao = (papel) => { const base = `${papel}.${Date.now() + SESSAO_MS}`; return `${base}.${assinar(base)}`; };
const hashSessao = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
function cookieDoPainel(req) {
  const m = /(?:^|;\s*)gs_sessao=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
// "Sair" guarda o hash do cookie até ele vencer: uma cópia do cookie deixa de funcionar
function revogarSessao(valor) {
  if (!valor) return;
  const exp = Number(String(valor).split('.')[1]) || Date.now() + SESSAO_MS;
  q('INSERT OR IGNORE INTO painel_revogadas (hash, expira) VALUES (?, ?)').run(hashSessao(valor), exp);
}
setInterval(() => { try { q('DELETE FROM painel_revogadas WHERE expira < ?').run(Date.now()); } catch {} }, 6 * 3600 * 1000).unref();
function sessaoDe(req) {
  const valor = cookieDoPainel(req);
  if (!valor || !SENHA) return null;
  const [papel, exp, ass] = valor.split('.');
  if (!papel || !exp || !ass) return null;
  const esperado = assinar(`${papel}.${exp}`);
  if (ass.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(ass), Buffer.from(esperado))) return null;
  if (Date.now() > Number(exp)) return null;
  if (papel === 'ajudante' && !AJUDANTE_ATIVO) return null;
  if (q('SELECT 1 FROM painel_revogadas WHERE hash = ?').get(hashSessao(valor))) return null;
  return papel === 'admin' || papel === 'ajudante' ? papel : null;
}
const cookieSessao = (req, valor, maxAge) => `gs_sessao=${valor}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${(req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted) ? '; Secure' : ''}`;
function autorizado(req) {
  const daSessao = sessaoDe(req);
  if (daSessao) return daSessao;
  const h = req.headers.authorization || '';
  if (!SENHA || !h.startsWith('Basic ')) return null;
  const [usr, ...resto] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return papelDe(usr, resto.join(':'));
}
// O que o ajudante pode fazer: dia a dia (pagamentos, membros, pedidos). Nada de senhas, custos, lucro, textos, backup, WhatsApp.
const PERMITIDO_AJUDANTE = [
  ['GET', /^\/api\/(painel|pagamentos|membros|servicos|espera|solicitacoes|chamados|indicacoes)$/],
  ['GET', /^\/api\/pagamentos\/\d+\/pix$/],
  ['POST', /^\/api\/pagamentos\/\d+\/(confirmar|status|cobrar)$/],
  ['POST', /^\/api\/pix\/conferir$/],
  ['POST', /^\/api\/membros$/], ['PUT', /^\/api\/membros\/\d+$/],
  ['POST', /^\/api\/membros\/\d+\/(grupo|sincronizar|convite)$/],
  ['POST', /^\/api\/espera$/], ['POST', /^\/api\/espera\/\d+\/(avisar|status)$/], ['DELETE', /^\/api\/espera\/\d+$/],
  ['POST', /^\/api\/solicitacoes\/\d+\/(aprovar|recusar)$/],
  ['POST', /^\/api\/chamados\/\d+\/resolver$/],
];
const ajudantePode = (m, p) => PERMITIDO_AJUDANTE.some(([mm, re]) => mm === m && re.test(p));
// Tira do que vai para o ajudante tudo que é senha, convite, custo e lucro
function sanearAjudante(caminho, d) {
  const sv = (s) => { const { senha, login, contas, link_convite, custo_mensal, custo, lucro_previsto, preco_oficial, renovacao, ...resto } = s; return resto; };
  if (caminho === '/api/servicos') return d.map(sv);
  if (caminho === '/api/painel') {
    const { custo, lucro, lucro_previsto, ...resumo } = d.resumo;
    return { ...d, resumo, historico: [], backup_email: null, indicadores: null, servicos: d.servicos.map(sv), acoes: { ...d.acoes, renovacoes: [] } };
  }
  return d;
}
// ---------- Proteção contra tentativas de senha ----------
// Depois de 8 senhas erradas, o endereço fica bloqueado por 15 minutos.
const falhas = new Map(); // ip -> { n, ate }
const MAX_FALHAS = 8, JANELA_MS = 15 * 60 * 1000;
function ipDe(req) {
  const r = req.socket.remoteAddress || '';
  // Atrás do Caddy a conexão chega de um endereço interno; aí vale o IP real que ele informa
  const interno = /^(::1$|127\.|::ffff:127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::ffff:(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/i.test(r);
  const x = req.headers['x-forwarded-for'];
  return interno && x ? String(x).split(',')[0].trim() : r;
}
function bloqueado(ip) { const f = falhas.get(ip); return !!f && f.n >= MAX_FALHAS && Date.now() < f.ate; }
function registrarFalha(ip) {
  const agora = Date.now(); let f = falhas.get(ip);
  if (!f || agora > f.ate) f = { n: 0, ate: agora + JANELA_MS };
  f.n++; if (f.n >= MAX_FALHAS) f.ate = agora + JANELA_MS;
  falhas.set(ip, f);
}
setInterval(() => { const agora = Date.now(); for (const [ip, f] of falhas) if (agora > f.ate) falhas.delete(ip); }, 60 * 60 * 1000).unref();

// Comprovantes vêm de clientes: só imagem/PDF com nome gerado pelo sistema, sem execução de nada no navegador.
// Arquivos antigos com outra extensão (de antes desta proteção) saem só como download.
function servirComprovante(res, nome) {
  const arquivo = path.join(DATA_DIR, 'comprovantes', path.basename(nome));
  const ext = path.extname(arquivo).slice(1).toLowerCase();
  const seguro = u.nomeComprovanteValido(path.basename(nome)) && u.COMPROVANTE_TIPOS[ext];
  fs.readFile(arquivo, (err, dados) => {
    if (err) return json(res, 404, { erro: 'não encontrado' });
    res.writeHead(200, {
      'Content-Type': seguro ? u.COMPROVANTE_TIPOS[ext] : 'application/octet-stream',
      'Content-Disposition': `${seguro ? 'inline' : 'attachment'}; filename="${path.basename(arquivo).replace(/[^\w.-]/g, '_')}"`,
      'X-Content-Type-Options': 'nosniff',
      // PDF fica sem "sandbox" porque o leitor de PDF do Chrome se recusa a abrir assim; ele já é isolado do site
      ...(ext === 'pdf' && seguro ? {} : { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(dados);
  });
}
function servirArquivo(res, arquivo) {
  fs.readFile(arquivo, (err, dados) => {
    if (err) return json(res, 404, { erro: 'não encontrado' });
    if (arquivo.endsWith('.html') && !/^\s*<!doctype/i.test(dados.toString('utf8', 0, 50))) {
      dados = Buffer.concat([Buffer.from('<!doctype html><html lang="pt-BR"><meta charset="utf-8">\n'), dados]);
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(arquivo).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(dados);
  });
}

// ---------- Validação simples ----------
function num(v, padrao = 0) { const x = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : padrao; }
function dia(v) { return Math.min(31, Math.max(1, Math.round(num(v, 1)))); }
function linkConvite(v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (v.length > 500 || !/^https:\/\/[^\s<>"']+$/i.test(v)) throw new Error('O link de convite deve começar com https:// e não ter espaços.');
  return v;
}
function valorMembro(v) {
  const x = num(v);
  if (!(x > 0) || x > 1000) throw new Error('Informe o valor mensal cobrado de cada membro (maior que zero).');
  return Math.round(x * 100) / 100;
}
// Várias contas por grupo (ex.: 4 streamings juntos, cada um com a sua senha). O login/senha antigos acompanham a primeira conta.
function contasDoCorpo(b) {
  let lista = Array.isArray(b.contas) ? b.contas : [{ nome: '', login: b.login, senha: b.senha }];
  lista = lista.map((c) => ({ nome: String(c.nome || '').trim().slice(0, 40), login: String(c.login || '').trim().slice(0, 120), senha: String(c.senha || '').slice(0, 120) })).filter((c) => c.login || c.senha);
  if (lista.length > 10) throw new Error('Máximo de 10 contas por grupo.');
  return { contas: lista, login: lista[0] ? lista[0].login : '', senha: lista[0] ? lista[0].senha : '' };
}
const contasParaBanco = (l) => JSON.stringify(l.map((c) => ({ nome: c.nome, login: c.login, senha: cripto.enc(c.senha) })));
function servicoDe(b) {
  if (!String(b.nome || '').trim()) throw new Error('Informe o nome do grupo');
  return { nome: b.nome.trim(), plataforma: (b.plataforma || '').trim(), custo_mensal: num(b.custo_mensal), dia_cobranca: dia(b.dia_cobranca),
    vagas: Math.max(1, Math.round(num(b.vagas, 4))), ...contasDoCorpo(b), valor_membro: valorMembro(b.valor_membro), preco_oficial: Math.max(0, num(b.preco_oficial)) || null,
    observacao: b.observacao || '', grupo_jid: b.grupo_jid || null, link_convite: linkConvite(b.link_convite) };
}
function membroDe(b) {
  if (!String(b.nome || '').trim()) throw new Error('Informe o nome');
  const telefone = u.normalizarTelefone(b.telefone);
  if (telefone.length < 12) throw new Error('Telefone inválido. Use DDD + número, ex: 11 99999-8888');
  if (!q('SELECT id FROM servicos WHERE id = ?').get(Number(b.servico_id))) throw new Error('Escolha o grupo');
  return { nome: b.nome.trim(), telefone, servico_id: Number(b.servico_id), valor: num(b.valor), dia_vencimento: dia(b.dia_vencimento),
    no_grupo: b.no_grupo === false || b.no_grupo === 0 ? 0 : 1, observacao: b.observacao || '' };
}

// ---------- Rotas da API ----------
async function api(req, res, url, corpo) {
  const m = req.method;
  const p = url.pathname.replace(/\/+$/, '');
  const id = Number((p.match(/\/(\d+)(\/|$)/) || [])[1]);

  const org = res.papel === 'ajudante' ? 'ajudante' : 'painel';
  if (m === 'GET' && p === '/api/painel') return json(res, 200, { ...n.painel(url.searchParams.get('competencia')), papel: res.papel || 'admin', ajudante_ativo: AJUDANTE_ATIVO, antecipar_descontos: ex.tabelaAntecipar() });

  if (p === '/api/servicos' && m === 'GET') return json(res, 200, q('SELECT * FROM servicos WHERE ativo = 1 ORDER BY nome').all().map((x) => ({ ...x, senha: cripto.dec(x.senha), contas: ex.contasDe(x), link_convite: cripto.dec(x.link_convite) })));
  if (p === '/api/servicos' && m === 'POST') {
    const s = servicoDe(corpo);
    const r = q('INSERT INTO servicos (nome, plataforma, custo_mensal, dia_cobranca, vagas, login, senha, preco_oficial, observacao, grupo_jid, link_convite, contas, valor_membro) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(s.nome, s.plataforma, s.custo_mensal, s.dia_cobranca, s.vagas, s.login, cripto.enc(s.senha), s.preco_oficial, s.observacao, s.grupo_jid, cripto.enc(s.link_convite), contasParaBanco(s.contas), s.valor_membro);
    n.garantirMeses();
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }
  if (/^\/api\/servicos\/\d+$/.test(p) && m === 'PUT') {
    const s = servicoDe(corpo);
    const antes = q('SELECT * FROM servicos WHERE id = ?').get(id);
    const senhasDe = (l) => l.map((c) => c.senha).join('\u0001');
    transacao(() => {
      if (antes && senhasDe(ex.contasDe(antes)) !== senhasDe(s.contas)) q("UPDATE servicos SET senha_alterada_em = datetime('now','localtime') WHERE id = ?").run(id);
      q('UPDATE servicos SET nome=?, plataforma=?, custo_mensal=?, dia_cobranca=?, vagas=?, login=?, senha=?, preco_oficial=?, observacao=?, grupo_jid=?, link_convite=?, contas=?, valor_membro=? WHERE id=?')
        .run(s.nome, s.plataforma, s.custo_mensal, s.dia_cobranca, s.vagas, s.login, cripto.enc(s.senha), s.preco_oficial, s.observacao, s.grupo_jid, cripto.enc(s.link_convite), contasParaBanco(s.contas), s.valor_membro, id);
      // Atualiza o custo do mês atual (meses passados ficam como estavam)
      q('UPDATE custos SET valor = ? WHERE servico_id = ? AND competencia >= ?').run(s.custo_mensal, id, u.competenciaDe(u.hoje()));
    });
    return json(res, 200, { ok: true });
  }
  if (/^\/api\/servicos\/\d+\/avisar-senha$/.test(p) && m === 'POST') {
    const base = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host || ''}`;
    return json(res, 200, ex.avisarTrocaSenha(id, base));
  }
  if (/^\/api\/servicos\/\d+\/reajustar$/.test(p) && m === 'POST') return json(res, 200, ex.reajustarGrupo(id, corpo));
  if (/^\/api\/servicos\/\d+$/.test(p) && m === 'DELETE') {
    if (q('SELECT COUNT(*) AS c FROM membros WHERE servico_id = ? AND ativo = 1').get(id).c) throw new Error('Remova ou mova os membros deste grupo antes');
    q('UPDATE servicos SET ativo = 0 WHERE id = ?').run(id);
    // Tira o custo do mês atual e dos próximos; os meses passados continuam no histórico
    q('DELETE FROM custos WHERE servico_id = ? AND competencia >= ?').run(id, u.competenciaDe(u.hoje()));
    return json(res, 200, { ok: true });
  }

  if (p === '/api/membros' && m === 'GET') {
    return json(res, 200, q(`SELECT m.*, s.nome AS servico FROM membros m JOIN servicos s ON s.id = m.servico_id
                             WHERE m.ativo = 1 ORDER BY s.nome, m.nome`).all());
  }
  if (p === '/api/membros' && m === 'POST') {
    const b = membroDe(corpo);
    const r = q('INSERT INTO membros (nome, telefone, servico_id, valor, dia_vencimento, no_grupo, observacao) VALUES (?,?,?,?,?,?,?)')
      .run(b.nome, b.telefone, b.servico_id, b.valor, b.dia_vencimento, b.no_grupo, b.observacao);
    const novo = Number(r.lastInsertRowid);
    n.garantirMeses();
    if (corpo.indicado_por) ex.registrarIndicacao(novo, Number(corpo.indicado_por));
    if (corpo.mes_atual_pago) {
      q(`UPDATE pagamentos SET status = 'pago', pago_em = datetime('now','localtime') WHERE membro_id = ? AND competencia = ?`)
        .run(novo, u.competenciaDe(u.hoje()));
    }
    const grupo = await ex.entradaAoCadastrar(novo);
    at.registrar('painel', `Cadastrou ${b.nome}${grupo === 'adicionado' ? ' e já adicionou ao grupo' : grupo === 'cheio' ? ' (grupo cheio, não adicionado)' : ''}`);
    return json(res, 201, { id: novo, grupo });
  }
  if (/^\/api\/membros\/\d+$/.test(p) && m === 'PUT') {
    const b = membroDe(corpo);
    transacao(() => {
      q('UPDATE membros SET nome=?, telefone=?, servico_id=?, valor=?, dia_vencimento=?, no_grupo=?, observacao=? WHERE id=?')
        .run(b.nome, b.telefone, b.servico_id, b.valor, b.dia_vencimento, b.no_grupo, b.observacao, id);
      // Mensalidades ainda não pagas seguem o novo valor e vencimento
      for (const pg of q("SELECT * FROM pagamentos WHERE membro_id = ? AND status = 'pendente'").all(id)) {
        q('UPDATE pagamentos SET valor = ?, vencimento = ? WHERE id = ?').run(b.valor, u.dataNoMes(pg.competencia, b.dia_vencimento), pg.id);
      }
    });
    return json(res, 200, { ok: true });
  }
  if (/^\/api\/membros\/\d+\/grupo$/.test(p) && m === 'POST') {
    q('UPDATE membros SET no_grupo = ? WHERE id = ?').run(corpo.no_grupo ? 1 : 0, id);
    if (corpo.no_grupo) q('DELETE FROM config WHERE chave = ?').run(`saiu_grupo:${id}`);
    return json(res, 200, { ok: true });
  }
  if (/^\/api\/membros\/\d+$/.test(p) && m === 'DELETE') {
    const sv = q('SELECT servico_id FROM membros WHERE id = ?').get(id);
    transacao(() => {
      q("UPDATE membros SET ativo = 0, saiu_em = ?, saiu_motivo = 'removido' WHERE id = ? AND ativo = 1").run(u.isoData(u.hoje()), id);
      // Tudo do cliente do mês atual em diante some (pago ou não); os meses anteriores ficam no histórico
      q('DELETE FROM pagamentos WHERE membro_id = ? AND competencia >= ?').run(id, u.competenciaDe(u.hoje()));
    });
    if (sv) ex.vagaAberta(sv.servico_id);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/pagamentos' && m === 'GET') {
    const comp = url.searchParams.get('competencia') || u.competenciaDe(u.hoje());
    return json(res, 200, q(`SELECT p.*, m.nome, m.telefone, m.no_grupo, s.nome AS servico FROM pagamentos p
                             JOIN membros m ON m.id = p.membro_id JOIN servicos s ON s.id = m.servico_id
                             WHERE p.competencia = ? ORDER BY p.vencimento, s.nome, m.nome`).all(comp));
  }
  if (/^\/api\/pagamentos\/\d+\/confirmar$/.test(p) && m === 'POST') {
    const r = await n.confirmarPagamento(id, { avisarCliente: corpo.avisar !== false, origem: org });
    return json(res, 200, r);
  }
  if (/^\/api\/pagamentos\/\d+\/status$/.test(p) && m === 'POST') {
    if (!['pendente', 'isento', 'comprovante'].includes(corpo.status)) throw new Error('Status inválido');
    q('UPDATE pagamentos SET status = ?, pago_em = NULL WHERE id = ?').run(corpo.status, id);
    return json(res, 200, { ok: true });
  }
  if (/^\/api\/pagamentos\/\d+\/prazo$/.test(p) && m === 'POST') return json(res, 200, await ex.darPrazo(id, corpo, org));
  if (/^\/api\/pagamentos\/\d+\/cobrar$/.test(p) && m === 'POST') {
    const pg = q(`SELECT p.*, m.nome, m.telefone, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id
                  JOIN servicos s ON s.id = m.servico_id WHERE p.id = ?`).get(id);
    if (!pg) throw new Error('Pagamento não encontrado');
    const vencido = u.diasEntre(u.isoData(u.hoje()), pg.vencimento) < 0;
    const pix = await n.obterPix(pg);
    const nome = pg.nome.split(/\s+/)[0];
    const r = vencido
      ? await wa.semFila(() => wa.enviarModelo(pg.telefone, n.T.atraso, [nome, pg.servico, u.brl(pg.valor), u.dataBR(pg.vencimento), pix]))
      : await wa.semFila(() => wa.enviarModelo(pg.telefone, n.T.lembrete, [nome, pg.servico, u.brl(pg.valor), u.dataBR(pg.vencimento), pix]));
    if (r.erro) throw new Error(r.erro);
    return json(res, 200, { ok: true, teste: !!r.teste });
  }
  if (/^\/api\/pagamentos\/\d+\/pix$/.test(p) && m === 'GET') {
    const pg = q(`SELECT p.*, s.nome AS servico FROM pagamentos p JOIN membros m ON m.id = p.membro_id
                   JOIN servicos s ON s.id = m.servico_id WHERE p.id = ?`).get(id);
    return json(res, 200, { pix: pg ? await n.obterPix(pg) : '' });
  }
  if (p === '/api/pix/conferir' && m === 'POST') return json(res, 200, await n.conferirPixPendentes());

  if (p === '/api/resumo-mes' && m === 'GET') {
    const comp = /^\d{4}-\d{2}$/.test(url.searchParams.get('competencia') || '') ? url.searchParams.get('competencia') : u.somarMes(u.competenciaDe(new Date()), -1);
    return json(res, 200, { competencia: comp, texto: require('./resumo-mes').montarTexto(comp) });
  }
  if (p === '/api/whatsapp' && m === 'GET') {
    const est_ = await wa.estado();
    if (est_.estado === 'open') await n.vigiarWhatsApp().catch(() => {}); // limpa o aviso vermelho assim que a conexão volta
    return json(res, 200, { ...est_, grupos_auto: n.autoGrupos(), modo_teste: wa.MODO_TESTE, historico: n.historicoConexao().slice(0, 10), fila: wa.resumoFila(), ritmo: wa.ritmo(), evento_grupo_em: getConfig('wa_evento_grupo_em') || null });
  }
  if (p === '/api/whatsapp/fila/limpar' && m === 'POST') { const c = wa.limparFila(); at.registrar(org, `Descartou ${c} mensagem(ns) da fila de envio`); return json(res, 200, { descartadas: c }); }
  if (p === '/api/whatsapp/fila/enviar' && m === 'POST') return json(res, 200, await wa.processarFila());
  if (p === '/api/whatsapp/conectar' && m === 'POST') return json(res, 200, await wa.conectar());
  if (p === '/api/whatsapp/desconectar' && m === 'POST') { await wa.desconectar(); return json(res, 200, { ok: true }); }
  if (p === '/api/whatsapp/grupos' && m === 'GET') return json(res, 200, await wa.listarGrupos());
  if (/^\/api\/membros\/\d+\/sincronizar$/.test(p) && m === 'POST') return json(res, 200, await n.sincronizarGrupo(id, corpo.acao === 'remove' ? 'remove' : 'add', org));
  if (/^\/api\/membros\/\d+\/convite$/.test(p) && m === 'POST') return json(res, 200, await ex.enviarConvite(id, org));

  // Lista de espera
  if (p === '/api/espera' && m === 'GET') return json(res, 200, ex.listarEspera());
  if (p === '/api/espera' && m === 'POST') return json(res, 201, ex.adicionarEspera({ nome: corpo.nome, telefone: corpo.telefone, servico_id: corpo.servico_id || null }));
  if (/^\/api\/espera\/\d+\/avisar$/.test(p) && m === 'POST') return json(res, 200, await ex.avisarEspera(id, corpo.servico_id));
  if (/^\/api\/espera\/\d+\/status$/.test(p) && m === 'POST') { ex.statusEspera(id, corpo.status); return json(res, 200, { ok: true }); }
  if (/^\/api\/espera\/\d+$/.test(p) && m === 'DELETE') { ex.statusEspera(id, 'removido'); return json(res, 200, { ok: true }); }

  // Pedidos de pausa e cancelamento
  if (p === '/api/solicitacoes' && m === 'GET') return json(res, 200, ex.listarSolicitacoes());
  if (/^\/api\/solicitacoes\/\d+\/aprovar$/.test(p) && m === 'POST') return json(res, 200, await ex.aprovarSolicitacao(id));
  if (/^\/api\/solicitacoes\/\d+\/recusar$/.test(p) && m === 'POST') return json(res, 200, await ex.recusarSolicitacao(id));

  // Textos das mensagens
  if (p === '/api/indicacoes' && m === 'GET') return json(res, 200, ex.indicacaoPct() ? ex.listarIndicacoes() : []);
  if (p === '/api/termos' && m === 'GET') return json(res, 200, require('./termos').resumo());
  if (p === '/api/termos/modelo' && m === 'GET') return json(res, 200, { texto: require('./termos').modelo(require('./termos').parametrosAtuais()) });
  if (p === '/api/termos' && m === 'POST') {
    const r = require('./termos').salvar(corpo.texto);
    if (r.nova) at.registrar(org, `Publicou a versão ${r.versao} dos termos de uso`);
    return json(res, 200, r);
  }
  if (p === '/api/termos/aceites.csv' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="aceites-termos.csv"', 'Cache-Control': 'no-store' });
    return res.end(require('./termos').csvAceites());
  }
  if (p === '/api/ajustes' && m === 'GET') return json(res, 200, ex.ajustes());
  if (p === '/api/ajustes' && m === 'POST') return json(res, 200, ex.salvarAjustes(corpo, org));
  if (p === '/api/comunicados' && m === 'GET') return json(res, 200, ex.listarComunicados());
  if (p === '/api/comunicados/previa' && m === 'POST') return json(res, 200, ex.previaComunicado(corpo));
  if (p === '/api/comunicados' && m === 'POST') { const r = ex.enviarComunicado(corpo, org); return json(res, 200, { id: r.id, total: r.total, agendado_para: r.agendado_para || null }); }
  if (/^\/api\/comunicados\/\d+\/cancelar$/.test(p) && m === 'POST') return json(res, 200, ex.cancelarComunicado(id, org));
  if (p === '/api/chamados' && m === 'GET') return json(res, 200, ex.listarChamados());
  if (/^\/api\/chamados\/\d+\/resolver$/.test(p) && m === 'POST') return json(res, 200, await ex.resolverChamado(id, org));
  if (p === '/api/importar/membros' && m === 'POST') return json(res, 200, ex.importarMembros(corpo, org));
  if (p === '/api/atividade' && m === 'GET') return json(res, 200, at.listar({ origem: url.searchParams.get('origem'), busca: url.searchParams.get('q') }));
  if (p === '/api/textos' && m === 'GET') return json(res, 200, wa.catalogoTextos());
  const tx = p.match(/^\/api\/textos\/([a-z_]+)$/);
  if (tx && m === 'PUT') { wa.salvarTextos(tx[1], corpo.textos); return json(res, 200, { ok: true }); }
  if (tx && m === 'DELETE') { wa.restaurarTextos(tx[1]); return json(res, 200, { ok: true }); }

  // Exportação em CSV
  const csv = p.match(/^\/api\/exportar\/(pagamentos|membros|financeiro)\.csv$/);
  if (csv && m === 'GET') {
    const comp = url.searchParams.get('competencia') || u.competenciaDe(u.hoje());
    const texto = csv[1] === 'pagamentos' ? ex.csvPagamentos(comp) : csv[1] === 'membros' ? ex.csvMembros() : ex.csvFinanceiro(12);
    const nome = csv[1] === 'pagamentos' ? `pagamentos-${comp}.csv` : csv[1] === 'financeiro' ? 'financeiro-12-meses.csv' : 'membros.csv';
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store' });
    return res.end(texto);
  }

  if (p === '/api/chave-senhas' && m === 'GET') {
    if (!cripto.chaveEmArquivo()) throw new Error('A chave está no seu .env (CHAVE_SENHAS). Guarde esse valor.');
    cripto.obterChave();
    at.registrar('painel', 'Baixou a chave de criptografia das senhas');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="chave-senhas.key"' });
    return res.end(fs.readFileSync(cripto.arquivoChave));
  }
  if (p === '/api/backup' && m === 'GET') {
    const b = await n.fazerBackup({ guardar: false });
    res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${b.nome}"`, 'Cache-Control': 'no-store' });
    return res.end(b.buffer);
  }
  if (p === '/api/backup/email' && m === 'POST') return json(res, 200, await require('./backup-email').backupPorEmail({ forcar: true }));
  if (p === '/api/backup' && m === 'POST') {
    const b = await n.fazerBackup({ enviar: true });
    return json(res, 200, { nome: b.nome, tamanho: b.tamanho, enviado: b.enviado, erro: b.erro });
  }

  if (p === '/api/mensagens' && m === 'GET') return json(res, 200, q('SELECT * FROM mensagens ORDER BY id DESC LIMIT 200').all());
  if (p === '/api/rotina' && m === 'POST') return json(res, 200, await n.rotinaDiaria({ forcar: true }));

  return json(res, 404, { erro: 'rota não encontrada' });
}

// ---------- Webhook da Evolution API ----------
function tokenOk(url) {
  const esperado = process.env.WEBHOOK_TOKEN || '';
  const recebido = url.searchParams.get('token') || '';
  if (!esperado) return false;
  const a = crypto.createHash('sha256').update(recebido).digest(), b = crypto.createHash('sha256').update(esperado).digest();
  return crypto.timingSafeEqual(a, b);
}
async function webhookEvolution(req, res, url) {
  if (req.method !== 'POST' || !tokenOk(url)) { res.writeHead(401); return res.end(); }
  const bruto = await lerCorpo(req);
  res.writeHead(200); res.end('ok');
  let corpo; try { corpo = JSON.parse(bruto); } catch { return; }
  const conexao = wa.normalizarConexao(corpo);
  if (conexao) {
    try { n.registrarConexao(conexao); } catch (e) { console.error('Erro ao registrar conexão:', e.message); }
    if (conexao.estado === 'open') setTimeout(() => wa.processarFila().catch((e) => console.error('Fila de envio:', e.message)), 5000);
    return;
  }
  const grupo = wa.normalizarGrupo(corpo);
  if (grupo) {
    n.eventoGrupo(grupo).then((r) => { if (r.entraram?.length || r.sairam?.length) console.log(`Grupo: ${r.entraram.length} entrou(aram), ${r.sairam.length} saiu(íram)`); })
      .catch((e) => console.error('Erro no aviso de grupo:', e.message));
    return;
  }
  // Respostas a quem escreveu têm prioridade sobre o limite por hora
  for (const msg of wa.normalizarEvolution(corpo)) wa.prioridade(() => n.tratarMensagem(msg)).catch((e) => console.error('Erro ao tratar mensagem:', e));
}

// ---------- Webhook do Mercado Pago ----------
// O aviso é só um gatilho: o conteúdo é ignorado e o pagamento é sempre confirmado consultando a API do Mercado Pago.
async function webhookMercadoPago(req, res, url) {
  await lerCorpo(req);
  const esperado = process.env.WEBHOOK_TOKEN || '';
  const dado = url.searchParams.get('token') || '';
  const ok = esperado && dado.length === esperado.length && crypto.timingSafeEqual(Buffer.from(dado), Buffer.from(esperado));
  if (!ok) { console.warn('Webhook Mercado Pago recusado: token incorreto na URL'); res.writeHead(401); return res.end(); }
  // Com MP_WEBHOOK_SECRET no .env, exige também a assinatura do Mercado Pago (protege mesmo se a URL com o token vazar)
  const assinatura = mp.assinaturaWebhookValida({ xSignature: req.headers['x-signature'], xRequestId: req.headers['x-request-id'], dataId: url.searchParams.get('data.id') });
  if (assinatura === false) { console.warn('Webhook Mercado Pago recusado: assinatura inválida'); res.writeHead(401); return res.end(); }
  console.log('Webhook Mercado Pago recebido');
  res.writeHead(200); res.end('ok');
  n.conferirPixPendentes().catch((e) => console.error('Erro ao conferir Pix:', e));
}

// ---------- Webhook do WhatsApp (API oficial da Meta) ----------
async function webhook(req, res, url) {
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === process.env.WEBHOOK_VERIFY_TOKEN;
    res.writeHead(ok ? 200 : 403); return res.end(ok ? url.searchParams.get('hub.challenge') : 'token inválido');
  }
  const bruto = await lerCorpo(req);
  if (!wa.assinaturaValida(bruto, req.headers['x-hub-signature-256'])) { res.writeHead(401); return res.end(); }
  res.writeHead(200); res.end('ok'); // responde logo; a Meta reenvia se demorar
  let corpo; try { corpo = JSON.parse(bruto); } catch { return; }
  for (const entry of corpo.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    for (const msg of v.messages || []) n.tratarMensagem(msg).catch((e) => console.error('Erro ao tratar mensagem:', e));
    for (const st of v.statuses || []) {
      if (st.status === 'failed') console.error('Mensagem não entregue para', st.recipient_id, JSON.stringify(st.errors || []));
    }
  }
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/webhook/evolution') return await webhookEvolution(req, res, url);
    if (url.pathname === '/webhook/mercadopago') return await webhookMercadoPago(req, res, url);
    if (url.pathname === '/cliente' || url.pathname.startsWith('/cliente/')) return await cliente.tratar(req, res, url, { lerCorpo, ipDe, PUBLIC });
    if (url.pathname === '/webhook') return await webhook(req, res, url);
    if (url.pathname === '/saude') { const ok = monitor.bancoOk(); return json(res, ok ? 200 : 503, { ok, modo_teste: wa.MODO_TESTE }); }
    // Para monitor externo do WhatsApp: 503 quando o bot está desconectado há mais de 10 minutos
    if (url.pathname === '/saude/whatsapp') {
      const caiu = getConfig('wa_caiu_desde');
      const fora = !wa.MODO_TESTE && caiu && Date.now() - new Date(caiu).getTime() > 10 * 60000;
      return json(res, fora ? 503 : 200, { ok: !fora });
    }
    const ip = ipDe(req);
    if (bloqueado(ip)) {
      res.writeHead(429, { 'Retry-After': '900', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Muitas tentativas erradas. Tente de novo em 15 minutos.');
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      const d = JSON.parse((await lerCorpo(req)).toString() || '{}');
      const papelL = papelDe(String(d.usuario || ''), String(d.senha || ''));
      if (!papelL) {
        registrarFalha(ip); console.warn(`Senha errada no painel (${ip})`);
        await new Promise((r) => setTimeout(r, 500));
        return json(res, 401, { erro: 'Usuário ou senha incorretos.' });
      }
      falhas.delete(ip);
      res.setHeader('Set-Cookie', cookieSessao(req, criarSessao(papelL), SESSAO_MS / 1000));
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/logout' && req.method === 'POST') {
      try { if (sessaoDe(req)) revogarSessao(cookieDoPainel(req)); } catch (e) { console.error('Erro ao encerrar sessão:', e.message); }
      res.setHeader('Set-Cookie', cookieSessao(req, '', 0));
      return json(res, 200, { ok: true });
    }
    const papel = autorizado(req);
    if (!papel) {
      if (req.headers.authorization) { registrarFalha(ip); console.warn(`Senha errada no painel (${ip})`); res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Painel", charset="UTF-8"' }); return res.end('Acesso restrito'); }
      // Quem abre o endereço no navegador vê a tela de entrada do site (e não a caixa do navegador)
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/comprovantes/')) {
        return fs.readFile(path.join(PUBLIC, 'login.html'), (err, dados) => {
          if (err) return json(res, 500, { erro: 'tela de entrada ausente' });
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(dados);
        });
      }
      return json(res, 401, { erro: 'Sessão expirada. Entre de novo.' });
    }
    falhas.delete(ip);
    res.papel = papel; res.caminho = url.pathname.replace(/\/+$/, '');
    if (papel === 'ajudante' && url.pathname.startsWith('/api/') && !ajudantePode(req.method, res.caminho)) return json(res, 403, { erro: 'Seu acesso de ajudante não permite isto.' });
    if (url.pathname.startsWith('/api/')) {
      const corpo = ['POST', 'PUT'].includes(req.method) ? JSON.parse((await lerCorpo(req)).toString() || '{}') : {};
      const que = at.descreverPainel(req.method, url.pathname.replace(/\/+$/, ''), corpo);
      const r = await api(req, res, url, corpo);
      if (que && res.statusCode < 400) at.registrar(papel === 'ajudante' ? 'ajudante' : 'painel', que);
      return r;
    }
    if (url.pathname.startsWith('/comprovantes/')) {
      return servirComprovante(res, decodeURIComponent(url.pathname.slice('/comprovantes/'.length)));
    }
    const arq = url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
    return servirArquivo(res, path.join(PUBLIC, arq));
  } catch (e) {
    if (!res.headersSent) json(res, 400, { erro: e.message });
  }
});

servidor.listen(PORTA, () => {
  console.log(`Painel rodando em http://localhost:${PORTA} | WhatsApp: ${wa.PROVEDOR}${wa.MODO_TESTE ? '  (MODO TESTE: mensagens não são enviadas)' : ''}`);
  if (!process.env.WEBHOOK_TOKEN) console.warn('ATENÇÃO: defina WEBHOOK_TOKEN no arquivo .env (protege o recebimento de mensagens)');
  n.garantirMeses();
  try {
    ex.limparComunicadosPresos();
    const k = cripto.migrar(q);
    if (k) console.log(`Senhas dos streamings criptografadas: ${k}`);
    if (cripto.criouAgora() && cripto.chaveEmArquivo()) {
      console.log('Chave de criptografia criada em data/chave-senhas.key. Baixe uma cópia no painel (Mensagens > Backup).');
      setTimeout(() => wa.enviarTexto(process.env.ADMIN_TELEFONE, '🔐 As senhas dos streamings agora ficam criptografadas no banco e nos backups. Baixe a chave no painel (aba Mensagens, em Backup, botão "Baixar chave das senhas") e guarde fora do servidor, por exemplo no seu gerenciador de senhas. Sem a chave, as senhas de um backup não abrem.').catch(() => {}), 20000).unref();
    }
  } catch (e) { console.error('Erro ao criptografar senhas:', e.message); }
  // Ficou muito tempo desligado? Avisa (espera o WhatsApp ter chance de conectar)
  setTimeout(() => monitor.conferirParada().catch((e) => console.error('Monitor:', e.message)), 60000).unref();
});
setInterval(() => { try { monitor.batimento(); } catch {} }, 60 * 1000).unref();
// Monitor externo opcional (MONITOR_URL): ping a cada 5 minutos
setInterval(() => monitor.pingExterno().then((r) => { if (r.ok === false) console.warn('Monitor externo sem resposta:', r.erro || 'erro'); }).catch(() => {}), 5 * 60 * 1000).unref();
setTimeout(() => monitor.pingExterno().catch(() => {}), 30000).unref();

// Agendador: confere a cada 10 minutos; a rotina roda uma vez por dia a partir de HORA_ENVIO
let tiqueRodando = false;
async function tique() {
  if (tiqueRodando) return;
  tiqueRodando = true;
  try {
    try { await n.vigiarWhatsApp(); } catch (e) { console.error('Erro ao vigiar o WhatsApp:', e.message); }
    n.garantirMeses();
    try { await ex.adicionarPagosAoGrupo(); } catch (e) { console.error('Erro ao adicionar ao grupo:', e.message); }
    if (new Date().getHours() >= n.cfg.horaEnvio()) {
      // Backup primeiro: as cobranças têm pausas entre mensagens e podem demorar
      const b = await n.backupDiario();
      if (b) console.log('Backup diário:', b.nome, b.enviado ? '(enviado no WhatsApp)' : `(guardado no servidor; WhatsApp: ${b.erro || 'não enviado'})`);
      if (b && b.email) console.log('Backup por e-mail:', b.email.enviado ? `${b.email.partes} parte(s)` : b.email.erro || 'pulado');
      const r = await n.rotinaDiaria();
      if (!r.pulou) console.log(r.parcial ? 'Lote de cobranças:' : 'Rotina diária executada:', JSON.stringify(r));
      try { const rm = await require('./resumo-mes').resumoMensal(); if (rm.comp) console.log('Resumo do mês enviado:', rm.comp); } catch (e) { console.error('Resumo do mês:', e.message); }
    }
  } catch (e) { console.error('Erro na rotina diária:', e); }
  finally { tiqueRodando = false; }
}
setTimeout(tique, 5000);
setInterval(tique, 10 * 60 * 1000);
// Fila de envio: o que não saiu com o WhatsApp desconectado sai quando ele voltar (confere a cada minuto)
setInterval(() => {
  if (tiqueRodando) return;
  wa.processarFila().then((r) => { if (r.enviadas) console.log(`Fila de envio: ${r.enviadas} mensagem(ns) reenviada(s), ${r.restantes} restante(s)`); })
    .catch((e) => console.error('Erro na fila de envio:', e.message));
}, 60 * 1000).unref();
// Comunicados agendados: confere a cada minuto. Espera a rotina de cobranças terminar para não somar envios ao mesmo tempo.
setInterval(() => {
  if (tiqueRodando) return;
  ex.processarAgendados().catch((e) => console.error('Erro no comunicado agendado:', e));
}, 60 * 1000).unref();
// Pix do Mercado Pago: confere a cada 20 s (padrão 20) mesmo se o aviso automático falhar; só consulta se houver cobrança aberta
const SEG_PIX = Math.max(20, Number(process.env.MP_CONFERIR_SEGUNDOS) || 20);
setInterval(() => n.conferirPixPendentes().catch((e) => console.error('Erro ao conferir Pix:', e)), SEG_PIX * 1000).unref();
