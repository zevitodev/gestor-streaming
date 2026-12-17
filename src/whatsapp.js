// Conexão com o WhatsApp.
// PROVEDOR=evolution (padrão): Evolution API no seu servidor, conectada por QR code.
// PROVEDOR=meta: API oficial (Cloud API), caso um dia você migre.
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { q, logMensagem, getConfig, setConfig } = require('./db');

const PROVEDOR = (process.env.PROVEDOR || 'evolution').toLowerCase();
const EVO_URL = (process.env.EVOLUTION_URL || '').replace(/\/+$/, '');
const EVO_KEY = process.env.EVOLUTION_API_KEY;
const INSTANCIA = process.env.EVOLUTION_INSTANCIA || 'gestor';
const META_GRAPH = `https://graph.facebook.com/${process.env.GRAPH_VERSION || 'v23.0'}`;
const META_TOKEN = process.env.WHATSAPP_TOKEN;
const META_PHONE = process.env.WHATSAPP_PHONE_NUMBER_ID;

const MODO_TESTE = String(process.env.MODO_TESTE || '').toLowerCase().startsWith('s') ||
  (PROVEDOR === 'meta' ? !META_TOKEN || !META_PHONE : !EVO_URL || !EVO_KEY);

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
// Pausa aleatória entre envios em sequência (parece mais humano e reduz risco de bloqueio)
const PAUSA_FIXA = process.env.WA_PAUSA_MS != null && process.env.WA_PAUSA_MS !== '' ? Number(process.env.WA_PAUSA_MS) : null; // só para testes
const pausa = () => (MODO_TESTE ? Promise.resolve() : esperar(PAUSA_FIXA ?? 4000 + Math.random() * 8000));

// ---------- Textos das mensagens automáticas ----------
// Cada tipo tem variações (uma é sorteada a cada envio). Os textos podem ser editados no painel (aba Textos);
// o que estiver salvo lá vale no lugar destes padrões. Use {nome}, {valor} etc. nos lugares das variáveis.
const sorteia = (lista) => lista[Math.floor(Math.random() * lista.length)];
const PADROES = {
  lembrete: [
    `Olá, {nome}! 👋\nSua mensalidade do *{servico}* no valor de *R$ {valor}* vence {vencimento}.\n\nO Pix copia e cola vai na próxima mensagem. Depois de pagar, é só enviar o comprovante aqui.`,
    `Oi, {nome}! Passando para lembrar da mensalidade do *{servico}* (*R$ {valor}*), que vence {vencimento}.\n\nO Pix copia e cola está na mensagem seguinte. Pagou? Manda o comprovante por aqui.`,
    `{nome}, tudo bem? 😊 A mensalidade do *{servico}* de *R$ {valor}* vence {vencimento}.\n\nSegue o Pix copia e cola logo abaixo. Depois do pagamento, me envie o comprovante.`,
  ],
  atraso: [
    `Olá, {nome}. Ainda não identificamos o pagamento do *{servico}* (R$ {valor}), que venceu em {vencimento}.\n\nO Pix copia e cola vai na próxima mensagem. Se já pagou, envie o comprovante aqui. Sem o pagamento, o acesso pode ser suspenso.`,
    `Oi, {nome}. Não vimos o pagamento do *{servico}* (R$ {valor}) com vencimento em {vencimento}.\n\nO Pix copia e cola vem na mensagem seguinte. Se já pagou, é só mandar o comprovante. Sem o pagamento, o acesso pode ser suspenso.`,
    `{nome}, a mensalidade do *{servico}* (R$ {valor}) de {vencimento} continua em aberto.\n\nO Pix copia e cola está logo abaixo. Se já fez o pagamento, envie o comprovante por aqui. Sem o pagamento, o acesso pode ser suspenso.`,
  ],
  ultimo: [
    `Olá, {nome}. Último aviso: o pagamento do *{servico}* (R$ {valor}, vencido em {vencimento}) ainda não foi identificado e, a partir de amanhã, seu acesso será removido do grupo.\n\nO Pix copia e cola vai na próxima mensagem. Se já pagou, envie o comprovante aqui.`,
    `Oi, {nome}. Passando para avisar: se o pagamento do *{servico}* (R$ {valor}, de {vencimento}) não for identificado, seu acesso será removido do grupo a partir de amanhã.\n\nO Pix copia e cola está na mensagem seguinte. Se já pagou, me mande o comprovante.`,
    `{nome}, último aviso sobre o *{servico}* (R$ {valor}, vencido em {vencimento}): sem o pagamento, o acesso será removido do grupo a partir de amanhã.\n\nSegue o Pix copia e cola logo abaixo. Se já pagou, envie o comprovante por aqui.`,
  ],
  removido: [
    `Olá, {nome}. Como o pagamento do *{servico}* não foi identificado, seu acesso ao grupo foi removido.\n\nPara voltar, é só pagar *R$ {total}* ({detalhe}). O Pix copia e cola vai na próxima mensagem e, assim que o pagamento for confirmado, você é adicionado de novo ao grupo automaticamente.\n\nSe já pagou, envie o comprovante aqui.`,
    `Oi, {nome}. Seu acesso ao grupo do *{servico}* foi removido porque não identificamos o pagamento.\n\nQuer voltar? Pague *R$ {total}* ({detalhe}). O Pix copia e cola está na mensagem seguinte e, depois da confirmação, você entra de novo no grupo sozinho.\n\nSe já pagou, me mande o comprovante.`,
    `{nome}, seu acesso ao *{servico}* foi removido do grupo por falta de pagamento.\n\nPara reativar: *R$ {total}* ({detalhe}). Segue o Pix copia e cola logo abaixo, e quando o pagamento for confirmado você volta ao grupo automaticamente.\n\nSe já pagou, envie o comprovante por aqui.`,
  ],
  confirmado: [
    `✅ Pagamento confirmado, {nome}! Sua mensalidade do *{servico}* referente a {competencia} está quitada. Obrigado!`,
    `✅ Recebido, {nome}! A mensalidade do *{servico}* de {competencia} está paga. Obrigado!`,
    `✅ Tudo certo, {nome}: pagamento do *{servico}* ({competencia}) confirmado. Obrigado!`,
  ],
  lembrete_multi: [
    `Olá, {nome}! 👋\nSuas mensalidades ({qtd} planos) estão chegando:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola com o valor total vai na próxima mensagem. Depois de pagar, é só enviar o comprovante aqui.`,
    `Oi, {nome}! Lembrete das suas {qtd} mensalidades:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola do total está na mensagem seguinte. Pagou? Manda o comprovante por aqui.`,
    `{nome}, tudo bem? 😊 Suas {qtd} mensalidades:\n{linhas}\n\nTotal: *R$ {total}*.\n\nSegue o Pix copia e cola do total logo abaixo. Depois do pagamento, me envie o comprovante.`,
  ],
  atraso_multi: [
    `Olá, {nome}. Ainda não identificamos o pagamento das suas {qtd} mensalidades:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola do total vai na próxima mensagem. Se já pagou, envie o comprovante aqui. Sem o pagamento, o acesso pode ser suspenso.`,
    `Oi, {nome}. Não vimos o pagamento destas {qtd} mensalidades:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola do total vem na mensagem seguinte. Se já pagou, é só mandar o comprovante. Sem o pagamento, o acesso pode ser suspenso.`,
    `{nome}, estas {qtd} mensalidades continuam em aberto:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola do total está logo abaixo. Se já fez o pagamento, envie o comprovante por aqui. Sem o pagamento, o acesso pode ser suspenso.`,
  ],
  ultimo_multi: [
    `Olá, {nome}. Último aviso: estas {qtd} mensalidades ainda não foram identificadas:\n{linhas}\n\nTotal: *R$ {total}*. A partir de amanhã, seu acesso será removido dos grupos.\n\nO Pix copia e cola do total vai na próxima mensagem. Se já pagou, envie o comprovante aqui.`,
    `Oi, {nome}. Se o pagamento destas {qtd} mensalidades não for identificado, seu acesso será removido a partir de amanhã:\n{linhas}\n\nTotal: *R$ {total}*.\n\nO Pix copia e cola do total está na mensagem seguinte. Se já pagou, me mande o comprovante.`,
    `{nome}, último aviso: sem o pagamento destas {qtd} mensalidades, o acesso será removido a partir de amanhã:\n{linhas}\n\nTotal: *R$ {total}*.\n\nSegue o Pix copia e cola do total logo abaixo. Se já pagou, envie o comprovante por aqui.`,
  ],
  removido_multi: [
    `Olá, {nome}. Como o pagamento não foi identificado, seu acesso foi removido destes {qtd} grupos:\n{linhas}\n\nPara voltar, pague o total de *R$ {total}*. O Pix copia e cola vai na próxima mensagem e, assim que o pagamento for confirmado, você é adicionado de novo aos grupos automaticamente.\n\nSe já pagou, envie o comprovante aqui.`,
    `Oi, {nome}. Seu acesso foi removido destes {qtd} grupos por falta de pagamento:\n{linhas}\n\nQuer voltar? Pague *R$ {total}* no total. O Pix copia e cola está na mensagem seguinte e, depois da confirmação, você entra de novo sozinho.\n\nSe já pagou, me mande o comprovante.`,
    `{nome}, seu acesso foi removido destes {qtd} grupos:\n{linhas}\n\nPara reativar: *R$ {total}* no total. Segue o Pix copia e cola logo abaixo, e quando o pagamento for confirmado você volta aos grupos automaticamente.\n\nSe já pagou, envie o comprovante por aqui.`,
  ],
  confirmado_multi: [
    `✅ Pagamento confirmado, {nome}! Quitado:\n{linhas}\n\nTotal: *R$ {total}*. Obrigado!`,
    `✅ Recebido, {nome}! Estas {qtd} mensalidades estão pagas:\n{linhas}\n\nTotal: *R$ {total}*. Obrigado!`,
    `✅ Tudo certo, {nome}: pagamento de *R$ {total}* confirmado.\n{linhas}\n\nObrigado!`,
  ],
  senha_trocada: [
    `Olá, {nome}! A senha do *{servicos}* foi atualizada.\n\nPara ver a nova senha, entre na sua área do cliente: {link}`,
    `Oi, {nome}. Houve troca de senha em: *{servicos}*.\n\nA senha nova está na sua área do cliente: {link}`,
    `{nome}, atualizamos a senha do *{servicos}*. Consulte a nova senha aqui: {link}`,
  ],
  vaga_aberta: [
    `Olá, {nome}! Abriu uma vaga no *{servico}* por *R$ {valor}* por mês. Quer entrar? Responda aqui que eu te explico como funciona.`,
    `Oi, {nome}! Boa notícia: liberou uma vaga no *{servico}* (R$ {valor}/mês). Se ainda tem interesse, me responda por aqui.`,
  ],
  pausa_ok: [
    `Olá, {nome}. Sua pausa do *{servico}* foi aprovada até {ate}. Você não será cobrado nesse período e o acesso fica suspenso. Para voltar, é só falar comigo.`,
    `Oi, {nome}! Pausa do *{servico}* confirmada até {ate}. Sem cobranças nesse período; o acesso volta depois.`,
  ],
  cancelamento_ok: [
    `Olá, {nome}. O cancelamento do *{servico}* foi aprovado. Seu acesso vai até {data} e não haverá novas cobranças. Obrigado por ter ficado com a gente!`,
    `Oi, {nome}. Cancelamento do *{servico}* confirmado: acesso até {data}, sem novas cobranças. Obrigado!`,
  ],
  convite: [
    `Olá, {nome}! Aqui está o seu convite para o plano do *{servico}*:\n{link}\n\nAbra o link, aceite o convite e pronto. Se der qualquer problema, me avise por aqui.`,
    `Oi, {nome}! Seu convite do *{servico}* chegou: {link}\n\nÉ só abrir e aceitar. Qualquer dúvida, me chame.`,
  ],
  prazo_dado: [
    `Combinado, {nome}! Você tem até *{data}* para pagar o *{servico}*. Se o pagamento não cair até lá, o acesso ao grupo é removido. Se precisar de algo, me chame por aqui.`,
    `Oi, {nome}! Fechado: o prazo do *{servico}* ficou para *{data}*. Depois dessa data o acesso ao grupo é removido, então confirme o pagamento até lá, combinado?`,
  ],
  chamado_resolvido: [
    `Oi, {nome}! Vi seu pedido de ajuda com o *{servico}* e já resolvi. Se o problema continuar, abra outro pedido pela sua área do cliente ou me chame por aqui.`,
    `Olá, {nome}! Seu pedido sobre o *{servico}* foi resolvido. Qualquer coisa, é só chamar.`,
  ],
  reajuste: [
    `Olá, {nome}. Aviso: a mensalidade do *{servico}* passa de R$ {antigo} para *R$ {novo}* a partir de {desde}. Qualquer dúvida, me chame por aqui.`,
    `Oi, {nome}! Passando para avisar que, a partir de {desde}, o *{servico}* vai custar *R$ {novo}* por mês (hoje R$ {antigo}). Fico à disposição para qualquer dúvida.`,
  ],
  indicacao_ganha: [
    `Boa notícia, {nome}! Seu amigo {amigo} entrou e você ganhou *R$ {desconto}* de desconto na mensalidade do *{servico}* de {competencia}. Obrigado pela indicação!`,
    `Oi, {nome}! {amigo} entrou por indicação sua. Como agradecimento, a mensalidade do *{servico}* de {competencia} saiu *R$ {desconto}* mais barata. Valeu!`,
  ],
  pedido_recusado: [
    `Olá, {nome}. Não foi possível aprovar seu pedido ({pedido}) do *{servico}* agora. Me chame por aqui que eu te explico.`,
    `Oi, {nome}. Seu pedido de {pedido} do *{servico}* não pôde ser aprovado. Fale comigo por aqui para resolvermos.`,
  ],
};
// Variáveis de cada tipo, na ordem dos parâmetros usados em negocio.js
const VARIAVEIS = {"lembrete": ["nome", "servico", "valor", "vencimento"], "atraso": ["nome", "servico", "valor", "vencimento"], "ultimo": ["nome", "servico", "valor", "vencimento"], "removido": ["nome", "servico", "total", "detalhe"], "confirmado": ["nome", "servico", "competencia"], "lembrete_multi": ["nome", "linhas", "total", "qtd"], "atraso_multi": ["nome", "linhas", "total", "qtd"], "ultimo_multi": ["nome", "linhas", "total", "qtd"], "removido_multi": ["nome", "linhas", "total", "qtd"], "confirmado_multi": ["nome", "linhas", "total", "qtd"], "senha_trocada": ["nome", "servicos", "link"], "vaga_aberta": ["nome", "servico", "valor"], "pausa_ok": ["nome", "servico", "ate"], "cancelamento_ok": ["nome", "servico", "data"], "pedido_recusado": ["nome", "servico", "pedido"], "reajuste": ["nome", "servico", "antigo", "novo", "desde"], "convite": ["nome", "servico", "link"], "chamado_resolvido": ["nome", "servico"], "prazo_dado": ["nome", "servico", "data"], "indicacao_ganha": ["nome", "amigo", "desconto", "servico", "competencia"]};
const TITULOS = {"lembrete": "Lembrete de vencimento (2 dias antes)", "atraso": "Cobrança de atraso", "ultimo": "Último aviso antes da remoção", "removido": "Aviso de remoção do grupo", "confirmado": "Pagamento confirmado", "lembrete_multi": "Lembrete (cliente com vários planos)", "atraso_multi": "Atraso (vários planos)", "ultimo_multi": "Último aviso (vários planos)", "removido_multi": "Remoção (vários planos)", "confirmado_multi": "Pagamento confirmado (vários planos)", "senha_trocada": "Aviso de troca de senha", "vaga_aberta": "Vaga aberta (lista de espera)", "pausa_ok": "Pausa aprovada", "cancelamento_ok": "Cancelamento aprovado", "pedido_recusado": "Pedido recusado", "reajuste": "Aviso de reajuste de preço", "convite": "Convite por link (Spotify Família etc.)", "chamado_resolvido": "Pedido de ajuda resolvido", "prazo_dado": "Prazo extra combinado", "indicacao_ganha": "Desconto por indicação"};

function textosDe(tipo) {
  try {
    const salvo = JSON.parse(getConfig('texto:' + tipo) || 'null');
    if (Array.isArray(salvo) && salvo.length && salvo.every((t) => typeof t === 'string' && t.trim())) return salvo;
  } catch { /* usa o padrão */ }
  return PADROES[tipo];
}
function montar(tipo, p) {
  const vars = VARIAVEIS[tipo];
  return sorteia(textosDe(tipo)).replace(/\{(\w+)\}/g, (m, k) => { const i = vars.indexOf(k); return i >= 0 ? String(p[i] ?? '') : m; });
}
const TEXTOS = { admin: (p) => `🤖 *Aviso do gestor*\n${p[0]}\n\nResponda *resumo* para ver a situação completa.` };
for (const tipo of Object.keys(PADROES)) TEXTOS[tipo] = (p) => montar(tipo, p);

// Para a aba Textos do painel
function catalogoTextos() {
  return Object.keys(PADROES).map((tipo) => {
    const salvo = getConfig('texto:' + tipo);
    return { tipo, titulo: TITULOS[tipo], variaveis: VARIAVEIS[tipo], padrao: PADROES[tipo], atual: textosDe(tipo), personalizado: !!salvo };
  });
}
function salvarTextos(tipo, lista) {
  if (!PADROES[tipo]) throw new Error('Tipo de mensagem desconhecido');
  if (!Array.isArray(lista)) throw new Error('Envie uma lista de textos');
  const textos = lista.map((t) => String(t || '').replace(/\r\n/g, '\n').trim()).filter(Boolean);
  if (!textos.length) throw new Error('Escreva pelo menos um texto');
  if (textos.length > 6) throw new Error('No máximo 6 variações');
  for (const t of textos) {
    if (t.length > 1500) throw new Error('Cada texto pode ter no máximo 1500 caracteres');
    for (const m of t.matchAll(/\{(\w+)\}/g)) if (!VARIAVEIS[tipo].includes(m[1])) throw new Error(`Variável {${m[1]}} não existe neste tipo. Use: ${VARIAVEIS[tipo].map((v) => '{' + v + '}').join(', ')}`);
  }
  setConfig('texto:' + tipo, JSON.stringify(textos));
}
function restaurarTextos(tipo) { if (!PADROES[tipo]) throw new Error('Tipo de mensagem desconhecido'); setConfig('texto:' + tipo, ''); }

// Nomes dos modelos aprovados (só usados com PROVEDOR=meta)
const MODELOS_META = {
  lembrete: process.env.MODELO_LEMBRETE || 'lembrete_vencimento',
  atraso: process.env.MODELO_ATRASO || 'cobranca_atraso',
  confirmado: process.env.MODELO_CONFIRMADO || 'pagamento_confirmado',
  admin: process.env.MODELO_ADMIN || 'aviso_admin',
};

// ---------- Chamadas HTTP ----------
async function evo(metodo, caminho, corpo) {
  const r = await fetch(`${EVO_URL}${caminho}`, {
    method: metodo,
    headers: { apikey: EVO_KEY, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const txt = await r.text();
  let json; try { json = JSON.parse(txt); } catch { json = { bruto: txt }; }
  if (!r.ok) {
    const m = json?.response?.message || json?.message || json?.error || txt;
    throw new Error(`Evolution ${r.status}: ${Array.isArray(m) ? JSON.stringify(m) : m}`.slice(0, 300));
  }
  return json;
}
async function meta(caminho, corpo) {
  const r = await fetch(`${META_GRAPH}/${caminho}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${META_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${json.error?.code || r.status}: ${json.error?.message || 'erro'}`);
  return json;
}

// ---------- Fila de envio (WhatsApp desconectado) ----------
// Mensagem que falha com o WhatsApp desconectado vai para a fila e sai sozinha quando a conexão volta.
// Fica de fora (semFila): o que tem controle próprio de reenvio (cobranças do dia) ou perde o sentido com atraso (códigos).
const contexto = new AsyncLocalStorage();
const semFila = (fn, extra = {}) => contexto.run({ ...contexto.getStore(), semFila: true, ...extra }, fn);
// Respostas a quem escreveu e códigos de acesso: passam do limite por hora (são poucas e a pessoa está esperando)
const prioridade = (fn) => contexto.run({ ...contexto.getStore(), prioridade: true }, fn);

// ---------- Ritmo de envio (proteção do número) ----------
// 1) No máximo WA_LIMITE_HORA mensagens por hora (padrão 80; cada cobrança são 2: texto + Pix).
// 2) Se o WhatsApp responder "rate-overlimit"/429, o bot freia tudo por 15 min (30, 60, até 2 h se repetir).
// O que não sai por isso vai para a fila (ou espera o próximo lote, no caso das cobranças).
const LIMITE_HORA = () => Math.max(10, Number(process.env.WA_LIMITE_HORA) || 80);
const enviosRecentes = [];
function contarEnvio() { enviosRecentes.push(Date.now()); }
function enviosUltimaHora() { const lim = Date.now() - 3600000; while (enviosRecentes.length && enviosRecentes[0] < lim) enviosRecentes.shift(); return enviosRecentes.length; }
const freioAte = () => Number(getConfig('wa_freio_ate') || 0);
const horaBR = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function motivoEspera({ prioridade: prio = false } = {}) {
  const f = freioAte();
  if (Date.now() < f) return `o WhatsApp pediu para ir mais devagar; os envios voltam às ${horaBR(f)}`;
  if (!prio && enviosUltimaHora() >= LIMITE_HORA()) return `limite de ${LIMITE_HORA()} mensagens por hora atingido`;
  return null;
}
const ehLimite = (msg) => /rate-?overlimit|\b429\b|too many requests/i.test(String(msg || ''));
function acionarFreio() {
  const ultimo = Number(getConfig('wa_freio_em') || 0);
  const nivel = Date.now() - ultimo > 6 * 3600000 ? 0 : Math.min(3, Number(getConfig('wa_freio_nivel') || 0) + 1);
  const minutos = 15 * 2 ** nivel; // 15, 30, 60, 120
  const ate = Date.now() + minutos * 60000;
  setConfig('wa_freio_ate', String(ate)); setConfig('wa_freio_em', String(Date.now())); setConfig('wa_freio_nivel', String(nivel));
  console.warn(`WhatsApp limitou o número (rate-overlimit): envios pausados por ${minutos} min, até ${horaBR(ate)}`);
  try { require('./atividade').registrar('bot', `WhatsApp limitou o número: envios pausados por ${minutos} min`); } catch {}
  return minutos;
}
const ritmo = () => ({ ultima_hora: enviosUltimaHora(), limite: LIMITE_HORA(), freio_ate: freioAte() > Date.now() ? new Date(freioAte()).toISOString() : null });
const FILA_HORAS = () => Math.min(168, Math.max(1, Number(process.env.FILA_ENVIO_HORAS) || 48));

function enfileirar(telefone, tipo, resumo, chamada) {
  if (q('SELECT 1 FROM fila_envio WHERE telefone = ? AND resumo = ?').get(String(telefone), resumo)) return; // já está na fila
  const agora = new Date();
  q('INSERT INTO fila_envio (telefone, tipo, resumo, chamada, criado_em, expira_em) VALUES (?,?,?,?,?,?)')
    .run(String(telefone), tipo, resumo, JSON.stringify(chamada), agora.toISOString(), new Date(agora.getTime() + FILA_HORAS() * 3600000).toISOString());
}

// Executa a chamada à API (guardada como dados, para poder repetir depois)
function executar(c) {
  return c.via === 'meta' ? meta(c.caminho, c.corpo) : evo(c.metodo, c.caminho, c.corpo);
}

async function registrar(telefone, tipo, resumo, chamada, { fila = true } = {}) {
  if (MODO_TESTE) {
    logMensagem({ direcao: 'enviada', telefone, tipo: tipo + ' (teste)', conteudo: resumo });
    console.log(`[modo teste] -> ${telefone}: ${resumo.replace(/\n/g, ' ')}`);
    return { teste: true };
  }
  const ctx = contexto.getStore() || {};
  const podeFila = fila && !ctx.semFila;
  // Freio ou limite por hora: nem tenta agora
  const espera = PROVEDOR === 'evolution' ? motivoEspera({ prioridade: ctx.prioridade }) : null;
  if (espera) {
    if (podeFila) enfileirar(telefone, tipo, resumo, chamada);
    logMensagem({ direcao: 'enviada', telefone, tipo, conteudo: resumo, ok: 0, erro: `adiada: ${espera}${podeFila ? ' (na fila)' : ''}` });
    return { erro: espera, adiado: true, enfileirado: podeFila };
  }
  try {
    const r = await executar(chamada);
    contarEnvio();
    logMensagem({ direcao: 'enviada', telefone, tipo, conteudo: resumo });
    return r;
  } catch (err) {
    if (ehLimite(err.message)) {
      acionarFreio();
      if (podeFila) enfileirar(telefone, tipo, resumo, chamada);
      logMensagem({ direcao: 'enviada', telefone, tipo, conteudo: resumo, ok: 0, erro: `${err.message} (WhatsApp limitou o número${podeFila ? '; na fila' : ''})` });
      return { erro: err.message, adiado: true, enfileirado: podeFila };
    }
    // Falhou: foi o número/a mensagem ou o WhatsApp que está desconectado?
    const desconectado = PROVEDOR === 'evolution' && (await estado()).estado !== 'open';
    const naFila = desconectado && podeFila;
    if (naFila) enfileirar(telefone, tipo, resumo, chamada);
    logMensagem({ direcao: 'enviada', telefone, tipo, conteudo: resumo, ok: 0, erro: err.message + (naFila ? ' (na fila: sai quando o WhatsApp reconectar)' : '') });
    console.error(`Falha ao enviar para ${telefone}: ${err.message}${naFila ? ' (guardada na fila)' : ''}`);
    return { erro: err.message, desconectado, enfileirado: naFila };
  }
}

// Reenvia a fila em ordem. Para na primeira falha com o WhatsApp fora; descarta o que venceu ou falhou 3 vezes com ele conectado.
let processandoFila = false;
async function processarFila(max = 30) {
  if (processandoFila || MODO_TESTE || PROVEDOR !== 'evolution') return { enviadas: 0 };
  processandoFila = true;
  let enviadas = 0;
  try {
    const agora = new Date().toISOString();
    const vencidas = q('SELECT * FROM fila_envio WHERE expira_em < ?').all(agora);
    for (const v of vencidas) logMensagem({ direcao: 'enviada', telefone: v.telefone, tipo: v.tipo, conteudo: v.resumo, ok: 0, erro: `descartada: o WhatsApp ficou desconectado por mais de ${FILA_HORAS()} h` });
    q('DELETE FROM fila_envio WHERE expira_em < ?').run(agora);
    const lista = q('SELECT * FROM fila_envio ORDER BY id LIMIT ?').all(max);
    if (!lista.length || (await estado()).estado !== 'open') return { enviadas: 0 };
    for (const m of lista) {
      if (motivoEspera()) break; // freio ou limite por hora: continua na próxima volta
      try {
        await executar(JSON.parse(m.chamada));
        contarEnvio();
        q('DELETE FROM fila_envio WHERE id = ?').run(m.id);
        logMensagem({ direcao: 'enviada', telefone: m.telefone, tipo: m.tipo + ' (reenviada)', conteudo: m.resumo });
        enviadas++;
      } catch (err) {
        if (ehLimite(err.message)) { acionarFreio(); break; }
        if ((await estado()).estado !== 'open') break; // caiu de novo: espera a próxima volta
        q('UPDATE fila_envio SET tentativas = tentativas + 1 WHERE id = ?').run(m.id);
        if (m.tentativas + 1 >= 3) {
          q('DELETE FROM fila_envio WHERE id = ?').run(m.id);
          logMensagem({ direcao: 'enviada', telefone: m.telefone, tipo: m.tipo, conteudo: m.resumo, ok: 0, erro: `descartada depois de 3 tentativas: ${err.message}` });
        }
      }
      await pausa();
    }
  } finally { processandoFila = false; }
  return { enviadas, restantes: q('SELECT COUNT(*) AS c FROM fila_envio').get().c };
}
const resumoFila = () => ({ total: q('SELECT COUNT(*) AS c FROM fila_envio').get().c, mais_antiga: q('SELECT MIN(criado_em) AS m FROM fila_envio').get().m });
const limparFila = () => q('DELETE FROM fila_envio').run().changes;

// ---------- Envio ----------
const chamadaTexto = (telefone, texto) => (PROVEDOR === 'meta'
  ? { via: 'meta', caminho: `${META_PHONE}/messages`, corpo: { messaging_product: 'whatsapp', to: telefone, type: 'text', text: { body: texto } } }
  : { via: 'evo', metodo: 'POST', caminho: `/message/sendText/${INSTANCIA}`, corpo: { number: telefone, text: texto, delay: 1200 } });
function enviarTexto(telefone, texto) {
  return registrar(telefone, 'texto', texto, chamadaTexto(telefone, texto));
}
// Põe um texto direto na fila, sem tentar agora (usado quando já se sabe que o WhatsApp caiu)
function enfileirarTexto(telefone, texto) { enfileirar(telefone, 'texto', texto, chamadaTexto(telefone, texto)); }

// Mensagem automática. tipo = lembrete | atraso | confirmado | admin
// Em lembrete e atraso o último parâmetro é o Pix, enviado sozinho para facilitar o "copiar".
async function enviarModelo(telefone, tipo, params = []) {
  if (PROVEDOR === 'meta' && MODELOS_META[tipo]) {
    const limpo = params.map((p) => String(p ?? '').replace(/[\n\t]+/g, ' ').trim() || '-');
    return registrar(telefone, 'modelo', `[${MODELOS_META[tipo]}] ${limpo.join(' | ')}`, { via: 'meta', caminho: `${META_PHONE}/messages`,
      corpo: { messaging_product: 'whatsapp', to: telefone, type: 'template',
        template: { name: MODELOS_META[tipo], language: { code: process.env.TEMPLATE_IDIOMA || 'pt_BR' },
          components: [{ type: 'body', parameters: limpo.map((t) => ({ type: 'text', text: t })) }] } } });
  }
  const r = await enviarTexto(telefone, TEXTOS[tipo](params));
  // O Pix vai logo depois; se a primeira mensagem foi para a fila, o Pix vai junto (mantém a ordem)
  if (/^(lembrete|atraso|ultimo|removido)/.test(tipo) && params[4] && (!r.erro || r.enfileirado)) {
    await esperar(MODO_TESTE ? 0 : PAUSA_FIXA ?? 1500);
    return enviarTexto(telefone, params[4]);
  }
  return r;
}

// Envia um arquivo (documento) por mensagem. Usado no backup diário.
function enviarArquivo(telefone, buffer, nome, mime, legenda) {
  if (PROVEDOR === 'meta' && !MODO_TESTE) return Promise.resolve({ erro: 'envio de arquivo não suportado com a API oficial' });
  // Arquivos (backup) não vão para a fila: o backup do dia seguinte já substitui
  return registrar(telefone, 'arquivo', `[arquivo] ${nome} (${Math.round(buffer.length / 1024)} KB)`,
    { via: 'evo', metodo: 'POST', caminho: `/message/sendMedia/${INSTANCIA}`, corpo: { number: telefone, mediatype: 'document', mimetype: mime, caption: legenda, media: buffer.toString('base64'), fileName: nome } },
    { fila: false });
}

// ---------- Recebimento ----------
// Converte o webhook da Evolution para o formato único usado em negocio.js
function normalizarEvolution(corpo) {
  const ev = String(corpo.event || '').toLowerCase().replace(/_/g, '.');
  if (ev !== 'messages.upsert') return [];
  const lista = Array.isArray(corpo.data) ? corpo.data : corpo.data?.messages || [corpo.data];
  const saida = [];
  for (const d of lista) {
    if (!d?.key || d.key.fromMe) continue;
    let jid = d.key.remoteJid || '';
    if (jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue; // ignora grupos e status
    if (jid.endsWith('@lid')) jid = d.key.remoteJidAlt || d.key.senderPn || jid; // contas novas do WhatsApp usam LID
    const from = jid.split('@')[0].split(':')[0];
    if (!/^\d{8,}$/.test(from)) continue;
    const m = d.message || {};
    let type = 'outro', texto = '';
    if (m.conversation || m.extendedTextMessage) { type = 'text'; texto = m.conversation || m.extendedTextMessage.text || ''; }
    else if (m.imageMessage) { type = 'image'; texto = m.imageMessage.caption || ''; }
    else if (m.documentMessage || m.documentWithCaptionMessage) { type = 'document'; }
    else if (m.buttonsResponseMessage || m.listResponseMessage) { type = 'text'; texto = m.buttonsResponseMessage?.selectedDisplayText || m.listResponseMessage?.title || ''; }
    const doc = m.documentMessage || m.documentWithCaptionMessage?.message?.documentMessage;
    saida.push({ from, id: d.key.id, type, text: { body: texto }, _evo: { key: d.key, base64: m.base64 || d.base64, mime: (m.imageMessage || doc)?.mimetype } });
  }
  return saida;
}

async function baixarMidia(msg) {
  if (MODO_TESTE) return null;
  if (PROVEDOR === 'meta') {
    const id = (msg.image || msg.document)?.id;
    const info = await fetch(`${META_GRAPH}/${id}`, { headers: { Authorization: `Bearer ${META_TOKEN}` } }).then((r) => r.json());
    const arq = await fetch(info.url, { headers: { Authorization: `Bearer ${META_TOKEN}` } });
    return { buffer: Buffer.from(await arq.arrayBuffer()), mime: info.mime_type || 'application/octet-stream' };
  }
  let b64 = msg._evo?.base64, mime = msg._evo?.mime;
  if (!b64) {
    const r = await evo('POST', `/chat/getBase64FromMediaMessage/${INSTANCIA}`, { message: { key: msg._evo.key }, convertToMp4: false });
    b64 = r.base64; mime = r.mimetype || mime;
  }
  return b64 ? { buffer: Buffer.from(String(b64).replace(/^data:[^,]+,/, ''), 'base64'), mime: mime || 'image/jpeg' } : null;
}

async function marcarComoLida(msg) {
  if (MODO_TESTE) return;
  try {
    if (PROVEDOR === 'meta') await meta(`${META_PHONE}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: msg.id });
    else await evo('POST', `/chat/markMessageAsRead/${INSTANCIA}`, { readMessages: [{ remoteJid: msg._evo.key.remoteJid, fromMe: false, id: msg.id }] });
  } catch {}
}

// Webhook da Meta vem assinado; o da Evolution é protegido pelo token na URL
function assinaturaValida(corpoBruto, cabecalho) {
  const segredo = process.env.META_APP_SECRET;
  if (!segredo) return true;
  if (!cabecalho || !cabecalho.startsWith('sha256=')) return false;
  const esperado = crypto.createHmac('sha256', segredo).update(corpoBruto).digest('hex');
  const recebido = cabecalho.slice(7);
  return esperado.length === recebido.length && crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recebido));
}

// ---------- Grupos (só Evolution) ----------
const suportaGrupos = () => PROVEDOR === 'evolution';

async function listarGrupos() {
  if (MODO_TESTE || !suportaGrupos()) return [];
  const r = await evo('GET', `/group/fetchAllGroups/${INSTANCIA}?getParticipants=false`);
  return (Array.isArray(r) ? r : r.groups || []).map((g) => ({ jid: g.id, nome: g.subject, membros: g.size })).sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
}

// mandarLink: se não der para adicionar direto, manda o link do grupo no privado da pessoa (quem chama controla para não repetir)
async function alterarParticipante(grupoJid, acao, telefone, { mandarLink = true } = {}) {
  const resumo = `[grupo ${acao === 'add' ? 'adicionar' : 'remover'}] ${telefone} em ${grupoJid}`;
  if (MODO_TESTE) { logMensagem({ direcao: 'enviada', telefone, tipo: 'grupo (teste)', conteudo: resumo }); return { ok: true, teste: true }; }
  if (Date.now() < freioAte()) return { ok: false, erro: motivoEspera({ prioridade: true }), adiado: true };
  try {
    contarEnvio();
    const r = await evo('POST', `/group/updateParticipant/${INSTANCIA}?groupJid=${encodeURIComponent(grupoJid)}`,
      { groupJid: grupoJid, action: acao, participants: [telefone] });
    // Algumas versões respondem 200 mesmo quando o WhatsApp recusa (ex.: privacidade do contato)
    const falha = JSON.stringify(r).match(/"status"\s*:\s*"?(403|408|409|401|not-authorized|forbidden)"?/i);
    if (falha) {
      const cod = String(falha[1]);
      // 409 ao adicionar = a pessoa JÁ está no grupo: não é erro e não precisa de link
      if (cod === '409' && acao === 'add') {
        logMensagem({ direcao: 'enviada', telefone, tipo: 'grupo', conteudo: resumo + ' (já estava no grupo)' });
        return { ok: true, jaEstava: true };
      }
      const semAdmin = ['401', 'not-authorized', 'forbidden'].includes(cod.toLowerCase());
      // Não deu para adicionar direto (403 = a pessoa só aceita entrar por convite; 401 = o bot não é administrador): manda o link do grupo
      if (acao === 'add') {
        let enviado = false;
        // Sem ser administrador o link não sai; e só manda quando quem chamou permitiu (evita repetir)
        if (mandarLink && !semAdmin) {
          try {
            const link = await linkConvite(grupoJid);
            if (link) { const e2 = await enviarTexto(telefone, `Oi! Para entrar no grupo, toque neste link: ${link}`); enviado = !(e2 && e2.erro); }
          } catch {}
        }
        const motivo = cod === '403' ? 'A pessoa não aceita ser adicionada por desconhecidos (privacidade do WhatsApp).' : semAdmin ? 'O número do bot não é administrador do grupo.' : `O WhatsApp recusou adicionar (${cod}).`;
        const e = new Error(enviado ? `${motivo} Mandei o link do grupo para ela entrar sozinha; depois marque "Já adicionei".`
          : !mandarLink ? `${motivo} O link do grupo já tinha sido enviado antes; não mandei de novo. Depois que ela entrar, marque "Já adicionei".`
          : `${motivo} Não consegui gerar o link do grupo (o bot precisa ser administrador). Mande o link você mesmo.`);
        e.linkEnviado = enviado;
        throw e;
      }
      if (semAdmin) throw new Error('O número do bot não é administrador deste grupo. Torne-o administrador no WhatsApp.');
      throw new Error(`WhatsApp recusou (${cod})`);
    }
    logMensagem({ direcao: 'enviada', telefone, tipo: 'grupo', conteudo: resumo });
    return { ok: true };
  } catch (e) {
    if (ehLimite(e.message)) acionarFreio();
    logMensagem({ direcao: 'enviada', telefone, tipo: 'grupo', conteudo: resumo, ok: 0, erro: e.message });
    return { ok: false, erro: e.message, linkEnviado: !!e.linkEnviado };
  }
}

async function linkConvite(grupoJid) {
  if (MODO_TESTE) return 'https://chat.whatsapp.com/EXEMPLO';
  const r = await evo('GET', `/group/inviteCode/${INSTANCIA}?groupJid=${encodeURIComponent(grupoJid)}`);
  return r.inviteUrl || (r.inviteCode ? `https://chat.whatsapp.com/${r.inviteCode}` : null);
}

// ---------- Conexão (QR code) ----------
async function estado() {
  if (PROVEDOR === 'meta') return { provedor: 'meta', estado: MODO_TESTE ? 'teste' : 'open' };
  if (MODO_TESTE) return { provedor: 'evolution', estado: 'teste' };
  try {
    const r = await evo('GET', `/instance/connectionState/${INSTANCIA}`);
    let st = r.instance?.state || r.state || 'close';
    if (st !== 'open') { // segunda opinião: algumas versões demoram a atualizar o connectionState
      try { const f = await evo('GET', `/instance/fetchInstances?instanceName=${encodeURIComponent(INSTANCIA)}`); const i = Array.isArray(f) ? f[0] : f; if ((i?.connectionStatus || i?.instance?.status) === 'open') st = 'open'; } catch {}
    }
    return { provedor: 'evolution', estado: st };
  } catch (e) {
    return { provedor: 'evolution', estado: /404/.test(e.message) ? 'inexistente' : 'erro', erro: e.message };
  }
}

async function conectar() {
  if (PROVEDOR !== 'evolution' || MODO_TESTE) throw new Error('Configure EVOLUTION_URL e EVOLUTION_API_KEY no .env');
  const atual = await estado();
  if (atual.estado === 'inexistente') {
    await evo('POST', '/instance/create', { instanceName: INSTANCIA, integration: 'WHATSAPP-BAILEYS', qrcode: true });
  }
  await configurarWebhook();
  await ajustarInstancia().catch((e) => console.error('Ajuste da Evolution:', e.message));
  if (atual.estado === 'open') return { conectado: true };
  const r = await evo('GET', `/instance/connect/${INSTANCIA}`);
  return { qr: r.base64 || r.qrcode?.base64 || null, codigo: r.pairingCode || null };
}

async function configurarWebhook() {
  const url = process.env.EVOLUTION_WEBHOOK_URL ||
    `http://gestor:${process.env.PORTA || 3000}/webhook/evolution`;
  const comToken = `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(process.env.WEBHOOK_TOKEN || '')}`;
  await evo('POST', `/webhook/set/${INSTANCIA}`, {
    webhook: { enabled: true, url: comToken, byEvents: false, base64: true, events: ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'GROUP_PARTICIPANTS_UPDATE'] },
  });
}

// Aviso de conexão da Evolution (connection.update): estado e código do motivo da queda
function normalizarConexao(corpo) {
  const ev = String(corpo?.event || '').toLowerCase().replace(/_/g, '.');
  if (ev !== 'connection.update') return null;
  const d = corpo.data || {};
  const estado = String(d.state || d.connection || '').toLowerCase();
  if (!estado) return null;
  const codigo = Number(d.statusReason ?? d.lastDisconnect?.error?.output?.statusCode) || null;
  return { estado, codigo };
}

// Aviso de entrada/saída no grupo (GROUP_PARTICIPANTS_UPDATE).
// Só aproveita números reais (@s.whatsapp.net). IDs anônimos do WhatsApp (@lid) não dizem o telefone: entram em "anonimos".
function normalizarGrupo(corpo) {
  const ev = String(corpo?.event || '').toLowerCase().replace(/_/g, '.');
  if (ev !== 'group-participants.update' && ev !== 'group.participants.update') return null;
  const d = corpo.data || {};
  const grupo = String(d.id || d.groupJid || '');
  if (!grupo.endsWith('@g.us')) return null;
  const numero = (cands) => { for (const c of cands) { const m = /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(c); if (m) return m[1]; } return null; };
  const cands = (p) => (typeof p === 'string' ? [p] : p && typeof p === 'object' ? [p.phoneNumber, p.pn, p.jid, p.id].filter((x) => typeof x === 'string') : []);
  const part = Array.isArray(d.participants) ? d.participants : [], extra = Array.isArray(d.participantsData) ? d.participantsData : [];
  const telefones = new Set(); let anonimos = 0;
  for (let i = 0; i < Math.max(part.length, extra.length); i++) {
    const t = numero([...cands(extra[i]), ...cands(part[i])]);
    if (t) telefones.add(t); else anonimos++;
  }
  const autor = numero(cands(d.author));
  return { grupo, acao: String(d.action || '').toLowerCase(), telefones: [...telefones], anonimos, autor };
}

// Tenta reabrir a sessão salva (sem QR). Se a sessão foi perdida, a Evolution só devolve um QR novo.
async function reconectar() {
  if (PROVEDOR !== 'evolution' || MODO_TESTE) return { ok: false };
  const r = await evo('GET', `/instance/connect/${INSTANCIA}`);
  return { ok: true, pedeQr: !!(r.base64 || r.qrcode?.base64 || r.code) };
}

// Ajusta a instância da Evolution para não sobrecarregar o WhatsApp:
// ignora mensagens de grupo (o bot não lê grupo; adicionar/remover/link continuam funcionando)
// e não baixa o histórico antigo. Cada mensagem de grupo fazia a Evolution consultar os dados do grupo
// no WhatsApp, o que gera "rate-overlimit" (429) e pode derrubar ou restringir o número.
// Para manter as configurações da Evolution como estão: EVOLUTION_AJUSTAR=nao
async function ajustarInstancia() {
  if (PROVEDOR !== 'evolution' || MODO_TESTE || /^n/i.test(String(process.env.EVOLUTION_AJUSTAR || 'sim'))) return { ajustado: false };
  const atual = await evo('GET', `/settings/find/${INSTANCIA}`).catch(() => ({}));
  const base = { rejectCall: false, msgCall: '', groupsIgnore: false, alwaysOnline: false, readMessages: false, readStatus: false, syncFullHistory: false };
  const novo = { ...base };
  for (const k of Object.keys(base)) if (atual && atual[k] !== undefined && atual[k] !== null) novo[k] = atual[k];
  if (novo.groupsIgnore === true && novo.syncFullHistory === false) return { ajustado: false, jaEstava: true };
  novo.groupsIgnore = true; novo.syncFullHistory = false;
  await evo('POST', `/settings/set/${INSTANCIA}`, novo);
  console.log('Evolution: mensagens de grupo ignoradas e histórico antigo desligado (evita limite do WhatsApp)');
  return { ajustado: true };
}

async function desconectar() {
  if (PROVEDOR !== 'evolution' || MODO_TESTE) return;
  await evo('DELETE', `/instance/logout/${INSTANCIA}`);
}

module.exports = {
  normalizarConexao, normalizarGrupo, reconectar, configurarWebhook, ajustarInstancia, prioridade, motivoEspera, ritmo, semFila, enfileirar, enfileirarTexto, processarFila, resumoFila, limparFila,
  PROVEDOR, MODO_TESTE, enviarTexto, enviarArquivo, enviarModelo, pausa, normalizarEvolution, baixarMidia, marcarComoLida,
  assinaturaValida, catalogoTextos, salvarTextos, restaurarTextos, suportaGrupos, listarGrupos, alterarParticipante, linkConvite, estado, conectar, desconectar,
};
