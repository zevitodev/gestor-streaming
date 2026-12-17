// Indicadores do negócio para a Visão geral: atraso, entradas e saídas, vagas paradas e grupos no prejuízo.
// Só leitura: nada aqui grava no banco.
const { q } = require('./db');
const u = require('./util');

const arred = (v) => Math.round(v * 100) / 100;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null); // uma casa decimal; null = sem base

// Dinheiro vencido e não pago hoje, de clientes ativos (quem ainda não pagou a primeira vez fica de fora)
function atrasoAgora(hojeIso) {
  const r = q(`SELECT COALESCE(SUM(p.valor),0) AS valor, COUNT(*) AS itens, COUNT(DISTINCT m.telefone) AS clientes
               FROM pagamentos p JOIN membros m ON m.id = p.membro_id
               WHERE m.ativo = 1 AND m.aguarda_pagamento = 0 AND p.status = 'pendente' AND p.vencimento < ?`).get(hojeIso);
  return { valor: arred(r.valor), itens: r.itens, clientes: r.clientes };
}

// Do que venceu nos últimos 90 dias, quanto ainda não foi pago (comprovante em conferência conta como pago)
function inadimplencia90(hojeIso) {
  const de = u.isoData(new Date(u.hoje().getTime() - 90 * 864e5));
  const r = q(`SELECT COALESCE(SUM(p.valor),0) AS vencido,
                      COALESCE(SUM(CASE WHEN p.status = 'pendente' THEN p.valor END),0) AS aberto
               FROM pagamentos p JOIN membros m ON m.id = p.membro_id
               WHERE p.status != 'isento' AND p.vencimento >= ? AND p.vencimento < ?
                 AND NOT (m.ativo = 1 AND m.aguarda_pagamento = 1)`).get(de, hojeIso);
  return { vencido: arred(r.vencido), aberto: arred(r.aberto), pct: pct(r.aberto, r.vencido) };
}

// Entradas e saídas mês a mês. Quem escolheu um plano e não pagou não conta como entrada (é "desistência").
// Quem saiu antes desta versão não tem data de saída e fica fora da conta.
function movimento(competencia, meses = 6) {
  const lista = [];
  for (let i = -(meses - 1); i <= 0; i++) {
    const comp = u.somarMes(competencia, i);
    const ini = `${comp}-01`, fim = `${u.somarMes(comp, 1)}-01`;
    const base = q(`SELECT COUNT(*) AS c FROM membros
                    WHERE substr(criado_em,1,10) < ? AND COALESCE(saiu_motivo,'') != 'nao_pagou'
                      AND ((ativo = 1 AND aguarda_pagamento = 0) OR (ativo = 0 AND saiu_em >= ?))`).get(ini, ini).c;
    const entradas = q(`SELECT COUNT(*) AS c FROM membros
                        WHERE substr(criado_em,1,10) >= ? AND substr(criado_em,1,10) < ?
                          AND COALESCE(saiu_motivo,'') != 'nao_pagou' AND NOT (ativo = 1 AND aguarda_pagamento = 1)`).get(ini, fim).c;
    const s = q(`SELECT SUM(saiu_motivo = 'cancelou') AS cancelou, SUM(saiu_motivo = 'removido') AS removido,
                        SUM(saiu_motivo = 'nao_pagou') AS desistiu
                 FROM membros WHERE ativo = 0 AND saiu_em >= ? AND saiu_em < ?`).get(ini, fim);
    const saidas = (s.cancelou || 0) + (s.removido || 0);
    lista.push({ competencia: comp, base, entradas, saidas, cancelou: s.cancelou || 0, removido: s.removido || 0, desistiu: s.desistiu || 0, churn_pct: pct(saidas, base) });
  }
  return lista;
}

// Quanto tempo quem saiu ficou, em meses (média)
function permanencia() {
  const r = q(`SELECT AVG(julianday(saiu_em) - julianday(substr(criado_em,1,10))) AS dias, COUNT(*) AS n
               FROM membros WHERE ativo = 0 AND saiu_em IS NOT NULL AND saiu_motivo IN ('cancelou','removido')`).get();
  return { meses: r.n ? Math.round((r.dias / 30.44) * 10) / 10 : null, saidas: r.n };
}

// Situação de cada grupo. Recebe os grupos já calculados pelo painel (com ocupadas, custo e lucro previsto).
function grupos(servicos) {
  const ex = require('./extras');
  return servicos.map((s) => {
    const livres = Math.max(0, s.vagas - s.ocupadas);
    const porVaga = ex.valorSugerido(s.id);
    const lotado = arred(s.vagas * porVaga - s.custo); // lucro se todas as vagas pagassem o valor atual
    let estado = 'ok';
    if (lotado < 0) estado = 'prejuizo_lotado';
    else if (s.lucro_previsto < 0) estado = 'prejuizo';
    else if (livres > 0) estado = 'vagas';
    return { id: s.id, nome: s.nome, vagas: s.vagas, ocupadas: s.ocupadas, livres, por_vaga: porVaga,
      parado: arred(livres * porVaga), lucro_previsto: arred(s.lucro_previsto), lucro_lotado: lotado, estado };
  });
}

function indicadores(competencia, servicos) {
  const hojeIso = u.isoData(u.hoje());
  const g = grupos(servicos);
  const ativos = q('SELECT COUNT(*) AS c, COUNT(DISTINCT telefone) AS pessoas FROM membros WHERE ativo = 1 AND aguarda_pagamento = 0').get();
  const mov = movimento(competencia);
  const tri = mov.slice(-3);
  const base3 = tri.reduce((t, x) => t + x.base, 0);
  return {
    ativos: ativos.c, pessoas: ativos.pessoas,
    atraso: atrasoAgora(hojeIso),
    inadimplencia: inadimplencia90(hojeIso),
    movimento: mov,
    churn_3m_pct: pct(tri.reduce((t, x) => t + x.saidas, 0), base3),
    permanencia: permanencia(),
    vagas_livres: g.reduce((t, x) => t + x.livres, 0),
    parado: arred(g.reduce((t, x) => t + x.parado, 0)),
    grupos: g,
    sem_data_saida: q('SELECT COUNT(*) AS c FROM membros WHERE ativo = 0 AND saiu_em IS NULL').get().c,
  };
}

module.exports = { indicadores, atrasoAgora, inadimplencia90, movimento, permanencia, grupos };
