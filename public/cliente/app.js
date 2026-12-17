(() => {
  'use strict';
  const app = document.getElementById('app');
  const btnSair = document.getElementById('sair');
  const brl = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dataBR = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');

  // Monta elementos sem innerHTML (nomes e textos vindos do servidor nunca são interpretados como HTML)
  function el(tag, attrs, ...filhos) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const f of filhos.flat()) if (f != null && f !== false) e.append(f.nodeType ? f : document.createTextNode(String(f)));
    return e;
  }
  // Ícones desenhados aqui mesmo (traço de 24x24), no lugar de emojis: ficam iguais em todo celular
  const ICONES = {
    check: 'M20 6 9 17l-5-5',
    alerta: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
    chave: 'M3 15a5 5 0 1 0 10 0a5 5 0 1 0-10 0M11.5 11.5 21 2M17 6l3 3M14.5 8.5l2.5 2.5',
    link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
    usuarios: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
    pausa: 'M12 22a10 10 0 1 0 0-20a10 10 0 1 0 0 20M10 9v6M14 9v6',
    ajuda: 'M12 22a10 10 0 1 0 0-20a10 10 0 1 0 0 20M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
    pix: 'M12 2.5 21.5 12 12 21.5 2.5 12zM8.5 12 12 8.5 15.5 12 12 15.5z',
    relogio: 'M12 22a10 10 0 1 0 0-20a10 10 0 1 0 0 20M12 6v6l4 2',
    presente: 'M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z',
    doc: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
    chat: 'M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5z',
    escudo: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
    economia: 'M19 5 5 19M4 6.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M15 17.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
    copiar: 'M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
    olho: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    seta: 'M5 12h14M12 5l7 7-7 7',
    calendario: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
    mais: 'M12 5v14M5 12h14',
    celular: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
    cadeado: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4',
    lista: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  };
  function icone(nome, cls) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', cls ? `ico ${cls}` : 'ico');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICONES[nome] || ICONES.mais);
    svg.append(p);
    return svg;
  }

  // Janela por cima da página: prende o foco dentro dela, trava a rolagem do fundo e devolve o foco ao fechar.
  // botoes: [{ rot, valor, sec, desabilitado }]. aoAbrir(caixa, botoesEl) permite ligar campos extras.
  let modaisAbertos = 0;
  function abrirModal({ titulo, subtitulo, ico, corpo = [], botoes, classe = '', aoAbrir, fecharFora = true }) {
    return new Promise((resolve) => {
      const ant = document.activeElement;
      const id = 'mt-' + Math.random().toString(36).slice(2, 8);
      const bts = botoes.map((b) => el('button', { class: b.sec ? 'botao sec' : 'botao', type: 'button', disabled: !!b.desabilitado }, b.rot));
      const caixa = el('div', { class: `modal ${classe}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id },
        el('div', { class: 'modal-topo' }, ico ? el('span', { class: 'modal-ico' }, icone(ico)) : null,
          el('div', { class: 'modal-tit' }, el('h2', { id }, titulo), subtitulo ? el('p', { class: 'suave' }, subtitulo) : null)),
        ...corpo, el('div', { class: bts.length > 1 ? 'modal-botoes' : 'modal-botoes um' }, ...bts));
      const fundo = el('div', { class: 'modal-fundo' }, caixa);
      const fim = (v) => {
        fundo.remove(); document.removeEventListener('keydown', tecla, true);
        if (--modaisAbertos <= 0) { modaisAbertos = 0; document.documentElement.classList.remove('travado'); }
        if (ant && ant.focus && document.contains(ant)) ant.focus();
        resolve(v);
      };
      const tecla = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); fim(false); return; }
        if (e.key !== 'Tab') return;
        const f = [...caixa.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], [tabindex="0"]')];
        if (!f.length) return;
        const i = f.indexOf(document.activeElement);
        if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      };
      bts.forEach((b, i) => b.addEventListener('click', () => fim(botoes[i].valor)));
      if (fecharFora) fundo.addEventListener('click', (e) => { if (e.target === fundo) fim(false); });
      document.addEventListener('keydown', tecla, true);
      modaisAbertos++; document.documentElement.classList.add('travado');
      document.body.append(fundo);
      if (aoAbrir) aoAbrir(caixa, bts);
      const foco = caixa.querySelector('.termos-texto') || caixa.querySelector('input') || bts[bts.length - 1];
      if (foco) foco.focus();
    });
  }

  let vigia = null;
  const pararVigia = () => { if (vigia) { clearInterval(vigia); vigia = null; } };
  function tela(...nos) { pararVigia(); app.replaceChildren(...nos.filter(Boolean)); }

  async function api(rota, corpo) {
    const opcoes = corpo === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) };
    let r;
    try { r = await fetch(`/cliente/api/${rota}`, { ...opcoes, credentials: 'same-origin' }); }
    catch { throw new Error('Sem conexão. Verifique a internet e tente de novo.'); }
    const dados = await r.json().catch(() => ({}));
    if (r.status === 401 && rota !== 'verificar') { const e = new Error(dados.erro || 'Sessão expirada.'); e.sessao = true; throw e; }
    if (!r.ok) { const e = new Error(dados.erro || 'Algo deu errado. Tente de novo.'); if (dados.nao_cadastrado) e.naoCadastrado = true; if (dados.termos) e.termos = true; throw e; }
    return dados;
  }

  // ---------- Entrada ----------
  function mascara(v) {
    const d = v.replace(/\D/g, '').slice(0, 11);
    if (d.length <= 2) return d;
    if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  }

  const passos = (n) => el('ol', { class: 'passos', 'aria-label': `Passo ${n} de 2` },
    el('li', { class: n >= 1 ? 'feito' : null, 'aria-current': n === 1 ? 'step' : null }, el('span', {}, '1'), 'Seu número'),
    el('li', { class: n >= 2 ? 'feito' : null, 'aria-current': n === 2 ? 'step' : null }, el('span', {}, '2'), 'Código'));

  function telaLogin(msg) {
    btnSair.hidden = true;
    const erro = el('p', { class: 'erro', role: 'alert', hidden: true });
    const campo = el('input', { type: 'tel', id: 'tel', inputmode: 'tel', autocomplete: 'tel-national', placeholder: '(11) 99999-8888', 'aria-describedby': 'tel-dica' });
    campo.addEventListener('input', () => { campo.value = mascara(campo.value); });
    const botao = el('button', { class: 'botao', type: 'submit' }, el('span', {}, 'Receber código no WhatsApp'), icone('seta'));
    const form = el('form', { novalidate: true, class: 'form' },
      el('div', { class: 'campo' }, el('label', { for: 'tel' }, 'Seu WhatsApp com DDD'),
        el('div', { class: 'campo-ico' }, icone('celular'), campo),
        el('p', { class: 'dica', id: 'tel-dica' }, 'Enviamos um código de 6 dígitos. Não precisa de senha.')), erro, botao);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (campo.value.replace(/\D/g, '').length < 10) { erro.textContent = 'Digite o número com DDD, por exemplo (11) 99999-8888.'; erro.hidden = false; campo.focus(); return; }
      erro.hidden = true; botao.disabled = true; botao.firstChild.textContent = 'Enviando…';
      try {
        await api('entrar', { telefone: campo.value });
        telaCodigo(campo.value);
      } catch (e) {
        erro.textContent = e.message; erro.hidden = false; botao.disabled = false; botao.firstChild.textContent = 'Receber código no WhatsApp';
        if (e.naoCadastrado) { espera.replaceChildren(formCadastro(campo.value)); espera.querySelector('input').focus(); }
      }
    });
    const espera = el('div', { class: 'espera-box' });
    const beneficio = (ic, t, d) => el('li', {}, el('span', { class: 'beneficio-ico' }, icone(ic)), el('span', {}, el('strong', {}, t), el('span', { class: 'suave' }, d)));
    tela(
      el('section', { class: 'hero' },
        el('p', { class: 'sobretitulo' }, 'Área do cliente'),
        el('h1', {}, 'Seus streamings, sem complicação'),
        el('p', { class: 'hero-sub' }, 'Veja seus planos, pague pelo Pix e pegue o login da conta em um só lugar.')),
      msg ? el('p', { class: 'info' }, icone('check'), el('span', {}, msg)) : null,
      el('section', { class: 'cartao' }, passos(1), form),
      espera,
      el('ul', { class: 'beneficios' },
        beneficio('pix', 'Pix na hora', 'QR Code ou copia e cola, com confirmação automática.'),
        beneficio('chave', 'Login sempre à mão', 'A senha da conta aparece aqui quando você está em dia.'),
        beneficio('escudo', 'Sem senha para lembrar', 'Você entra com um código enviado ao seu WhatsApp.')),
    );
    campo.focus();
  }

  // Quem ainda não tem cadastro pode criar um; depois do código no WhatsApp escolhe o streaming
  function formCadastro(telefone) {
    const erro = el('p', { class: 'erro', role: 'alert', hidden: true });
    const nome = el('input', { type: 'text', id: 'nome-cadastro', maxlength: '60', autocomplete: 'name', placeholder: 'Como você se chama?' });
    const indic = el('input', { type: 'tel', id: 'indic-cadastro', maxlength: '20', inputmode: 'tel', autocomplete: 'off', placeholder: '(11) 99999-8888', 'aria-describedby': 'indic-dica' });
    indic.addEventListener('input', () => { indic.value = mascara(indic.value); });
    const botao = el('button', { class: 'botao', type: 'submit' }, 'Criar cadastro');
    // Termos de uso (só entram no fluxo se o responsável publicou): abrem num pop-up ao criar o cadastro
    const notaTermos = el('p', { class: 'dica termos-nota', hidden: true });
    const abrirLeitura = async () => { try { await janelaTermos(await buscarTermos(), 'ler'); } catch (e) { erro.textContent = e.message; erro.hidden = false; } };
    buscarTermos().then((t) => {
      if (!t.versao) return;
      const ler = el('button', { class: 'link-inline', type: 'button' }, 'termos de uso');
      ler.addEventListener('click', abrirLeitura);
      notaTermos.replaceChildren('Ao continuar, você vai ler e aceitar os ', ler, '.'); notaTermos.hidden = false;
    }).catch(() => {});
    const form = el('form', { novalidate: true, class: 'form' },
      el('div', { class: 'cartao-topo' }, el('span', { class: 'cartao-ico' }, icone('mais')), el('div', {}, el('h2', {}, 'Quer ser cliente?'),
        el('p', { class: 'suave' }, 'Não achamos esse número. Crie seu cadastro e, em seguida, escolha o streaming.'))),
      el('div', { class: 'campo' }, el('label', { for: 'nome-cadastro' }, 'Seu nome'), nome),
      el('div', { class: 'campo' }, el('label', { for: 'indic-cadastro' }, 'Alguém indicou você? ', el('span', { class: 'opcional' }, '(opcional)')), indic,
        el('p', { class: 'dica', id: 'indic-dica' }, 'WhatsApp de quem indicou. Essa pessoa ganha desconto quando você pagar a primeira mensalidade.')),
      notaTermos, erro, botao);
    let enviando = false;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); if (enviando) return; erro.hidden = true;
      if (!nome.value.trim()) { erro.textContent = 'Informe seu nome.'; erro.hidden = false; nome.focus(); return; }
      enviando = true; botao.disabled = true;
      try {
        termosCache = null;
        const t = await buscarTermos();
        if (t.versao && !(await janelaTermos(t, 'cadastro', 'Antes de criar seu cadastro'))) { enviando = false; botao.disabled = false; return; }
        botao.textContent = 'Criando…';
        await api('cadastro', { telefone, nome: nome.value, indicado_por: indic.value, aceite_termos: t.versao || undefined });
        await api('entrar', { telefone });
        telaCodigo(telefone);
      } catch (e) {
        erro.textContent = e.message; erro.hidden = false; botao.disabled = false; botao.textContent = 'Criar cadastro'; enviando = false;
        if (e.termos) termosCache = null; // versão mudou: no próximo clique a nova abre
      }
    });
    return el('section', { class: 'cartao' }, form);
  }

  // Streamings disponíveis: entrar (se há vaga) ou entrar/sair da lista de espera
  function cartaoStreamings(d) {
    const lista = d.streamings || [];
    if (!lista.length) return null;
    const msg = el('p', { class: 'erro', role: 'alert', hidden: true });
    const itens = lista.map((sv) => {
      const livre = sv.livres > 0;
      const botao = el('button', { class: livre && d.cadastro_auto ? 'botao' : 'botao sec', type: 'button' },
        sv.na_espera ? 'Sair da lista de espera' : (livre && d.cadastro_auto ? 'Quero entrar' : 'Entrar na lista de espera'));
      botao.addEventListener('click', async () => {
        const acao = sv.na_espera ? 'sair-espera' : (livre && d.cadastro_auto ? 'entrar' : 'espera');
        if (acao === 'entrar' && d.termos && d.termos.pendente) {
          try { if (!(await pedirAceite('Antes de entrar no grupo'))) return; d.termos.pendente = false; }
          catch (e) { msg.textContent = e.message; msg.hidden = false; return; }
        }
        if (acao === 'entrar' && !(await confirmar(`Entrar no ${sv.nome}?`, `${brl(sv.valor)} por mês. Você recebe o Pix da primeira mensalidade e entra no grupo assim que pagar (prazo de ${d.prazo_dias} dia${d.prazo_dias > 1 ? 's' : ''}).`, 'Quero entrar'))) return;
        botao.disabled = true; msg.hidden = true;
        try { await api('streaming', { servico_id: sv.id, acao }); await carregar(); }
        catch (e) { msg.textContent = e.message; msg.hidden = false; botao.disabled = false; }
      });
      return el('li', { class: 'plano plano-oferta' },
        el('div', { class: 'plano-topo' }, logo(sv.nome),
          el('span', { class: 'item-principal' }, el('span', { class: 'item-titulo' }, sv.nome),
            el('span', { class: `etiqueta ${livre ? 'ok' : 'neutra'}` }, livre ? `${sv.livres} ${sv.livres === 1 ? 'vaga livre' : 'vagas livres'}` : 'Sem vagas agora')),
          sv.valor ? el('span', { class: 'plano-preco' }, el('strong', {}, brl(sv.valor)), el('small', {}, 'por mês')) : null),
        sv.na_espera ? el('p', { class: 'suave' }, 'Você está na lista de espera. Avisamos pelo WhatsApp quando abrir uma vaga.') : null,
        botao);
    });
    return el('section', { class: 'cartao' }, titulo(d.planos.length ? 'Outros streamings' : 'Escolha um streaming', 'mais'),
      d.planos.length ? null : el('p', { class: 'suave' }, 'Seu cadastro está pronto. Escolha abaixo: se houver vaga, você entra e paga o Pix; se não houver, entra na lista de espera.'),
      msg, el('ul', { class: 'lista-planos' }, itens));
  }

  function telaCodigo(telefone) {
    const erro = el('p', { class: 'erro', role: 'alert', hidden: true });
    const campo = el('input', { type: 'text', id: 'cod', class: 'codigo', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]*', 'aria-label': 'Código de 6 dígitos' });
    campo.addEventListener('input', () => { campo.value = campo.value.replace(/\D/g, '').slice(0, 6); });
    const botao = el('button', { class: 'botao', type: 'submit' }, 'Entrar');
    const reenviar = el('button', { class: 'link', type: 'button' }, 'Reenviar código');
    let espera = 60;
    const contar = () => { reenviar.disabled = espera > 0; reenviar.textContent = espera > 0 ? `Reenviar código (${espera}s)` : 'Reenviar código'; };
    contar();
    const relogio = setInterval(() => { espera--; contar(); if (espera <= 0) clearInterval(relogio); }, 1000);
    reenviar.addEventListener('click', async () => {
      espera = 60; contar();
      try { await api('entrar', { telefone }); } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    const form = el('form', { novalidate: true, class: 'form' },
      el('div', { class: 'campo' }, el('label', { for: 'cod' }, 'Código de 6 dígitos'), campo), erro, botao);
    campo.addEventListener('input', () => { if (campo.value.length === 6 && !botao.disabled) form.requestSubmit(); });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      erro.hidden = true; botao.disabled = true; botao.textContent = 'Entrando…';
      try {
        await api('verificar', { telefone, codigo: campo.value });
        clearInterval(relogio);
        await carregar();
      } catch (e) { erro.textContent = e.message; erro.hidden = false; botao.disabled = false; botao.textContent = 'Entrar'; campo.select(); }
    });
    tela(
      el('section', { class: 'hero' }, el('p', { class: 'sobretitulo' }, 'Área do cliente'), el('h1', {}, 'Confira seu WhatsApp'),
        el('p', { class: 'hero-sub' }, 'Se este número estiver cadastrado, enviamos um código de 6 dígitos para ', el('strong', {}, mascara(String(telefone))), '. Ele vale por 10 minutos.')),
      el('section', { class: 'cartao' }, passos(2), form, el('div', { class: 'centro' }, reenviar)),
      el('div', { class: 'centro' }, el('button', { class: 'link', type: 'button', onclick: () => { clearInterval(relogio); telaLogin(); } }, 'Usar outro número')),
    );
    campo.focus();
  }

  // ---------- Painel ----------
  const ROTULO = { pago: ['Pago', 'ok'], pendente: ['Em aberto', 'aviso'], comprovante: ['Em conferência', 'neutra'], isento: ['Isento', 'neutra'] };
  function etiqueta(p) {
    if (p.atrasado && p.status === 'pendente') return el('span', { class: 'etiqueta aviso' }, 'Atrasado');
    const [t, c] = ROTULO[p.status] || [p.status, 'neutra'];
    return el('span', { class: `etiqueta ${c}` }, t);
  }

  // Foto de perfil neutra (silhueta), desenhada em SVG pelo próprio script
  function avatar(voce) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'avatar-svg');
    const cab = document.createElementNS(NS, 'circle'); cab.setAttribute('cx', '20'); cab.setAttribute('cy', '15'); cab.setAttribute('r', '7');
    const cor = document.createElementNS(NS, 'path'); cor.setAttribute('d', 'M6 36c0-8 6-13 14-13s14 5 14 13z');
    svg.append(cab, cor);
    return el('span', { class: voce ? 'avatar voce' : 'avatar' }, svg);
  }

  const SITUACAO = { pago: ['Pago', 'ok'], pendente: ['Em aberto', 'aviso'], atrasado: ['Atrasado', 'aviso'], conferencia: ['Em conferência', 'neutra'], sem: ['Sem cobrança', 'neutra'] };
  function blocoColegas(p) {
    if (!p.colegas || p.colegas.length < 2) return null;
    const pagos = p.colegas.filter((c) => c.situacao === 'pago').length;
    return el('details', { class: 'colegas' },
      el('summary', {}, `Membros do plano (${p.colegas.length}) · ${pagos} em dia neste mês`),
      el('ul', { class: 'lista' }, p.colegas.map((c) => {
        const [t, cls] = SITUACAO[c.situacao] || SITUACAO.sem;
        return el('li', { class: 'item colega' }, avatar(c.voce), el('span', { class: 'item-titulo colega-nome' }, c.voce ? `${c.nome} (você)` : c.nome), el('span', { class: `etiqueta ${cls}` }, t));
      })));
  }

  // Ações secundárias do plano: três atalhos lado a lado; o conteúdo abre embaixo, um de cada vez
  function acoesPlano(p, d) {
    const itens = [];
    if (p.colegas && p.colegas.length >= 2) {
      const col = blocoColegas(p);
      const pagos = p.colegas.filter((c) => c.situacao === 'pago').length;
      itens.push({ ico: 'usuarios', rot: `Membros (${p.colegas.length})`, painel: el('div', {}, el('p', { class: 'suave painel-nota' }, `${pagos} em dia neste mês`), col.querySelector('ul')) });
    }
    const dentro = (det) => (det.tagName === 'DETAILS' ? el('div', {}, ...[...det.children].filter((c) => c.tagName !== 'SUMMARY')) : det);
    // Quando já existe um pedido/chamado, o estado aparece direto no cartão (sem precisar abrir nada)
    const status = [];
    const pedidoAtivo = p.pedido || p.encerra_em || p.pausa;
    if (!p.aguardando_pagamento) {
      if (pedidoAtivo) status.push(el('div', { class: 'status-plano' }, dentro(blocoPedido(p, d))));
      else itens.push({ ico: 'pausa', rot: 'Pausar ou cancelar', painel: dentro(blocoPedido(p, d)) });
    }
    if (p.chamado) status.push(el('div', { class: 'status-plano' }, blocoChamado(p, d)));
    else itens.push({ ico: 'ajuda', rot: 'Preciso de ajuda', painel: dentro(blocoChamado(p, d)) });
    const painelBox = el('div', { class: 'painel-acao', hidden: true, role: 'region' });
    let aberto = null;
    const botoes = itens.map((it) => {
      const b = el('button', { type: 'button', class: 'tile', 'aria-expanded': 'false' }, el('span', { class: 'tile-ico' }, icone(it.ico)), el('span', { class: 'tile-rot' }, it.rot));
      b.addEventListener('click', () => {
        const fecha = aberto === it;
        botoes.forEach((x) => { x.setAttribute('aria-expanded', 'false'); x.classList.remove('ativo'); });
        aberto = fecha ? null : it;
        painelBox.hidden = fecha; if (!fecha) { painelBox.replaceChildren(it.painel); b.setAttribute('aria-expanded', 'true'); b.classList.add('ativo'); }
      });
      return b;
    });
    return el('div', { class: 'acoes-plano' }, ...status, el('div', { class: 'tiles' }, ...botoes), painelBox);
  }

  async function copiar_(texto, botao, rotulo) {
    const ok = await copiarTexto(texto);
    botao.textContent = ok ? 'Copiado!' : 'Não copiou'; setTimeout(() => { botao.textContent = rotulo; }, 2000);
  }

  // Cada conta do grupo (um grupo pode reunir vários streamings, cada um com login e senha próprios)
  function contasLinhas(r) {
    const contas = (r.contas && r.contas.length) ? r.contas : [{ nome: '', login: r.login, senha: r.senha }];
    const linhaC = (rotulo, valor) => {
      const b = el('button', { class: 'copiar', type: 'button', 'aria-label': `Copiar ${rotulo.toLowerCase()}` }, 'Copiar');
      b.addEventListener('click', () => copiar_(valor, b, 'Copiar'));
      return el('div', { class: 'linha-copia' }, el('span', { class: 'linha-rot' }, rotulo), el('code', {}, valor), b);
    };
    return contas.flatMap((c) => [
      contas.length > 1 || c.nome ? el('h3', { class: 'conta-nome' }, c.nome || 'Conta') : null,
      c.login ? linhaC('Login', c.login) : null, c.senha ? linhaC('Senha', c.senha) : null,
    ]);
  }

  // Caixa de confirmação própria (no lugar da caixa do navegador)
  function confirmar(titulo, texto, botaoOk = 'Confirmar', ico) {
    return abrirModal({ titulo, ico, corpo: [el('p', { class: 'suave' }, texto)], botoes: [{ rot: 'Cancelar', valor: false, sec: true }, { rot: botaoOk, valor: true }] });
  }

  // ---------- Termos de uso ----------
  // O texto vem como texto puro e vira parágrafos, títulos e listas aqui (nunca é interpretado como HTML).
  let termosCache = null;
  async function buscarTermos() { if (!termosCache) termosCache = await api('termos'); return termosCache; }
  function linhaTermos(l) {
    const m = /^(\d+\.\d+\.)\s*(.*)$/.exec(l);
    const num = m ? el('span', { class: 'termos-num' }, m[1]) : null;
    const resto = m ? m[2] : l;
    const imp = /^IMPORTANTE:\s*/.exec(resto);
    return el('p', { class: imp ? 'termos-imp' : null }, num, imp ? el('strong', {}, 'Importante: ') : null, imp ? resto.slice(imp[0].length) : resto);
  }
  function textoTermos(texto) {
    return String(texto || '').split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => l.trim())).filter((b) => b.length).map((linhas, i) => {
      const [primeira, ...resto] = linhas;
      if (/^resumo$/i.test(primeira.trim())) {
        const itens = resto.filter((l) => /^[•\-*]/.test(l.trim()));
        const notas = resto.filter((l) => !/^[•\-*]/.test(l.trim()));
        return el('div', { class: 'termos-resumo' }, el('h3', {}, 'Resumo'), el('ul', {}, itens.map((l) => el('li', {}, l.trim().replace(/^[•\-*]\s*/, '')))), notas.map((l) => el('p', { class: 'suave' }, l)));
      }
      if (i === 0) return el('div', { class: 'termos-cab' }, linhas.map((l, k) => el(k ? 'p' : 'h3', { class: k ? 'suave' : null }, l)));
      if (/^\d+\.\s+\S/.test(primeira) && !/^\d+\.\d/.test(primeira)) return el('section', { class: 'termos-sec' }, el('h3', {}, primeira), resto.map(linhaTermos));
      return el('div', { class: 'termos-sec' }, linhas.map(linhaTermos));
    });
  }
  const dataPub = (t) => (t.publicado_em ? ` · publicada em ${dataBR(String(t.publicado_em).slice(0, 10))}` : '');
  // modo 'ler': só mostra. 'aceitar' / 'cadastro': pede a marcação "Li e aceito" antes de liberar o botão.
  function janelaTermos(t, modo, titulo) {
    const ler = modo === 'ler';
    const marca = el('input', { type: 'checkbox', id: 'termos-li' });
    const caixaTexto = el('div', { class: 'termos-texto', tabindex: '0', role: 'document', 'aria-label': 'Texto dos termos de uso' }, textoTermos(t.texto));
    const corpo = [caixaTexto];
    if (!ler) corpo.push(el('label', { class: 'termos-aceite', for: 'termos-li' }, marca, el('span', {}, 'Li e aceito os termos de uso')));
    return abrirModal({
      titulo: titulo || 'Termos de uso', subtitulo: `Versão ${t.versao}${dataPub(t)}`, ico: 'doc', classe: 'modal-termos', corpo, fecharFora: ler,
      botoes: ler ? [{ rot: 'Fechar', valor: false }] : [{ rot: modo === 'cadastro' ? 'Voltar' : 'Agora não', valor: false, sec: true }, { rot: modo === 'cadastro' ? 'Aceitar e criar cadastro' : 'Aceitar', valor: true, desabilitado: true }],
      aoAbrir: (caixa, bts) => {
        if (!ler) marca.addEventListener('change', () => { bts[1].disabled = !marca.checked; });
        caixaTexto.scrollTop = 0;
      },
    });
  }
  // Cliente logado aceita a versão atual. Devolve true se aceitou.
  let termosAbertos = false;
  async function pedirAceite(titulo) {
    if (termosAbertos) return false;
    termosAbertos = true;
    try {
      termosCache = null;
      const t = await buscarTermos();
      if (!t.versao) return true;
      if (!(await janelaTermos(t, 'aceitar', titulo))) return false;
      await api('termos/aceitar', { versao: t.versao });
      return true;
    } finally { termosAbertos = false; }
  }
  // Pop-up automático para quem ainda não aceitou a versão atual. "Agora não" adia até a próxima visita.
  function oferecerTermos(d) {
    if (!d.termos || !d.termos.pendente || termosAbertos) return;
    const chave = `termos-adiado-${d.termos.versao}`;
    let adiado = false; try { adiado = sessionStorage.getItem(chave) === '1'; } catch {}
    if (adiado) return;
    setTimeout(async () => {
      try {
        if (await pedirAceite(d.planos.length ? 'Termos de uso atualizados' : 'Termos de uso')) { await carregar(); aviso('Obrigado! Termos aceitos.'); }
        else { try { sessionStorage.setItem(chave, '1'); } catch {} }
      } catch (e) { aviso(e.message, true); }
    }, 350);
  }

  // Aviso rápido no rodapé da tela
  let avisoTimer = null;
  function aviso(texto, erro) {
    let a = document.getElementById('aviso-rapido');
    if (!a) { a = el('div', { id: 'aviso-rapido', class: 'aviso-rapido', role: 'status', 'aria-live': 'polite' }); document.body.append(a); }
    a.className = erro ? 'aviso-rapido erro-rapido mostrar' : 'aviso-rapido mostrar';
    a.replaceChildren(icone(erro ? 'alerta' : 'check'), el('span', {}, texto));
    clearTimeout(avisoTimer); avisoTimer = setTimeout(() => a.classList.remove('mostrar'), 3200);
  }

  // Login e senha do streaming: só são pedidos ao servidor quando o cliente clica
  function blocoAcesso(plano) {
    const area = el('div', { class: 'acesso' });
    const botao = el('button', { class: 'botao sec botao-acesso', type: 'button' }, icone(plano.so_link ? 'link' : 'chave'), el('span', {}, plano.so_link ? 'Ver link de convite' : 'Ver login e senha'));
    const linha = (rotulo, valor) => {
      const b = el('button', { class: 'copiar', type: 'button', 'aria-label': `Copiar ${rotulo.toLowerCase()}` }, 'Copiar');
      b.addEventListener('click', () => copiar_(valor, b, 'Copiar'));
      return el('div', { class: 'linha-copia' }, el('span', { class: 'linha-rot' }, rotulo), el('code', {}, valor), b);
    };
    botao.addEventListener('click', async () => {
      botao.disabled = true;
      try {
        const r = await api('acesso', { membro_id: plano.id });
        const ocultar = el('button', { class: 'botao sec', type: 'button' }, 'Ocultar');
        ocultar.addEventListener('click', () => area.replaceChildren(botao));
        botao.disabled = false;
        area.replaceChildren(...[
          ...contasLinhas(r),
          r.link_convite ? linha('Convite', r.link_convite) : null,
          r.link_convite ? el('a', { class: 'botao', href: r.link_convite, target: '_blank', rel: 'noopener noreferrer' }, 'Abrir convite') : null,
          r.senha_atualizada_em ? el('p', { class: 'suave' }, `Senha atualizada em ${r.senha_atualizada_em}.`) : null,
          el('p', { class: 'suave' }, 'Não compartilhe estes dados com ninguém.'), ocultar].filter(Boolean));
      } catch (e) { botao.disabled = false; area.replaceChildren(el('p', { class: 'erro', role: 'alert' }, e.message), botao); }
    });
    area.append(botao);
    return area;
  }

  // Pausar ou cancelar um plano (o responsável aprova)
  function blocoPedido(p, d) {
    const nota = (txt, cls = 'suave') => el('p', { class: cls }, txt);
    if (p.pedido) {
      const retirar = el('button', { class: 'botao sec', type: 'button' }, 'Retirar pedido');
      retirar.addEventListener('click', async () => { retirar.disabled = true; try { await api('pedido/retirar', { membro_id: p.id }); carregar(); } catch (e) { retirar.disabled = false; aviso(e.message, true); } });
      return el('div', { class: 'pedido' }, nota(`Seu pedido de ${p.pedido.tipo === 'pausa' ? `pausa de ${p.pedido.meses} ${p.pedido.meses === 1 ? 'mês' : 'meses'}` : 'cancelamento'} está em análise. Avisamos pelo WhatsApp.`, 'info'), retirar);
    }
    if (p.encerra_em) return el('div', { class: 'pedido' }, nota(`Cancelamento aprovado. Seu acesso vai até ${p.encerra_em} e não haverá novas cobranças.`, 'info'));
    if (p.pausa) return el('div', { class: 'pedido' }, nota(p.pausa.agora ? `Plano pausado até ${p.pausa.ate}. Sem cobranças e com o acesso suspenso nesse período.` : `Pausa aprovada: de ${p.pausa.de} até ${p.pausa.ate}. Você não será cobrado nesses meses.`, 'info'));
    if (p.em_atraso) return el('div', { class: 'pedido' }, nota('Para pausar ou cancelar, pague primeiro as mensalidades em atraso.'));
    const erro = el('p', { class: 'erro', role: 'alert', hidden: true });
    const tipo = el('select', { id: `tipo-${p.id}`, 'aria-label': 'O que você quer fazer' }, el('option', { value: 'pausa' }, 'Pausar por alguns meses'), el('option', { value: 'cancelamento' }, 'Cancelar o plano'));
    const meses = el('select', { id: `meses-${p.id}`, 'aria-label': 'Quantos meses' }, Array.from({ length: d.max_pausa || 3 }, (_, i) => el('option', { value: String(i + 1) }, `${i + 1} ${i === 0 ? 'mês' : 'meses'}`)));
    const motivo = el('input', { type: 'text', maxlength: '200', placeholder: 'Motivo (opcional)', 'aria-label': 'Motivo (opcional)' });
    const enviar = el('button', { class: 'botao', type: 'submit' }, 'Enviar pedido');
    const dica = el('p', { class: 'suave' }, 'A pausa começa depois do último mês que você já pagou. O pedido é analisado e avisamos pelo WhatsApp.');
    tipo.addEventListener('change', () => { meses.hidden = tipo.value !== 'pausa'; dica.textContent = tipo.value === 'pausa' ? 'A pausa começa depois do último mês que você já pagou. O pedido é analisado e avisamos pelo WhatsApp.' : 'Se você já pagou o mês atual, o acesso continua até o próximo vencimento. O pedido é analisado e avisamos pelo WhatsApp.'; });
    const form = el('form', { novalidate: true, class: 'form-pedido' }, el('div', { class: 'campo' }, el('label', { for: tipo.id }, 'O que você quer fazer?'), tipo), meses, motivo, dica, erro, enviar);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); erro.hidden = true;
      if (tipo.value === 'cancelamento' && !(await confirmar(`Pedir o cancelamento do ${p.servico}?`, 'Seu pedido é analisado e avisamos pelo WhatsApp. Se já pagou o mês, o acesso vale até o fim dele.', 'Pedir cancelamento', 'alerta'))) return;
      enviar.disabled = true; enviar.textContent = 'Enviando…';
      try { await api('pedido', { membro_id: p.id, tipo: tipo.value, meses: Number(meses.value), motivo: motivo.value }); carregar(); }
      catch (e) { erro.textContent = e.message; erro.hidden = false; enviar.disabled = false; enviar.textContent = 'Enviar pedido'; }
    });
    return el('details', { class: 'colegas pedido-det' }, el('summary', {}, 'Pausar ou cancelar'), form);
  }

  // Pedido de ajuda: o responsável recebe no WhatsApp e responde quando resolver
  function blocoChamado(p, d) {
    if (p.chamado) return el('p', { class: 'suave' }, `Pedido de ajuda enviado em ${p.chamado.desde} (${p.chamado.categoria}). Avisamos pelo WhatsApp quando for resolvido.`);
    const cats = d.categorias_chamado || {};
    const tipo = el('select', { id: `aj-t-${p.id}`, 'aria-label': 'Tipo de problema' }, ...Object.entries(cats).map(([k, v]) => el('option', { value: k }, v)));
    const texto = el('textarea', { id: `aj-x-${p.id}`, maxlength: '300', rows: '2', placeholder: 'Conte rapidamente o que aconteceu (opcional)' });
    const erro = el('p', { class: 'erro', role: 'alert', hidden: true });
    const enviar = el('button', { class: 'botao', type: 'submit' }, 'Pedir ajuda');
    const form = el('form', { novalidate: true, class: 'form-pedido' }, el('div', { class: 'campo' }, el('label', { for: tipo.id }, 'Qual é o problema?'), tipo), el('div', { class: 'campo' }, texto), erro, enviar);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); erro.hidden = true; enviar.disabled = true; enviar.textContent = 'Enviando…';
      try { await api('chamado', { membro_id: p.id, categoria: tipo.value, texto: texto.value }); carregar(); }
      catch (e) { erro.textContent = e.message; erro.hidden = false; enviar.disabled = false; enviar.textContent = 'Pedir ajuda'; }
    });
    return el('details', { class: 'colegas pedido-det' }, el('summary', {}, 'Estou com problema'), form);
  }

  function cartaoAntecipar(d) {
    const planos = d.planos.filter((p) => p.proximos.length);
    if (!planos.length) return null;
    const area = el('div', {});
    const escolha = new Map(planos.map((p) => [p.id, 0]));
    const resumo = el('div', {});
    const botao = el('button', { class: 'botao', type: 'button' }, 'Escolha quantos meses');
    const pctDe = (k) => (d.antecipar_descontos || []).reduce((pc, t) => (k >= t.meses ? t.pct : pc), 0);
    const futuroDe = (p, k) => { const pc = pctDe(k); const um = Math.round(Number(p.valor) * (1 - pc / 100) * 100) / 100; return k > 0 ? Math.round(um * k * 100) / 100 : 0; };
    const totalDe = (p, k) => (k > 0 ? Math.round((p.devido + futuroDe(p, k)) * 100) / 100 : 0);
    const atualizar = () => {
      let total = 0; const linhas = [];
      for (const p of planos) {
        const k = escolha.get(p.id); if (!k) continue;
        const t = totalDe(p, k); total += t;
        const meses = p.proximos.slice(0, k).map((x) => x.rotulo).join(', ');
        linhas.push(el('li', { class: 'item' }, el('span', { class: 'item-principal' }, el('span', { class: 'item-titulo' }, p.servico),
          el('span', { class: 'suave' }, `${meses}${p.devido > 0 ? ` + ${brl(p.devido)} em aberto` : ''}`)), el('span', { class: 'item-valor' }, brl(t))));
      }
      resumo.replaceChildren(...(linhas.length ? [el('ul', { class: 'lista' }, linhas), el('div', { class: 'total' }, el('span', {}, 'Total'), el('strong', {}, brl(total)))] : []));
      botao.disabled = total <= 0;
      botao.textContent = total > 0 ? `Gerar Pix de ${brl(total)}` : 'Escolha quantos meses';
    };
    const campos = planos.map((p) => {
      const sel = el('select', { id: `ant-${p.id}`, 'aria-label': `Meses para adiantar em ${p.servico}` },
        el('option', { value: '0' }, 'Não adiantar'),
        ...p.proximos.map((x, i) => el('option', { value: String(i + 1) }, `${i + 1} ${i ? 'meses' : 'mês'} (até ${x.rotulo}) · ${brl(futuroDe(p, i + 1))}${pctDe(i + 1) ? ` (${pctDe(i + 1)}% de desconto)` : ''}`)));
      sel.addEventListener('change', () => { escolha.set(p.id, Number(sel.value)); area.replaceChildren(); atualizar(); });
      return el('div', { class: 'campo' }, el('label', { for: `ant-${p.id}` }, p.servico), sel);
    });
    botao.addEventListener('click', async () => {
      const antecipar = {}; for (const [id, k] of escolha) if (k > 0) antecipar[id] = k;
      botao.disabled = true; botao.textContent = 'Gerando Pix…';
      try { mostrarPix(area, await api('pix', { antecipar }), d); }
      catch (e) { area.replaceChildren(el('p', { class: 'erro', role: 'alert' }, e.message)); }
      atualizar();
    });
    atualizar();
    const desc = (d.antecipar_descontos || []);
    return el('details', { class: 'cartao dobravel' },
      el('summary', {}, el('span', { class: 'titulo-ico' }, icone('calendario')), el('span', { class: 'dobra-tit' }, el('span', { class: 'h2' }, 'Adiantar meses'),
        el('span', { class: 'suave' }, desc.length ? `Até ${Math.max(...desc.map((x) => x.pct))}% de desconto pagando adiantado` : 'Pague vários meses com um Pix só'))),
      el('div', { class: 'dobra-corpo' },
        el('p', { class: 'suave' }, 'Escolha quantos meses quer adiantar. O que estiver em aberto nesses planos entra na mesma conta.'),
        campos, resumo, botao, area));
  }

  // Título de cartão com ícone
  const titulo = (t, ic, extra) => el('div', { class: 'cartao-tit' }, el('span', { class: 'titulo-ico' }, icone(ic)), el('h2', {}, t), extra || null);
  // "Logo" do streaming: a inicial do nome num quadrado com cor fixa por nome
  function logo(nome) {
    const n = String(nome || '?').trim();
    let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return el('span', { class: `logo cor${h % 6}`, 'aria-hidden': 'true' }, n.charAt(0).toUpperCase());
  }
  function situacaoPlano(p) {
    if (p.pausa && p.pausa.agora) return ['Pausado', 'neutra'];
    if (p.aguardando_pagamento) return ['Aguardando 1º pagamento', 'aviso'];
    if (p.encerra_em) return ['Cancelamento agendado', 'neutra'];
    if (p.acesso_bloqueado) return ['Acesso suspenso', 'aviso'];
    return ['Ativo', 'ok'];
  }
  const avisoPlano = (txt, ic = 'alerta') => el('p', { class: 'aviso-acesso' }, icone(ic), el('span', {}, txt));

  function telaPainel(d) {
    btnSair.hidden = false;
    const pagaveis = d.abertos.filter((p) => p.status === 'pendente');
    const emConferencia = d.abertos.filter((p) => p.status === 'comprovante');
    const atrasado = pagaveis.some((p) => p.atrasado);
    const totalAberto = pagaveis.reduce((t, p) => t + Number(p.valor), 0);
    const cartoes = [];

    // Boas-vindas e situação geral
    const [stTxt, stCls, stIco] = pagaveis.length
      ? [atrasado ? `Pagamento em atraso · ${brl(totalAberto)}` : `${pagaveis.length === 1 ? '1 mensalidade' : `${pagaveis.length} mensalidades`} em aberto · ${brl(totalAberto)}`, atrasado ? 'aviso' : 'neutra', atrasado ? 'alerta' : 'relogio']
      : emConferencia.length ? ['Comprovante em conferência', 'neutra', 'relogio'] : d.planos.length ? ['Tudo em dia', 'ok', 'check'] : ['Cadastro pronto', 'ok', 'check'];
    cartoes.push(el('section', { class: 'boas-vindas' },
      el('p', { class: 'sobretitulo' }, 'Área do cliente'),
      el('h1', {}, d.nome ? `Olá, ${String(d.nome).split(' ')[0]}!` : 'Olá!'),
      el('span', { class: `pilula ${stCls}` }, icone(stIco), el('span', {}, stTxt))));

    // Termos pendentes: aviso fixo (o pop-up abre sozinho uma vez por visita)
    if (d.termos && d.termos.pendente) {
      const bt = el('button', { class: 'botao', type: 'button' }, 'Ler e aceitar');
      bt.addEventListener('click', async () => {
        try { if (await pedirAceite(d.planos.length ? 'Termos de uso atualizados' : 'Termos de uso')) { await carregar(); aviso('Obrigado! Termos aceitos.'); } }
        catch (e) { aviso(e.message, true); }
      });
      cartoes.push(el('section', { class: 'cartao aviso-termos' },
        el('div', { class: 'cartao-topo' }, el('span', { class: 'cartao-ico' }, icone('doc')), el('div', {},
          el('h2', {}, d.planos.length ? 'Termos de uso atualizados' : 'Aceite os termos de uso'),
          el('p', { class: 'suave' }, d.planos.length ? 'Leia e aceite para continuar entrando em novos grupos. Seu acesso e seus pagamentos continuam normais.' : 'Leia e aceite os termos antes de escolher seu streaming.'))),
        bt));
    }

    // A pagar
    const areaPix = el('div', { class: 'area-pix' });
    if (pagaveis.length) {
      const marcas = pagaveis.map((p) => el('input', { type: 'checkbox', checked: true, 'data-id': String(p.id), 'aria-label': `${p.servico} ${p.competencia}` }));
      const totalEl = el('strong', {}, brl(0));
      const botao = el('button', { class: 'botao', type: 'button' }, 'Pagar com Pix');
      const atualizar = () => {
        const soma = pagaveis.reduce((t, p, i) => t + (marcas[i].checked ? Number(p.valor) : 0), 0);
        totalEl.textContent = brl(soma); botao.disabled = soma <= 0;
        botao.replaceChildren(...(soma > 0 ? [icone('pix'), el('span', {}, `Pagar ${brl(soma)} com Pix`)] : [el('span', {}, 'Escolha o que pagar')]));
      };
      marcas.forEach((m) => m.addEventListener('change', () => { areaPix.replaceChildren(); atualizar(); }));
      botao.addEventListener('click', async () => {
        const ids = pagaveis.filter((p, i) => marcas[i].checked).map((p) => p.id);
        botao.disabled = true; botao.replaceChildren(el('span', {}, 'Gerando Pix…'));
        try { mostrarPix(areaPix, await api('pix', { ids }), d); }
        catch (e) { areaPix.replaceChildren(el('p', { class: 'erro', role: 'alert' }, e.message)); }
        atualizar();
      });
      cartoes.push(el('section', { class: `cartao cartao-pagar${atrasado ? ' atrasado' : ''}` },
        titulo('A pagar', 'pix'),
        el('ul', { class: 'lista' }, pagaveis.map((p, i) => el('li', { class: 'item' },
          el('label', { class: 'marcar' }, marcas[i], el('span', { class: 'item-principal' },
            el('span', { class: 'item-titulo' }, p.servico),
            el('span', { class: 'item-sub' }, el('span', { class: 'suave' }, `${p.competencia} · vence ${dataBR(p.vencimento)}`), etiqueta(p)))),
          el('span', { class: 'item-valor' }, brl(p.valor))))),
        el('div', { class: 'total' }, el('span', {}, 'Total'), totalEl),
        botao, areaPix));
      atualizar();
      if (emConferencia.length) cartoes.push(el('p', { class: 'info' }, icone('relogio'), el('span', {}, 'Há um comprovante seu em conferência.')));
    } else if (emConferencia.length) {
      cartoes.push(el('p', { class: 'info' }, icone('relogio'), el('span', {}, 'Recebemos seu comprovante e estamos conferindo. Avisamos pelo WhatsApp.')));
    }

    // Economia
    if (d.economia && d.economia.total > 0) {
      cartoes.push(el('section', { class: 'cartao economia-cartao' },
        el('span', { class: 'cartao-ico' }, icone('economia')),
        el('div', {}, el('p', { class: 'rotulo' }, 'Você já economizou'), el('p', { class: 'grande' }, brl(d.economia.total)),
          el('p', { class: 'dica' }, 'Comparado a assinar cada serviço sozinho, pelo preço individual.'))));
    }

    // Planos
    if (!d.planos.length) cartoes.push(cartaoStreamings(d));
    if (d.planos.length) cartoes.push(el('section', { class: 'cartao' }, titulo(d.planos.length === 1 ? 'Meu plano' : 'Meus planos', 'lista'),
      el('ul', { class: 'lista-planos' }, d.planos.map((p) => {
        const [sit, sitCls] = situacaoPlano(p);
        return el('li', { class: 'plano' },
          el('div', { class: 'plano-topo' }, logo(p.servico),
            el('span', { class: 'item-principal' }, el('span', { class: 'item-titulo' }, p.servico),
              el('span', { class: 'item-sub' }, el('span', { class: `etiqueta ${sitCls}` }, sit), el('span', { class: 'suave' }, `vence dia ${p.dia_vencimento}`))),
            el('span', { class: 'plano-preco' }, el('strong', {}, brl(p.valor)), el('small', {}, 'por mês'))),
          p.individual && p.individual > p.valor ? el('p', { class: 'economia' }, icone('economia'), el('span', {}, `Você economiza ${brl(p.individual - p.valor)} por mês (individual: ${brl(p.individual)})`)) : null,
          p.aguardando_pagamento ? avisoPlano(`Pague a primeira mensalidade até ${p.prazo_pagamento} para entrar no grupo. Depois do prazo a vaga é liberada.`, 'relogio') : null,
          p.tem_acesso ? blocoAcesso(p) : null,
          p.acesso_bloqueado && !p.aguardando_pagamento && !(p.pausa && p.pausa.agora) ? avisoPlano('Regularize o pagamento para ver o login e a senha.', 'cadeado') : null,
          p.prazo_ate ? avisoPlano(`Prazo combinado: você tem até ${p.prazo_ate} para pagar.`, 'calendario') : null,
          p.multa ? avisoPlano(`O valor em aberto inclui multa por atraso de ${brl(p.multa)}.`) : null,
          acoesPlano(p, d));
      }))));

    // Adiantar meses
    cartoes.push(cartaoAntecipar(d));

    if (d.planos.length) cartoes.push(cartaoStreamings(d));

    // Indicação
    if (d.indicacao && d.planos.length) {
      const i = d.indicacao;
      const partes = [];
      if (i.indicados) partes.push(`${i.indicados} ${i.indicados === 1 ? 'amigo indicado' : 'amigos indicados'}`);
      if (i.ganhos > 0) partes.push(`${brl(i.ganhos)} de desconto já aplicados`);
      cartoes.push(el('section', { class: 'cartao indicacao' },
        el('div', { class: 'cartao-topo' }, el('span', { class: 'cartao-ico' }, icone('presente')), el('div', {},
          el('h2', {}, `Indique e ganhe ${i.pct}% de desconto`),
          el('p', { class: 'suave' }, 'Quando um amigo seu entrar e pagar a primeira mensalidade, você ganha o desconto em uma mensalidade. Peça para ele informar o seu WhatsApp no cadastro.'))),
        partes.length ? el('p', { class: 'indicacao-stat' }, partes.join(' · ')) : null));
    }

    // Histórico (os 6 mais recentes; o resto abre no botão)
    if (d.historico.length) {
      const linhas = d.historico.map((p) => el('li', { class: 'item' },
        el('span', { class: 'item-principal' }, el('span', { class: 'item-titulo' }, `${p.servico} · ${p.competencia}`),
          el('span', { class: 'suave' }, p.status === 'pago' && p.pago_em ? `Pago em ${dataBR(p.pago_em.slice(0, 10))}` : `Venc. ${dataBR(p.vencimento)}`)),
        el('span', { class: 'item-fim' }, el('span', { class: 'item-valor suave' }, brl(p.valor)), etiqueta(p))));
      const lista = el('ul', { class: 'lista' }, linhas.slice(0, 6));
      let mais = null;
      if (linhas.length > 6) {
        mais = el('button', { class: 'link', type: 'button' }, `Ver mais ${linhas.length - 6}`);
        mais.addEventListener('click', () => { lista.append(...linhas.slice(6)); mais.remove(); });
      }
      cartoes.push(el('section', { class: 'cartao' }, titulo('Histórico', 'relogio'), lista, mais ? el('div', { class: 'centro' }, mais) : null));
    }
    tela(...cartoes);
    // Pagou por outro caminho ou o comprovante foi aprovado? Avisa aqui sem recarregar
    const abertos = d.abertos.map((p) => p.id);
    if (abertos.length) vigiarPagamento(abertos.slice(0, 40));
    oferecerTermos(d);
  }

  function mostrarPix(area, r, d) {
    if (!r.pix) { area.replaceChildren(el('p', { class: 'erro', role: 'alert' }, icone('alerta'), el('span', {}, 'Não foi possível gerar o Pix agora. Fale com o responsável pelo WhatsApp.'))); return; }
    const caixa = el('textarea', { class: 'pix-codigo', readonly: true, rows: '4', 'aria-label': 'Pix copia e cola' });
    caixa.value = r.pix;
    caixa.addEventListener('focus', () => caixa.select());
    // Quase todo mundo paga pelo celular (não dá para ler o QR da própria tela): copiar vem primeiro e em destaque
    const rotCopiar = [icone('copiar'), el('span', {}, 'Copiar código Pix')];
    const copiar = el('button', { class: 'botao botao-copiar', type: 'button' }, ...rotCopiar);
    const passo = el('p', { class: 'pix-passo', role: 'status', 'aria-live': 'polite', hidden: true },
      icone('check'), el('span', {}, el('strong', {}, 'Código copiado! '), 'Agora abra o app do seu banco, escolha Pix › Pix Copia e Cola e cole o código.'));
    let tempo = null;
    copiar.addEventListener('click', async () => {
      const ok = await copiarTexto(r.pix);
      if (!ok) { caixa.focus(); caixa.select(); aviso('Não consegui copiar sozinho. Segure o dedo no código e escolha Copiar.', true); return; }
      copiar.classList.add('copiado'); copiar.replaceChildren(icone('check'), el('span', {}, 'Copiado!'));
      passo.hidden = false;
      if (navigator.vibrate) try { navigator.vibrate(30); } catch {}
      clearTimeout(tempo); tempo = setTimeout(() => { copiar.classList.remove('copiado'); copiar.replaceChildren(icone('copiar'), el('span', {}, 'Copiar de novo')); }, 2500);
    });
    let qr = null;
    try { qr = el('div', { class: 'qr' }, window.QR.svg(r.pix, 'QR Code do Pix'), el('p', { class: 'dica' }, 'Está em outro aparelho? Abra o app do banco e aponte a câmera para o QR Code.')); } catch { qr = null; }
    const espera = el('p', { class: 'espera' }, d.pix_auto ? el('span', { class: 'pulso', 'aria-hidden': 'true' }) : null, d.pix_auto ? 'Aguardando o pagamento. Esta tela avisa sozinha quando o Pix cair.' : '');
    area.replaceChildren(el('div', { class: 'pix' },
      el('div', { class: 'pix-topo' }, el('span', { class: 'cartao-ico' }, icone('pix')), el('div', {}, el('strong', {}, `Pix de ${brl(r.total)}`), el('p', { class: 'suave' }, r.itens.map((i) => i.servico).join(' + ')))),
      copiar, passo, caixa,
      d.pix_auto ? null : el('p', { class: 'dica' }, 'Depois de pagar, envie o comprovante no WhatsApp onde recebeu a cobrança.'),
      espera, qr ? el('p', { class: 'separador' }, el('span', {}, 'ou leia o QR Code')) : null, qr));
    area.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    if (d.pix_auto && Array.isArray(r.ids) && r.ids.length) vigiarPagamento(r.ids, { total: r.total, ativo: true });
  }

  async function copiarTexto(texto) {
    try { await navigator.clipboard.writeText(texto); return true; }
    catch {
      const t = el('textarea', { readonly: true }); t.value = texto; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.append(t); t.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove(); return ok;
    }
  }

  // Pergunta ao servidor se o pagamento já caiu e avisa na hora, sem precisar recarregar.
  // ativo: logo depois de gerar o Pix (a cada 4 s, por 30 min). Em segundo plano: tudo que está em aberto ou em conferência (a cada 15 s).
  function vigiarPagamento(ids, { total = null, ativo = false } = {}) {
    pararVigia();
    let ocupado = false, falhas = 0;
    const inicio = Date.now();
    const pendentes = new Set(ids);
    vigia = setInterval(async () => {
      if (ocupado || document.hidden) return;
      if (Date.now() - inicio > (ativo ? 30 : 120) * 60000) return pararVigia();
      ocupado = true;
      try {
        const s = await api(`status?ids=${[...pendentes].join(',')}`); falhas = 0;
        const novos = (s.pagos || []).filter((id) => pendentes.has(id));
        if (s.pago || novos.length) {
          pararVigia();
          if (ativo && s.pago) {
            tela(el('section', { class: 'cartao sucesso', role: 'status', 'aria-live': 'polite' }, el('span', { class: 'check-grande' }, icone('check')),
              el('h2', {}, 'Pagamento confirmado!'), el('p', { class: 'suave' }, total ? `Recebemos ${brl(total)}. Obrigado!` : 'Obrigado!')));
            setTimeout(carregar, 2500);
          } else {
            const valor = (s.valores || []).filter((v) => novos.includes(v.id)).reduce((t, v) => t + Number(v.valor), 0);
            await carregar();
            aviso(valor ? `Pagamento de ${brl(valor)} confirmado. Obrigado!` : 'Pagamento confirmado. Obrigado!');
          }
        }
      } catch (e) { if (e.sessao) { pararVigia(); telaLogin(); } else if (++falhas >= 5) pararVigia(); }
      ocupado = false;
    }, ativo ? 4000 : 15000);
  }

  async function carregar() {
    try { telaPainel(await api('eu')); }
    catch (e) { if (e.sessao) telaLogin(); else tela(el('p', { class: 'erro', role: 'alert' }, e.message), el('button', { class: 'botao', type: 'button', onclick: carregar }, 'Tentar de novo')); }
  }

  // Rodapé: link para ler os termos a qualquer momento
  (function rodape() {
    const r = document.getElementById('rodape'); if (!r) return;
    const partes = [el('p', {}, 'Dúvidas? Responda no WhatsApp onde você recebe as cobranças.')];
    r.replaceChildren(...partes);
    buscarTermos().then((t) => {
      if (!t.versao) return;
      const b = el('button', { class: 'link-inline', type: 'button' }, 'Termos de uso');
      b.addEventListener('click', async () => { try { termosCache = null; await janelaTermos(await buscarTermos(), 'ler'); } catch (e) { aviso(e.message, true); } });
      r.append(el('p', {}, b));
    }).catch(() => {});
  })();

  btnSair.addEventListener('click', async () => { try { await api('sair', {}); } catch {} telaLogin('Você saiu da sua conta.'); });
  carregar();
})();
