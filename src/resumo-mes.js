// Resumo do mês para você: no dia 1º (a partir da HORA_ENVIO) chega no WhatsApp, e no e-mail se configurado,
// o fechamento do mês anterior: quanto entrou, custo, lucro, quem saiu e grupos no prejuízo.
// Desligar: RESUMO_MENSAL=nao no .env
const { q, getConfig, setConfig } = require('./db');
const u = require('./util');

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeMes = (comp) => { const [a, m] = comp.split('-').map(Number); return `${MESES[m - 1]}/${a}`; };
const reais = (v) => `${v < 0 ? '−' : ''}R$ ${u.brl(Math.abs(v))}`;
const MOTIVO = { cancelou: 'cancelou', removido: 'removido' };

function dados(comp) {
  const n = require('./negocio');
  const r = n.resumoFinanceiro(comp), ant = n.resumoFinanceiro(u.somarMes(comp, -1));
  const ini = `${comp}-01`, fim = `${u.somarMes(comp, 1)}-01`;
  const mov = require('./indicadores').movimento(comp, 1)[0];
  const sairam = q(`SELECT m.nome, s.nome AS servico, m.saiu_motivo FROM membros m JOIN servicos s ON s.id = m.servico_id
                    WHERE m.ativo = 0 AND m.saiu_em >= ? AND m.saiu_em < ? AND m.saiu_motivo IN ('cancelou','removido') ORDER BY m.saiu_em`).all(ini, fim);
  const grupos = q(`SELECT s.nome,
        (SELECT COALESCE(SUM(p.valor),0) FROM pagamentos p JOIN membros m ON m.id = p.membro_id
           WHERE m.servico_id = s.id AND p.competencia = ? AND p.status = 'pago') AS recebido,
        (SELECT c.valor FROM custos c WHERE c.servico_id = s.id AND c.competencia = ?) AS custo
      FROM servicos s WHERE s.ativo = 1 ORDER BY s.nome`).all(comp, comp)
    .filter((g) => g.custo != null).map((g) => ({ ...g, lucro: g.recebido - g.custo }));
  return { comp, r, ant, mov, sairam, prejuizo: grupos.filter((g) => g.lucro < 0).sort((a, b) => a.lucro - b.lucro) };
}

// Texto curto (cabe numa mensagem de WhatsApp)
function montarTexto(comp) {
  const d = dados(comp), r = d.r;
  const dif = r.lucro - d.ant.lucro;
  const linhas = [
    `📊 Resumo de ${nomeMes(comp)}`,
    '',
    `Recebido: ${reais(r.recebido)}${r.previsto ? ` de ${reais(r.previsto)} previstos` : ''}`,
    `Custo das assinaturas: ${reais(r.custo)}`,
    `Lucro: ${reais(r.lucro)}${d.ant.recebido || d.ant.custo ? ` (${dif === 0 ? 'igual a' : dif > 0 ? `${reais(dif)} a mais que` : `${reais(-dif)} a menos que`} ${MESES[Number(u.somarMes(comp, -1).slice(5)) - 1]})` : ''}`,
    `Mensalidades pagas: ${r.pagos} de ${r.total}${r.a_receber > 0 ? ` · ainda em aberto: ${reais(r.a_receber)}` : ''}`,
    `Clientes: ${d.mov.entradas} ${d.mov.entradas === 1 ? 'entrou' : 'entraram'} · ${d.mov.saidas} ${d.mov.saidas === 1 ? 'saiu' : 'saíram'}${d.mov.desistiu ? ` · ${d.mov.desistiu} ${d.mov.desistiu === 1 ? 'escolheu um plano e não pagou' : 'escolheram um plano e não pagaram'}` : ''}`,
  ];
  if (d.sairam.length) {
    const nomes = d.sairam.slice(0, 6).map((m) => `${m.nome} (${m.servico}, ${MOTIVO[m.saiu_motivo] || m.saiu_motivo})`);
    linhas.push('', `Saíram: ${nomes.join('; ')}${d.sairam.length > 6 ? `; e mais ${d.sairam.length - 6}` : ''}`);
  }
  linhas.push('', d.prejuizo.length
    ? `⚠️ No prejuízo: ${d.prejuizo.slice(0, 5).map((g) => `${g.nome} (${reais(g.lucro)})`).join('; ')}${d.prejuizo.length > 5 ? `; e mais ${d.prejuizo.length - 5}` : ''}. Veja vagas livres e preço na Visão geral.`
    : '✅ Nenhum grupo no prejuízo.');
  return linhas.join('\n');
}

const ligado = () => !/^n/i.test(String(process.env.RESUMO_MENSAL || 'sim'));

// Chamado pelo agendador. Manda uma vez por mês, do dia 1º ao 3 (se o servidor estava fora no dia 1º).
async function resumoMensal(agora = new Date()) {
  const n = require('./negocio');
  if (!ligado() || !n.cfg.admin()) return { pulou: true };
  if (agora.getDate() > 3 || agora.getHours() < n.cfg.horaEnvio()) return { pulou: true };
  const comp = u.somarMes(u.competenciaDe(agora), -1);
  if (getConfig('resumo_mes_enviado') === comp) return { pulou: true };
  setConfig('resumo_mes_enviado', comp); // marca antes: se algo falhar, não repete a cada 10 minutos
  if (!q('SELECT 1 FROM pagamentos WHERE competencia = ? LIMIT 1').get(comp)) return { pulou: true, vazio: true };
  const texto = montarTexto(comp);
  let whatsapp = false, email = false;
  try { await n.avisarAdmin(texto); whatsapp = true; } catch (e) { console.error('Resumo do mês (WhatsApp):', e.message); }
  const em = require('./email');
  const para = process.env.ALERTA_EMAIL || process.env.GMAIL_USUARIO;
  if (para && em.podeEnviar()) {
    try { await em.enviarEmail(para, `GroupStreaming: resumo de ${nomeMes(comp)}`, texto.replace(/^📊 /, '')); email = true; } catch (e) { console.error('Resumo do mês (e-mail):', e.message); }
  }
  require('./atividade').registrar('bot', `Resumo de ${nomeMes(comp)} enviado para você`);
  return { comp, whatsapp, email };
}

module.exports = { montarTexto, resumoMensal, dados };
