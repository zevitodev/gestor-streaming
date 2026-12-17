// Termos de uso com aceite registrado.
// Cada texto salvo vira uma versão (com hash SHA-256 do texto). Cada aceite guarda quem, qual versão, o hash,
// quando, o IP e o navegador. O aceite feito no cadastro só "vale" depois que a pessoa confirma o número
// com o código do WhatsApp (até lá, qualquer um poderia ter digitado o número de outra pessoa).
const crypto = require('node:crypto');
const { db, q } = require('./db');
const u = require('./util');

db.exec(`
CREATE TABLE IF NOT EXISTS termos_versoes (
  versao    INTEGER PRIMARY KEY AUTOINCREMENT,
  texto     TEXT NOT NULL,
  hash      TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS termos_aceites (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  telefone    TEXT NOT NULL,
  tel_chave   TEXT NOT NULL,                 -- telefone sem o 9 extra, para achar a mesma pessoa
  nome        TEXT,
  versao      INTEGER NOT NULL REFERENCES termos_versoes(versao),
  hash        TEXT NOT NULL,                 -- hash do texto aceito (prova de qual texto foi)
  ip          TEXT,
  navegador   TEXT,
  origem      TEXT NOT NULL,                 -- cadastro | area
  verificado  INTEGER NOT NULL DEFAULT 0,    -- 1 = número confirmado pelo código do WhatsApp
  quando      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  verificado_em TEXT
);
CREATE INDEX IF NOT EXISTS idx_aceites_chave ON termos_aceites (tel_chave, versao);
`);

const TAM_MIN = 200, TAM_MAX = 30000;
const hashTexto = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const chave = (tel) => { const t = u.normalizarTelefone(tel); return t.startsWith('55') && t.length === 13 && t[4] === '9' ? t.slice(0, 4) + t.slice(5) : t; };
const limpar = (t) => String(t || '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();

// Versão em vigor (null = termos não configurados: nada é exigido)
function atual() {
  return q('SELECT * FROM termos_versoes ORDER BY versao DESC LIMIT 1').get() || null;
}

function salvar(texto) {
  const t = limpar(texto);
  if (t.length < TAM_MIN) throw new Error(`Os termos precisam ter pelo menos ${TAM_MIN} caracteres.`);
  if (t.length > TAM_MAX) throw new Error(`Os termos podem ter no máximo ${TAM_MAX} caracteres.`);
  if (/\[[A-ZÀ-Ú][A-ZÀ-Ú ]{3,}[^\]]*\]/.test(t)) throw new Error('Ainda há campos entre colchetes para preencher (ex.: [SEU NOME]). Complete ou apague antes de publicar.');
  const h = hashTexto(t);
  const a = atual();
  if (a && a.hash === h) return { versao: a.versao, nova: false };
  const r = q('INSERT INTO termos_versoes (texto, hash) VALUES (?, ?)').run(t, h);
  return { versao: Number(r.lastInsertRowid), nova: true };
}

// A pessoa (por telefone) já aceitou a versão atual, com o número confirmado?
function aceitou(tel, versao = (atual() || {}).versao) {
  if (!versao) return true;
  return !!q('SELECT 1 FROM termos_aceites WHERE tel_chave = ? AND versao = ? AND verificado = 1 LIMIT 1').get(chave(tel), versao);
}

function registrar({ telefone, nome, versao, ip, navegador, origem, verificado }) {
  const a = atual();
  if (!a) return null;
  if (Number(versao) !== a.versao) { const e = new Error('Os termos foram atualizados. Leia a versão nova e aceite de novo.'); e.termosDesatualizados = true; throw e; }
  const tel = u.normalizarTelefone(telefone);
  if (verificado && aceitou(tel, a.versao)) return { ok: true, ja: true };
  q(`INSERT INTO termos_aceites (telefone, tel_chave, nome, versao, hash, ip, navegador, origem, verificado, verificado_em)
     VALUES (?,?,?,?,?,?,?,?,?, CASE WHEN ? = 1 THEN datetime('now','localtime') END)`)
    .run(tel, chave(tel), String(nome || '').slice(0, 60) || null, a.versao, a.hash, String(ip || '').slice(0, 64) || null,
      String(navegador || '').slice(0, 300) || null, origem, verificado ? 1 : 0, verificado ? 1 : 0);
  return { ok: true };
}

// Chamado quando a pessoa confirma o código do WhatsApp: os aceites feitos no cadastro (últimas 24 h) passam a valer
function confirmarNumero(tel) {
  q(`UPDATE termos_aceites SET verificado = 1, verificado_em = datetime('now','localtime')
     WHERE tel_chave = ? AND verificado = 0 AND quando >= datetime('now','localtime','-1 day')`).run(chave(tel));
}

// Para o painel: versão atual, histórico de versões, últimos aceites e quem ainda não aceitou
function resumo() {
  const a = atual();
  const versoes = q('SELECT versao, hash, criado_em, (SELECT COUNT(*) FROM termos_aceites x WHERE x.versao = v.versao AND x.verificado = 1) AS aceites FROM termos_versoes v ORDER BY versao DESC LIMIT 20').all();
  const aceites = q(`SELECT id, telefone, nome, versao, ip, navegador, origem, verificado, quando, verificado_em
                     FROM termos_aceites ORDER BY id DESC LIMIT 100`).all();
  let pendentes = [];
  if (a) {
    const vistos = new Set();
    for (const m of q('SELECT nome, telefone FROM membros WHERE ativo = 1 ORDER BY nome').all()) {
      const k = chave(m.telefone);
      if (vistos.has(k)) continue; vistos.add(k);
      if (!aceitou(m.telefone, a.versao)) pendentes.push({ nome: m.nome, telefone: m.telefone });
    }
  }
  return { atual: a, versoes, aceites, pendentes };
}

// Arquivo CSV com todos os aceites (para guardar como prova)
function csvAceites() {
  const linhas = q('SELECT a.*, v.criado_em AS versao_de FROM termos_aceites a JOIN termos_versoes v ON v.versao = a.versao ORDER BY a.id').all();
  const c = (v) => { const s = v == null ? '' : String(v); return /[";\n,]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
  const cab = ['id', 'quando', 'nome', 'telefone', 'versao', 'versao_publicada_em', 'hash_do_texto', 'origem', 'numero_confirmado', 'confirmado_em', 'ip', 'navegador'];
  return '﻿' + [cab.join(';'), ...linhas.map((l) => [l.id, l.quando, l.nome, l.telefone, l.versao, l.versao_de, l.hash, l.origem, l.verificado ? 'sim' : 'não', l.verificado_em, l.ip, l.navegador].map(c).join(';'))].join('\n') + '\n';
}

// Regras em vigor no sistema, para o texto dos termos bater com o que o bot faz de verdade
function parametrosAtuais() {
  const n = require('./negocio');
  const ex = require('./extras');
  const mu = ex.configMulta();
  const tabela = ex.tabelaAntecipar();
  return {
    nomeServico: process.env.NOME_SERVICO || 'GroupStreaming',
    multaPct: mu.pct > 0 || mu.valor > 0 ? (mu.valor > 0 ? ex.MULTA_MAX_PCT : mu.pct) : 0,
    multaApos: mu.apos,
    removerDias: n.cfg.removerDias(),
    taxaReativacao: n.cfg.taxaReativacao(),
    prazoCadastro: Math.min(14, Math.max(1, Math.round(Number(process.env.CADASTRO_PRAZO_DIAS)) || 2)),
    pausaMax: Math.min(12, Math.max(1, Number(process.env.PAUSA_MAX_MESES) || 3)),
    indicacaoPct: ex.indicacaoPct(),
    antecipar: tabela,
    mensagensDias: Number(process.env.MENSAGENS_DIAS_MANTER) || 90,
    mostrarMembros: String(process.env.MOSTRAR_MEMBROS || 'sim').toLowerCase() !== 'nao',
  };
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const pctBR = (v) => String(v).replace('.', ',');
const reais = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`;

// Modelo dos termos. É RASCUNHO: os campos entre colchetes precisam ser preenchidos e o texto revisado antes de publicar.
// As regras de multa, prazo, taxa, pausa, indicação e desconto vêm do que está configurado no sistema.
function modelo(opcoes = {}) {
  const p = { nomeServico: 'GroupStreaming', multaPct: 0, multaApos: 3, removerDias: 5, taxaReativacao: 0, prazoCadastro: 2, pausaMax: 3, indicacaoPct: 0, antecipar: [], mensagensDias: 90, mostrarMembros: true, ...opcoes };
  const h = u.hoje();
  const data = `${h.getDate()} de ${MESES[h.getMonth()]} de ${h.getFullYear()}`;

  const atraso = [];
  if (p.multaPct > 0) atraso.push(`Se o pagamento atrasar mais de ${p.multaApos} ${p.multaApos === 1 ? 'dia' : 'dias'}, é cobrada uma multa de até ${pctBR(p.multaPct)}% do valor da mensalidade, uma única vez por mensalidade. Não cobramos juros.`);
  else atraso.push('Não cobramos multa nem juros por atraso.');
  atraso.push(`Depois de ${p.removerDias} ${p.removerDias === 1 ? 'dia' : 'dias'} de atraso, seu acesso é suspenso e você é retirado do grupo do WhatsApp até pagar. Você recebe um aviso antes disso.`);
  if (p.taxaReativacao > 0) atraso.push(`Se houver suspensão, é cobrada uma taxa de reativação de ${reais(p.taxaReativacao)} para voltar ao grupo. Essa taxa não é cobrada se já houve multa naquela mensalidade.`);
  atraso.push('Assim que o pagamento é confirmado, você volta ao grupo e o acesso é liberado de novo.');
  atraso.push('As cobranças são feitas só com você, pelo WhatsApp, de forma reservada. Os outros participantes do grupo nunca veem que você está em atraso.');

  const pagamento = [
    'O valor da mensalidade e o dia de vencimento aparecem na área do cliente e nas mensagens de cobrança.',
    'O pagamento é feito por Pix. Quando o Pix é gerado pela área do cliente, a confirmação é automática. Se você mandar um comprovante pelo WhatsApp, o responsável confere antes de dar baixa.',
    'Você recebe um lembrete antes do vencimento e um aviso no dia.',
  ];
  if (p.antecipar.length) pagamento.push(`Você pode pagar meses adiantados pela área do cliente, com desconto: ${p.antecipar.map((f) => `${pctBR(f.pct)}% a partir de ${f.meses} meses`).join('; ')}.`);

  const sec = (num, titulo, itens) => `${num}. ${titulo}\n${itens.filter(Boolean).map((t, i) => (itens.filter(Boolean).length > 1 ? `${num}.${i + 1}. ${t}` : t)).join('\n')}`;

  const partes = [
    `TERMOS DE USO – ${p.nomeServico}\nVersão de ${data}`,
    `RESUMO
• Você paga uma mensalidade pela sua vaga em um grupo de streaming e tem acesso enquanto estiver em dia.
• Sem fidelidade: cancele quando quiser, sem multa.
• Arrependimento: em até 7 dias depois do primeiro pagamento, você pode desistir e receber tudo de volta.
• ${p.multaPct > 0 ? `Atraso: multa de até ${pctBR(p.multaPct)}% e, depois de ${p.removerDias} dias, suspensão do acesso.` : `Atraso: sem multa; depois de ${p.removerDias} dias, suspensão do acesso.`}
• Não altere a senha nem os dados da conta e use só o seu perfil.
• Seus dados são usados só para o serviço. ${p.mostrarMembros ? 'Os outros participantes veem seu primeiro nome e se o mês está pago ou em aberto (nunca se você está em atraso) e, ' : 'Os outros participantes '}${p.mostrarMembros ? 'no grupo do WhatsApp, o seu número.' : 'veem o seu número no grupo do WhatsApp.'}
Este resumo não substitui o texto completo abaixo.`,
    sec(1, 'Quem é o responsável', [
      'Este serviço é organizado por [NOME COMPLETO OU RAZÃO SOCIAL], inscrito no [CPF OU CNPJ], com endereço em [ENDEREÇO COMPLETO] ("responsável").',
      'Atendimento: WhatsApp [WHATSAPP DE ATENDIMENTO] e e-mail [E-MAIL DE CONTATO].',
    ]),
    sec(2, 'O que é o serviço', [
      'O responsável é titular de assinaturas de serviços de streaming e organiza grupos para dividir o custo delas. Cada participante paga uma mensalidade pela sua vaga e recebe os dados de acesso à conta do seu grupo enquanto estiver em dia.',
      'O responsável não é representante, parceiro nem revendedor oficial das plataformas de streaming. As marcas e o conteúdo pertencem às próprias plataformas.',
      'IMPORTANTE: as plataformas definem as regras de uso das contas delas e podem limitar ou proibir o uso compartilhado, exigir verificação de dispositivo ou residência, mudar preços ou encerrar contas. Leia o item 8, que explica o que acontece nesses casos.',
    ]),
    sec(3, 'Quem pode participar', [
      'É preciso ter 18 anos ou mais. Menores de idade só podem participar com cadastro feito e pago por um responsável legal, que responde pelo uso.',
      'Você deve informar seu nome verdadeiro e um número de WhatsApp que seja seu.',
    ]),
    sec(4, 'Cadastro e entrada no grupo', [
      'O cadastro é feito na área do cliente ou pelo responsável. Para entrar na área do cliente, você recebe um código no seu WhatsApp; não compartilhe esse código.',
      `Ao escolher um grupo com vaga, ela fica reservada por ${p.prazoCadastro} ${p.prazoCadastro === 1 ? 'dia' : 'dias'} para o primeiro pagamento. Se você não pagar nesse prazo, a reserva é cancelada sem nenhum custo.`,
      'O acesso à conta e a entrada no grupo do WhatsApp são liberados depois que o pagamento é confirmado.',
      'Sem vaga disponível, você pode entrar na lista de espera e é avisado pelo WhatsApp quando uma vaga abrir.',
    ]),
    sec(5, 'Mensalidade e pagamento', pagamento),
    sec(6, 'Atraso', atraso.filter(Boolean)),
    sec(7, 'Reajuste de preço', [
      'O valor pode ser reajustado, por exemplo quando a plataforma aumenta o preço da assinatura.',
      'Todo reajuste é avisado pelo WhatsApp com pelo menos 30 dias de antecedência. Se não concordar, você pode cancelar antes de o novo valor valer, sem nenhum custo.',
    ]),
    sec(8, 'Disponibilidade, bloqueios e troca de senha', [
      'O responsável mantém a assinatura paga e os dados de acesso atualizados. Quando a senha mudar, você recebe a nova pela área do cliente ou pelo WhatsApp.',
      'Algumas plataformas pedem um código de verificação para entrar. Nesses casos, peça o código pelo WhatsApp do serviço.',
      'Se o acesso ficar indisponível por mais de 3 dias seguidos, por falha da conta ou da plataforma, você recebe de volta, ou como desconto na próxima mensalidade, a sua escolha, o valor proporcional aos dias sem acesso.',
      'IMPORTANTE: se a plataforma bloquear de vez o uso compartilhado ou encerrar a conta, o grupo pode ser encerrado. Nesse caso, você recebe de volta o valor proporcional aos dias pagos e não usados, incluindo meses pagos adiantados.',
      'Instabilidades, mudanças de catálogo e a qualidade do conteúdo são de responsabilidade da plataforma de streaming.',
    ]),
    sec(9, 'Regras de uso', [
      'Não altere a senha, o e-mail, o plano, os perfis de outras pessoas nem os dados de pagamento da conta.',
      'Use apenas o perfil indicado para você e não passe os dados de acesso para pessoas de fora do grupo.',
      'Respeite os limites de telas e dispositivos do plano.',
      'IMPORTANTE: se você descumprir estas regras, recebe um aviso. Se repetir, ou em caso grave (como trocar a senha da conta), você pode ser removido do grupo. Na remoção, você recebe de volta o valor dos dias pagos e não usados. Do valor devolvido podem ser descontados prejuízos que a violação comprovadamente causou ao grupo, como a cobrança de uma taxa pela plataforma.',
    ]),
    sec(10, 'Pausa', [
      `Você pode pedir pausa de 1 a ${p.pausaMax} ${p.pausaMax === 1 ? 'mês' : 'meses'} pela área do cliente. O pedido é analisado pelo responsável e você é avisado da resposta.`,
      'Durante a pausa você não paga e fica sem acesso, mas sua vaga continua reservada. Ao final, as cobranças recomeçam e o acesso volta normalmente.',
    ]),
    sec(11, 'Cancelamento e arrependimento', [
      'Não há fidelidade nem multa por cancelamento. Peça o cancelamento a qualquer momento pela área do cliente ou pelo WhatsApp de atendimento; o responsável confirma o pedido e a data em que ele vale.',
      'O cancelamento vale a partir do fim do período já pago. Até lá, seu acesso continua normal e nada mais é cobrado depois.',
      'Meses pagos adiantados que ainda não começaram são devolvidos pelo valor que você efetivamente pagou por eles, com o desconto aplicado.',
      'Direito de arrependimento: em até 7 dias depois do primeiro pagamento, você pode desistir e receber de volta o valor pago, integralmente.',
      'Devoluções são feitas por Pix, na chave que você indicar, em até 10 dias depois do pedido.',
    ]),
    p.indicacaoPct > 0 ? sec(12, 'Indicação', [
      `Se alguém que você indicou entrar e pagar a primeira mensalidade, você ganha ${pctBR(p.indicacaoPct)}% de desconto em uma mensalidade. As regras aparecem na área do cliente.`,
    ]) : null,
    sec('X', 'Mensagens pelo WhatsApp', [
      'Ao aceitar estes termos, você concorda em receber pelo WhatsApp mensagens sobre o serviço: cobranças, lembretes, recibos, códigos de acesso, avisos de troca de senha e comunicados sobre o seu grupo.',
      'Não enviamos propaganda de outros produtos. O número do serviço é usado só para este atendimento.',
    ]),
    sec('X', 'Seus dados pessoais', [
      `Dados que guardamos: nome; número de WhatsApp; grupos de que participa; valores, vencimentos e histórico de pagamentos; comprovantes enviados; pedidos de pausa, cancelamento e ajuda; mensagens trocadas com o número do serviço (apagadas automaticamente depois de ${p.mensagensDias} dias); e o registro do aceite destes termos (data, hora, endereço IP, navegador e a versão aceita).`,
      'Para que usamos: prestar o serviço, cobrar, confirmar pagamentos, dar acesso, atender pedidos e comprovar o aceite destes termos. Não vendemos seus dados e não os usamos para publicidade.',
      'Quem mais tem acesso: o Mercado Pago, para processar o Pix; o provedor do WhatsApp, para enviar as mensagens; o serviço de hospedagem do sistema; e o serviço de e-mail onde ficam as cópias de segurança, que são criptografadas. Uma pessoa de apoio do responsável pode ver nomes, telefones e situação de pagamento, para ajudar no atendimento.',
      p.mostrarMembros ? 'Os outros participantes do seu grupo veem, na área do cliente, o seu primeiro nome e se a mensalidade do mês está paga, em conferência ou em aberto. Eles nunca veem se você está em atraso nem quanto você paga.' : null,
      'IMPORTANTE: como em qualquer grupo do WhatsApp, os outros participantes do grupo do seu streaming podem ver o seu número e o nome do seu perfil no WhatsApp.',
      'As senhas das contas de streaming e os links de convite ficam guardados de forma criptografada.',
      'Por quanto tempo: enquanto você for cliente e, depois disso, pelo prazo necessário para cumprir obrigações legais e para a defesa de direitos em eventual cobrança ou processo.',
      'Seus direitos: pedir confirmação, acesso, correção, cópia ou exclusão dos seus dados, além de informações sobre com quem eles são compartilhados, pelo contato do item 1. Alguns dados podem continuar guardados quando a lei exigir ou permitir. Você também pode reclamar à Autoridade Nacional de Proteção de Dados (ANPD).',
      'Este tratamento segue a Lei Geral de Proteção de Dados Pessoais (Lei nº 13.709/2018).',
    ]),
    sec('X', 'Mudanças nestes termos', [
      'Quando estes termos mudarem, a nova versão aparece na área do cliente. Você precisa aceitá-la para entrar em novos grupos.',
      'Se não concordar com a nova versão, você pode cancelar sem nenhum custo. Mudanças de preço seguem o item 7.',
    ]),
    sec('X', 'Dúvidas e solução de problemas', [
      'Qualquer problema pode ser resolvido pelo atendimento do item 1, que responde em até [PRAZO DE RESPOSTA, EX.: 2 DIAS ÚTEIS].',
      'Estes termos seguem as leis brasileiras, inclusive o Código de Defesa do Consumidor. Se for preciso discutir algo na Justiça, vale o foro da cidade onde você mora.',
    ]),
  ].filter(Boolean);
  // Numera as seções marcadas com X na ordem (a 12 só existe se a indicação estiver ligada)
  let prox = p.indicacaoPct > 0 ? 13 : 12;
  return partes.map((s) => (/^X\. /.test(s) ? (() => { const k = prox++; return s.replace(/^X\. /, `${k}. `).replace(/^X\.(\d+)\. /gm, `${k}.$1. `); })() : s)).join('\n\n');
}

module.exports = { atual, salvar, aceitou, registrar, confirmarNumero, resumo, csvAceites, modelo, parametrosAtuais, hashTexto, TAM_MIN, TAM_MAX };
