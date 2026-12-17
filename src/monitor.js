// Monitoramento: avisos para você quando algo importante falha, mesmo sem abrir o painel.
// - alertar(): manda pelo WhatsApp (vai para a fila se ele estiver fora) e por e-mail (se configurado)
// - batimento a cada minuto: ao ligar de novo, o bot sabe quanto tempo o servidor ficou fora e te avisa
// - ping externo (MONITOR_URL): um serviço grátis como healthchecks.io te avisa se o servidor parar de responder
const { q, getConfig, setConfig } = require('./db');

async function alertar(assunto, texto) {
  const n = require('./negocio');
  const em = require('./email');
  try { await n.avisarAdmin(`⚠️ ${assunto}\n${texto}`); } catch (e) { console.error('Alerta no WhatsApp:', e.message); }
  const para = process.env.ALERTA_EMAIL || process.env.GMAIL_USUARIO;
  if (para && em.podeEnviar()) {
    try { await em.enviarEmail(para, `GroupStreaming: ${assunto}`, texto); } catch (e) { console.error('Alerta por e-mail:', e.message); }
  }
}

function bancoOk() {
  try { return q('SELECT 1 AS ok').get().ok === 1; } catch { return false; }
}

function batimento() { setConfig('batimento', String(Date.now())); }

// Chamado ao iniciar: compara com o último batimento salvo
async function conferirParada(agora = Date.now()) {
  const ultimo = Number(getConfig('batimento') || 0);
  batimento();
  if (!ultimo) return null;
  const minutos = Math.round((agora - ultimo) / 60000);
  if (minutos < 15) return null; // reinício normal (atualização, por exemplo)
  const fmt = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const duracao = minutos >= 120 ? `${Math.round(minutos / 60)} horas` : `${minutos} minutos`;
  const texto = `O sistema ficou fora do ar de ${fmt(ultimo)} até ${fmt(agora)} (cerca de ${duracao}). Já voltou: as cobranças e mensagens pendentes saem agora. Se não foi você que desligou, confira o servidor (memória, disco, reinícios).`;
  require('./atividade').registrar('bot', `Sistema voltou depois de ${duracao} fora do ar`);
  await alertar('o sistema ficou fora do ar', texto);
  return { minutos };
}

// Ping para um monitor externo. Com healthchecks.io, o WhatsApp desconectado há mais de 10 min vira "falha".
async function pingExterno() {
  const url = String(process.env.MONITOR_URL || '').trim();
  if (!/^https:\/\/[^\s]+$/i.test(url)) return { pulou: true };
  const wa = require('./whatsapp');
  let alvo = url;
  if (!bancoOk()) return { pulou: true, motivo: 'banco' }; // sem ping = o monitor avisa
  const caiu = getConfig('wa_caiu_desde');
  if (!wa.MODO_TESTE && caiu && Date.now() - new Date(caiu).getTime() > 10 * 60000) {
    if (/hc-ping\.com/i.test(url)) alvo = url.replace(/\/+$/, '') + '/fail';
    else return { pulou: true, motivo: 'whatsapp' };
  }
  try {
    const r = await fetch(alvo, { method: 'GET', signal: AbortSignal.timeout(10000) });
    return { ok: r.ok, falha: alvo !== url };
  } catch (e) { return { ok: false, erro: e.message }; }
}

module.exports = { alertar, bancoOk, batimento, conferirParada, pingExterno };
