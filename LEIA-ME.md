# GroupStreaming: bot de WhatsApp + painel

Sistema para administrar cotas de streaming compartilhadas. O WhatsApp é conectado pela **Evolution API**, lendo um QR code com o número do bot. Não precisa de app na Meta nem de modelos aprovados.

**O que ele faz sozinho**

- **Cobra pelo WhatsApp**: lembrete 2 dias antes, outro no dia do vencimento e cobrança de atraso 2 dias depois. O Pix copia e cola vai numa mensagem separada, para o cliente copiar com um toque.
- **Recebe comprovantes**: o cliente manda foto ou PDF, o bot guarda o arquivo e te avisa. Você responde `ok 12` no WhatsApp ou clica em *Confirmar* no painel.
- **Cuida dos grupos**: quem paga é adicionado ao grupo do WhatsApp, e quem passa de 5 dias de atraso é removido (só depois de já ter recebido a cobrança de atraso em outro dia). Se um grupo não estiver vinculado, o bot só te avisa e você faz na mão.
- **Avisa as renovações**: 2 dias antes de cada streaming cobrar no seu cartão.
- **Resumo diário no seu WhatsApp** (às 9h, só se houver algo a fazer).
- **Painel de lucros**: lucro do mês, recebido × previsto, custo das assinaturas, atrasos, histórico de 6 meses e lucro por grupo.

> **Risco que você precisa conhecer.** A Evolution API não é oficial: ela se conecta como um "WhatsApp Web". O WhatsApp pode banir números que usam automação, principalmente se enviarem muita mensagem ou forem denunciados. Por isso:
> - use um **número só do bot**, nunca o seu pessoal;
> - o bot só escreve para quem já é seu cliente, com pausa aleatória de 4 a 12 segundos entre envios;
> - mantenha esse número aquecido: use ele normalmente por alguns dias antes de ligar as cobranças;
> - se o número for banido, você troca por outro e escaneia o QR de novo. Os dados ficam todos no painel.

---

## 1. O que você precisa

| Item | Custo aproximado |
|---|---|
| VPS Ubuntu 22.04 ou 24.04 com **2 GB de RAM** (a Evolution usa banco e cache) | R$ 30 a 50 por mês |
| Domínio ou subdomínio apontando para o VPS (pode ser grátis no duckdns.org) | grátis a R$ 40 por ano |
| Um chip com WhatsApp **só para o bot** | chip pré-pago |

Tudo roda em Docker, com um único comando.

---

## 2. Instalar no VPS

Conecte por SSH e rode:

```bash
# Docker
curl -fsSL https://get.docker.com | sh

# Caddy (HTTPS automático e gratuito)
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl unzip
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

Envie o arquivo `gestor-streaming.zip` para o servidor (WinSCP, FileZilla ou `scp gestor-streaming.zip root@IP:/opt/`) e descompacte:

```bash
cd /opt && unzip gestor-streaming.zip && cd gestor-streaming
cp .env.exemplo .env
```

Gere as senhas e cole no `.env`:

```bash
openssl rand -hex 32   # use em EVOLUTION_API_KEY
openssl rand -hex 16   # use em WEBHOOK_TOKEN
openssl rand -hex 16   # use em POSTGRES_SENHA (antes do primeiro "docker compose up")
nano .env              # preencha também PAINEL_SENHA, ADMIN_TELEFONE e os dados do Pix
```

Os campos `EVOLUTION_URL` e `EVOLUTION_WEBHOOK_URL` já vêm certos para o Docker, então não mexa neles.

Suba tudo:

```bash
docker compose up -d --build
docker compose logs -f gestor     # Ctrl+C para sair; deve aparecer "Painel rodando"
```

### HTTPS para o painel

Aponte o domínio (registro **A**) para o IP do VPS e rode:

```bash
echo 'seu-dominio.com {
  reverse_proxy localhost:3000
}' | sudo tee /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

O painel abre em **https://seu-dominio.com**, pedindo o usuário e a senha do `.env`. A Evolution API fica fechada para a internet: só o painel conversa com ela.

---

## 3. Conectar o WhatsApp do bot

1. Abra o painel e vá na aba **WhatsApp**.
2. Clique em **Gerar QR code**.
3. No celular do bot: WhatsApp → **Aparelhos conectados** → **Conectar um aparelho** → leia o código.
4. A etiqueta muda para **Conectado**. O painel já configura sozinho o recebimento de mensagens.

Para usar a adição e a remoção automática, **coloque o número do bot como administrador de cada grupo**.

---

## 4. Começando a usar

1. **Grupos**: cadastre cada assinatura com o valor que você paga, o dia em que cobra no cartão e as vagas. Em *Grupo do WhatsApp*, escolha o grupo real para o bot cuidar dele (opcional).
2. **Membros**: cadastre cada cliente com WhatsApp, grupo, mensalidade e dia de vencimento. Marque *Já pagou este mês* para quem está em dia.
3. **Teste antes de valer**: cadastre você mesmo com outro número, use o botão **Cobrar** na aba Pagamentos e mande um comprovante de teste.
4. Se quiser ensaiar sem enviar nada, coloque `MODO_TESTE=sim` no `.env`. As mensagens ficam só registradas na aba Mensagens.

### O dia a dia

- Às 9h (`HORA_ENVIO`) o bot manda lembretes e cobranças e faz as adições e remoções nos grupos vinculados. Depois manda um resumo para você com o que foi feito e o que depende de você.
- As mensalidades de cada mês são criadas sozinhas, e as do mês seguinte já aparecem na última semana.
- O cliente pode escrever para o bot:
  - **PIX**: recebe o código do que está em aberto.
  - **Foto ou PDF do comprovante**: o pagamento vira "Comprovante" e você é avisado.
  - **ATENDENTE**: você recebe a mensagem dele.
  - Qualquer outra coisa: ele vê a situação dele e as opções.

### Comandos que você manda do seu WhatsApp para o bot

| Comando | O que faz |
|---|---|
| `resumo` | lucro do mês, comprovantes, atrasados, quem remover ou adicionar, renovações |
| `ok 12` | confirma o pagamento nº 12, avisa o cliente e adiciona ao grupo se estiver fora |
| `fora 5` | marca o membro nº 5 como removido do grupo |
| `dentro 5` | marca o membro nº 5 como adicionado ao grupo |

### Opções do `.env`

| Opção | Padrão | O que faz |
|---|---|---|
| `LEMBRETE_DIAS_ANTES` | 2 | lembrete X dias antes, além de outro no dia |
| `COBRAR_ATRASO_APOS_DIAS` | 2 | cobrança de atraso X dias depois do vencimento |
| `REMOVER_APOS_DIAS` | 5 | dias de atraso para remover do grupo |
| `AUTO_GRUPOS` | sim | `nao` desliga a adição e a remoção automáticas (o bot só avisa) |
| `AVISAR_RENOVACAO_DIAS_ANTES` | 2 | aviso das renovações no seu cartão |
| `AUTO_CONFIRMAR_COMPROVANTE` | nao | `sim` confirma na hora que chega o comprovante. É mais prático, mas aceita comprovante falso |
| `HORA_ENVIO` | 9 | hora das mensagens automáticas |

Os textos das mensagens ficam em `src/whatsapp.js`, no bloco `TEXTOS`, caso queira mudar o jeito de falar.

Depois de mudar o `.env`, aplique com `docker compose up -d`.

---

## 5. Backup

**Automático.** Todo dia, depois das 9h, o sistema copia o banco de dados e **manda o arquivo para o seu WhatsApp** (o arquivo termina em `.db.gz`). Ele também guarda os últimos 14 na pasta `data/backups/` do servidor (`BACKUP_DIAS_MANTER` muda esse número).

**O que você deve fazer:** guarde esses arquivos fora do servidor. O WhatsApp já serve, mas de vez em quando salve o mais recente no seu computador ou no Google Drive. Uma cópia que só existe no servidor não protege contra a perda do servidor.

**Na hora que quiser:** no painel, aba **Mensagens → Backup**, use **Baixar backup agora** (baixa para o seu computador) ou **Enviar backup no WhatsApp**.

**O que o backup guarda:** grupos, membros, pagamentos, custos e o histórico de mensagens. O backup do WhatsApp e o download **não guardam** as fotos dos comprovantes (pasta `data/comprovantes/`; a cópia por e-mail, abaixo, guarda), nem a conexão do WhatsApp (basta ler o QR code de novo). Para proteger também o servidor inteiro, veja se o seu plano da Hostinger tem a opção de backup ou snapshot do VPS e ative.

### Cópia grátis por e-mail (recomendado)

O backup pelo WhatsApp não guarda os comprovantes e fica no seu celular. A cópia por e-mail resolve isso **sem custo**: todo dia vai um e-mail para o seu Gmail com o banco completo, a chave das senhas e os comprovantes novos desde o último envio, **tudo criptografado** com uma senha que só você sabe.

1. Precisa do `GMAIL_USUARIO` e `GMAIL_SENHA_APP` (os mesmos da seção 5.6). Se você não usa os códigos de verificação, preencha mesmo assim e coloque `EMAIL_CODIGOS=nao`.
2. Invente uma frase longa (12 caracteres ou mais) e coloque em `BACKUP_SENHA=` no `.env`. **Guarde essa frase no seu gerenciador de senhas: sem ela, o backup não abre, nem para você.**
3. Aplique: `cd /opt/gestor-streaming && docker compose up -d`.
4. No painel, aba **Mensagens → Backup → Cópia por e-mail**, clique em **Enviar backup por e-mail agora** e confira se o e-mail chegou.

Como funciona:
- O e-mail sai todo dia junto com o backup automático. Se o arquivo passar de ~12 MB, vai em várias partes ("parte 1 de 3"...). Na primeira vez, com todos os comprovantes antigos, pode levar alguns dias de partes; o painel mostra quantos ficaram para o dia seguinte.
- Se o envio falhar, você recebe um aviso no WhatsApp e nada se perde: no próximo envio vão os comprovantes que faltaram.
- **Não apague esses e-mails.** O banco mais recente basta, mas cada comprovante vai uma vez só, no dia em que chegou. Os 15 GB grátis do Gmail dão para muitos anos. Dica: crie um filtro no Gmail para o assunto "Backup do gestor" ir para um marcador e pular a caixa de entrada.
- Com `BACKUP_SENHA` preenchida, o backup que vai pelo WhatsApp também passa a sair criptografado (arquivo `.gsbk`).
- Sem `BACKUP_SENHA`, nada é mandado por e-mail: dado de cliente nunca sai sem criptografia.

### Restaurar do e-mail (`.gsbk`)

Com o sistema instalado (no servidor novo, rode antes a instalação normal), baixe do Gmail os anexos `.gsbk`: **todas as partes de todos os dias**, se quiser todos os comprovantes, ou só a parte 1 do dia mais recente, se bastar o banco. Envie os arquivos pelo WinSCP para `/opt/gestor-streaming/restaurar/` e rode:

```bash
cd /opt/gestor-streaming
docker compose run --rm -v "$PWD/restaurar:/restaurar" gestor sh -c 'node src/restaurar.js /restaurar/data /restaurar/*.gsbk'
```

Ele pede a `BACKUP_SENHA` (ou usa a do `.env`) e monta a pasta `restaurar/data` com o banco do dia mais recente, a chave das senhas e todos os comprovantes. Depois troque a pasta:

```bash
docker compose stop gestor
mv data data-antiga && mv restaurar/data data
docker compose up -d
```

Confira o painel. Se estiver tudo certo, apague `data-antiga` e a pasta `restaurar` quando quiser.

### Restaurar um backup (servidor novo ou dados perdidos)

Com o sistema instalado, envie o arquivo `.db.gz` para `/opt/gestor-streaming/` pelo WinSCP e rode:

```bash
cd /opt/gestor-streaming
docker compose stop gestor
gunzip -c NOME-DO-ARQUIVO.db.gz > data/gestor.db
rm -f data/gestor.db-wal data/gestor.db-shm
docker compose start gestor
```

Troque `NOME-DO-ARQUIVO` pelo nome real do backup. Depois recarregue o painel.

**Importante, senhas dos streamings:** elas ficam criptografadas no backup e a chave **não vai junto**. Num servidor novo, envie também o arquivo `chave-senhas.key` (o que você baixou no painel) para a pasta `data/` antes de iniciar, ou, se usa `CHAVE_SENHAS` no `.env`, coloque o mesmo valor. Sem a chave tudo volta, menos as senhas dos grupos: é só digitá-las de novo em Editar grupo.

## 5.5 Pix com confirmação automática (Mercado Pago)

Com isso ligado, cada cobrança sai com um Pix próprio (valor e cliente já identificados) e, quando o cliente paga, o sistema confirma sozinho: avisa o cliente, coloca no grupo e te avisa. Sem isso, continua tudo como antes (sua chave Pix + você confirma).

**Importante:** este recurso ainda **não foi testado com o Mercado Pago de verdade** (só com simulação). Confira no site do Mercado Pago as taxas e se uma conta de pessoa física (CPF) pode receber assim. O dinheiro cai na conta do Mercado Pago e você transfere para o Bradesco. Teste primeiro com uma cobrança real de R$ 1.

1. Crie uma conta no Mercado Pago e, em "Seu negócio > Credenciais" (developers), crie uma aplicação e copie o **Access Token de produção** (começa com `APP_USR-`). Nunca mande esse token no chat.
2. No servidor, edite o `.env` (`nano /opt/gestor-streaming/.env`) e preencha `MP_ACCESS_TOKEN=APP_USR-...`. Depois: `cd /opt/gestor-streaming && docker compose up -d`.
3. No Mercado Pago, em Webhooks da aplicação, cadastre `https://vtgrupos.tech/webhook/mercadopago?token=SEU_WEBHOOK_TOKEN` (o mesmo valor de `WEBHOOK_TOKEN` do `.env`) para o evento de **Orders**.
4. Cadastre um membro de teste de R$ 1, clique em cobrar e pague. Em até 20 segundos (ou na hora, se o webhook funcionar) o pagamento vira "pago".

**Opcional, mais seguro:** na mesma tela de Webhooks, copie a **assinatura secreta** e coloque em `MP_WEBHOOK_SECRET=` no `.env`. Com ela, o sistema recusa avisos sem a assinatura do Mercado Pago, mesmo que a URL com o token vaze. Se depois disso os avisos começarem a ser recusados (aparece "assinatura inválida" no log), apague a linha: a conferência automática continua funcionando.

Mesmo se o webhook falhar, o sistema confere sozinho a cada 20 segundos. Se o Mercado Pago ficar fora do ar, o cliente recebe sua chave Pix fixa (e você confirma como antes). Pix repetido ou pago por cliente já apagado gera aviso no seu WhatsApp.

## 5.6 Código de verificação do e-mail (Netflix, Disney+, Prime Video, HBO Max)

O cliente manda **código** no WhatsApp do bot e recebe o código (ou o link de confirmação, no caso da Netflix) do e-mail mais recente, com até 15 minutos. Se estiver em mais de um serviço, o bot pergunta de qual (ex.: "código netflix").

**Regras de segurança:** só recebe quem é membro ativo do serviço e não está com a mensalidade atrasada além de `REMOVER_APOS_DIAS`. Cada cliente pode pedir no máximo 6 vezes por hora. O bot só **lê** o e-mail, nunca apaga nem envia nada.

**Importante:** foi testado só com um Gmail simulado. Os remetentes e o formato de cada streaming (Netflix, Disney+, Prime, HBO) foram escritos de memória e podem precisar de ajuste. Teste cada um com um pedido de código de verdade.

1. Todos os logins dos streamings precisam cair em **um mesmo Gmail**. Se os e-mails de login forem de outros provedores, configure o encaminhamento automático deles para esse Gmail.
2. Na conta Google desse Gmail: ative a **verificação em duas etapas** e crie uma **senha de app** (Conta Google > Segurança > Senhas de app). Aparece uma senha de 16 letras.
3. No servidor: `nano /opt/gestor-streaming/.env`, preencha `GMAIL_USUARIO=seuemail@gmail.com` e `GMAIL_SENHA_APP=` com a senha de app (nunca mande essa senha no chat). Salve e rode `cd /opt/gestor-streaming && docker compose up -d`.
4. O serviço precisa ter **Netflix**, **Disney**, **Prime** (ou Amazon) ou **HBO/Max** no nome ou na plataforma. Teste: no streaming, peça o código na tela de login e mande **código** para o bot.

Se o Gmail recusar a senha, o bot avisa você no WhatsApp (no máximo 1 vez por hora).

## 5.7 Proteção contra ban e alerta de desconexão

- **Envio em lotes:** a partir de `HORA_ENVIO`, o bot cobra `COBRANCAS_POR_LOTE` clientes (padrão 5) a cada 10 minutos, com pausas aleatórias entre eles. Com 10 vencimentos no mesmo dia, as cobranças saem em uns 10 a 15 minutos, e não de uma vez.
- **Limite por dia:** no máximo `LIMITE_COBRANCAS_DIA` clientes (padrão 30). O que passar fica para o dia seguinte e aparece no seu resumo diário. O botão "rodar rotina agora" do painel também respeita esse limite.
- **Textos variados:** lembretes, cobranças de atraso e confirmações têm 3 redações cada, sorteadas. Para editar, veja `TEXTOS_VARIOS` em `src/whatsapp.js`.
- **Falha de envio não perde cobrança:** se o WhatsApp estiver fora do ar, a cobrança não é marcada como enviada e é tentada de novo no próximo lote. Um número que falha 2 vezes no dia (por exemplo, que não tem WhatsApp) sai da fila do dia.
- **Alerta de desconexão:** se o bot ficar fora do ar por cerca de 10 minutos, o painel mostra uma faixa vermelha e você recebe um **e-mail** (o WhatsApp não consegue avisar de si mesmo). O e-mail usa o mesmo `GMAIL_USUARIO` e `GMAIL_SENHA_APP` dos códigos; se não estiverem configurados, só a faixa do painel avisa. Quando o bot volta, você recebe uma mensagem no WhatsApp.

Dicas que dependem de você: use um chip só para o bot, deixe o número "aquecido" por 2 semanas com conversas normais antes de ligar as cobranças, peça aos clientes para salvarem o contato e não adicione muita gente nos grupos de uma vez.

## 5.8 Cobrança única para cliente em vários planos

Se o mesmo telefone está em mais de um plano e os vencimentos caem no mesmo dia de aviso, o cliente recebe **uma mensagem só**, com a lista dos planos e o total, e **um Pix só** com o valor total. Isso vale para lembrete, atraso e para quando o cliente digita *PIX*. Para o limite diário, cada cliente conta como uma cobrança.

Como a confirmação funciona:
- **Pix automático (Mercado Pago):** o Pix do total paga todos os planos juntos e os confirma de uma vez. Se parte do valor já estava paga, ou algum cadastro foi apagado, você recebe um aviso de divergência para conferir.
- **Chave Pix fixa (manual):** o comprovante enviado pelo cliente vale para o grupo inteiro, e você recebe um aviso com o comando pronto, por exemplo `ok 12 13 14`, que confirma os três de uma vez.

Se o cliente pagar só um plano por fora, use `ok 12` só para ele. Clientes com planos em dias de vencimento diferentes continuam recebendo uma cobrança por vez, e a cobrança única só junta o que vence no mesmo aviso. Esse recurso não se aplica à API oficial da Meta (`PROVEDOR=meta`).

## 5.9 Calendário das cobranças e último aviso

O bot não cobra todo dia. Cada cliente recebe, no máximo, uma mensagem por etapa:

| Quando | O que acontece |
|---|---|
| `LEMBRETE_DIAS_ANTES` dias antes (padrão 2) | lembrete com o Pix |
| No vencimento | "vence hoje" |
| `COBRAR_ATRASO_APOS_DIAS` dias depois (padrão 2) | cobrança de atraso |
| 1 dia antes da remoção (padrão: 4º dia de atraso) | **último aviso**: "a partir de amanhã seu acesso será removido" |
| `REMOVER_APOS_DIAS` dias depois (padrão 5) | remoção do grupo |

A remoção só acontece depois que o último aviso foi enviado em um dia anterior. Isso garante que ninguém é removido sem ter sido avisado do prazo, mesmo se o sistema ficar fora do ar por um dia. O último aviso só existe se houver pelo menos um dia entre a cobrança de atraso e a remoção (com os valores padrão há).

## 5.10 Reativação depois da remoção do grupo

Quando o bot remove alguém do grupo por atraso, o cliente recebe na hora uma mensagem avisando da remoção, com o valor para voltar e o Pix copia e cola. Esse valor é a mensalidade em aberto **mais a taxa de reativação**, definida em `TAXA_REATIVACAO` no `.env` (padrão R$ 2,00; use `0` para não cobrar taxa). Quando o pagamento é confirmado, o sistema adiciona o cliente de volta ao grupo sozinho.

- A taxa é somada uma vez por pagamento em aberto e entra no valor recebido do mês.
- Cliente removido de mais de um grupo recebe uma mensagem só, com o total, e o comprovante vale para todos.
- Depois dessa mensagem o bot não cobra mais: o cliente volta quando quiser, pagando, ou digitando *PIX* para receber o código de novo.
- Se o cliente pagar um Pix antigo (sem a taxa), o sistema confirma, o cliente volta ao grupo e você recebe um aviso com a diferença de valor.
- Remoções manuais (comando `fora 5` ou pelo painel) não enviam essa mensagem. Só vale para as remoções automáticas.

Em contratos de consumo, a multa por atraso costuma ter limite legal. Confira se uma taxa de reativação é adequada para o seu caso.

## 5.11 Área do cliente

Seus clientes acessam `https://vtgrupos.tech/cliente` (troque pelo seu domínio) pelo celular. O painel do dono continua em `https://vtgrupos.tech/`, com a sua senha, e não muda.

**Como o cliente entra (sem senha):** digita o WhatsApp com DDD, recebe um código de 6 dígitos no WhatsApp, digita o código e fica logado por 7 dias (`CLIENTE_SESSAO_DIAS`).

**O que ele vê:** o que está a pagar (com o botão para gerar o Pix de um ou de vários planos de uma vez, com o total), os planos com valor e dia de vencimento, e o histórico de pagamentos.

**Segurança:**
- O código vale 10 minutos, é de uso único e fica guardado só como hash. Depois de 5 erros ele é invalidado.
- Só entra quem tem o número cadastrado como membro ativo. Se o número não tiver cadastro, a página avisa "Este número não tem cadastro" e não envia nada no WhatsApp. Isso significa que qualquer pessoa pode descobrir se um número é seu cliente (limitado a 12 tentativas por hora por endereço de internet).
- Há limite de pedidos por número (5 por hora, 1 a cada 60 segundos) e por endereço de internet.
- A sessão usa cookie protegido (HttpOnly, SameSite=Strict e Secure no HTTPS), e o cliente só enxerga os próprios dados.
- O código de acesso é uma mensagem a mais do bot, mas só quando o cliente pede. Qualquer pessoa que souber o número de um cliente pode pedir o código para ele, então o cliente pode receber um código que não pediu (limitado a 5 por hora). Se isso virar problema, me avise.

Para desligar a página, coloque `AREA_CLIENTE=nao` no `.env`.

### 5.11.1 Economia, antecipar meses e login/senha na tela (etapa 2)

**Preencha no painel, em cada grupo (editar):**
- **Preço individual oficial (R$/mês):** quanto custa o plano individual daquele streaming. Com isso o cliente vê "Você já economizou R$ X" (soma, mês a mês, da diferença entre o preço oficial e o que ele pagou) e "economiza R$ Y por mês" em cada plano. Se nenhum plano tiver esse preço, o card não aparece. Meses antecipados só contam na economia quando chegam.
- **Senha da conta:** junto com o login que você já cadastra, aparece para o cliente ao tocar em "Ver login e senha".

**Quem vê a senha:** só quem está no grupo e sem cobrança atrasada além de `REMOVER_APOS_DIAS`. Quem está bloqueado vê o aviso para regularizar. A senha nunca vem junto com os dados da tela, só ao tocar no botão (limite de 30 por hora).

**Antecipar:** o cliente escolhe, por plano, quantos meses adiantar (até `ANTECIPAR_MAX_MESES`, padrão 6, máximo 12). O sistema cria os meses futuros e gera **um Pix só** com o que estiver em aberto mais os meses escolhidos. Ao pagar, chega **uma única mensagem de confirmação** listando tudo. Repetir o pedido reaproveita o mesmo Pix e não duplica meses. Na parte financeira, cada mês antecipado conta no mês a que se refere. O comprovante enviado pelo cliente também cobre todos os itens do último Pix gerado, e o `ok 12 13 14` do admin confirma vários de uma vez.

**Membros do plano:** em "Meus planos" o cliente pode abrir "Quem está neste plano" e ver os outros membros do mesmo grupo com **só o primeiro nome** (sem telefone) e a situação do mês: Pago, Em aberto ou Em conferência. **Ninguém vê que outra pessoa está atrasada** (aparece só "Em aberto"); o próprio cliente continua vendo o atraso dele. Para esconder isso, coloque `MOSTRAR_MEMBROS=nao` no `.env`.

**QR Code do Pix:** ao gerar o Pix, a tela mostra o QR Code (o mesmo conteúdo do copia e cola) para o cliente apontar a câmera do app do banco. O QR é desenhado no próprio celular do cliente, sem serviço externo.

**Atualização automática:** com o Pix do Mercado Pago ligado, a tela pergunta ao servidor a cada 4 segundos se o Pix foi pago. Ao cair, mostra "Pagamento confirmado!" e volta sozinha para o painel atualizado. Com a chave Pix fixa (`PIX_AUTOMATICO=nao`) não há como saber que foi pago, então o cliente segue enviando o comprovante.

**Painel do dono, aba Membros:** clique em Nome, Grupo, Mensalidade, Vence ou Acesso no cabeçalho da tabela para ordenar. Clicar de novo inverte a ordem.

**Painel do dono, aba Grupos:** cada grupo é um card com a prévia do valor da assinatura (o que você paga) e do valor já pago pelos clientes no mês, com barra de progresso e "X de Y pagaram". Ao clicar no card, ele abre e mostra quem falta pagar (Em aberto, Atrasado ou Comprovante enviado) e quem já pagou, além de previsto, falta receber, lucro previsto e vagas. Os valores seguem o mês escolhido no topo do painel.

**Painel do dono, ordem e calendário:** os cards da aba Grupos ficam do grupo com mais recebido (em % do previsto) para o com menos. Na aba Pagamentos, clique em Cliente, Situação, Vence ou Valor para ordenar. Na Visão geral, logo abaixo do gráfico Receita e custo, há um calendário do mês: cada dia mostra bolinhas coloridas (vermelho atrasado, laranja comprovante, cinza a vencer, verde pago), o número de vencimentos e um ▣ nos dias em que a assinatura é cobrada no seu cartão. Toque num dia para ver, em uma linha por pessoa, o nome, o valor e a situação. Use as setas e o botão Hoje para navegar; meses futuros mostram os vencimentos previstos dos membros ativos.

**Atenção:** as senhas dos streamings ficam criptografadas no banco (veja a seção 5.13), mas os backups têm nome e telefone de todos os clientes. Não compartilhe backups nem o `.env`.

## 5.12 Troca de senha, lista de espera, textos, pausa/cancelamento e CSV

### Avisar troca de senha do grupo
Na aba **Grupos**, abra o grupo e toque em **Avisar troca de senha**. Quem está em dia e com acesso liberado recebe um WhatsApp dizendo que a senha mudou e com o link da área do cliente. **A senha nunca vai na mensagem.** Ao editar o grupo e mudar a senha, o painel já pergunta se quer avisar. Cada grupo só pode ser avisado de novo depois de 10 minutos. O link usa `URL_PUBLICA` (opcional no `.env`, ex.: `https://vtgrupos.tech/cliente/`); sem ele, usa o endereço pelo qual você abriu o painel.

### Lista de espera
Aba **Grupos**, no fim da página: **Lista de espera**. Você pode adicionar pessoas à mão, e quem cria cadastro na área do cliente e escolhe um streaming sem vaga entra na lista dele (veja a seção 5.14; máximo 300 na fila, e você recebe um aviso no WhatsApp). Quando uma vaga abre (membro removido ou cancelamento terminado), você recebe um aviso com quem está esperando. Botões: **Avisar vaga** (manda o WhatsApp com grupo e valor), **Entrou** e **Remover**. Atenção: a criação de cadastro é pública (com limites).

### Textos das mensagens (aba Textos)
Edite cada mensagem do bot (lembrete, atraso, último aviso, remoção, confirmação, versões "vários planos", troca de senha, vaga aberta, pausa, cancelamento, pedido recusado). Até 6 variações por mensagem; o bot sorteia uma a cada envio. Use as variáveis em chaves, como `{nome}` e `{valor}` (toque no chip para inserir). Variável inexistente é recusada ao salvar. Há prévia com dados de exemplo e **Restaurar padrão**. O Pix copia e cola continua indo em uma segunda mensagem.

### Pausa e cancelamento pedidos pelo cliente
Na área do cliente, em cada plano: **Pausar ou cancelar**. O pedido aparece em "O que fazer agora" na Visão geral, e você **Aprova** ou **Recusa** ali (ou no WhatsApp: `aprovar 3` / `recusar 3`). O cliente é avisado do resultado.
- **Pausa**: começa depois do último mês pago e dura de 1 a `PAUSA_MAX_MESES` (padrão 3). Nesses meses não há cobrança e o cliente sai do grupo (se você usa grupos automáticos; senão a rotina avisa para remover à mão). A vaga conta como ocupada.
- **Cancelamento**: se o mês atual já está pago, vale até o próximo vencimento; se não, vale hoje. Depois disso o membro é desativado, sai do grupo e você é avisado da vaga livre.
- Cliente em atraso não consegue pedir; só um pedido pendente por vez; ele pode retirar o pedido.

### Exportar CSV (Excel)
Botões "Exportar CSV" em Pagamentos (mês escolhido) e Membros, e link do resumo financeiro de 12 meses na Visão geral. Abrem direto no Excel em português (separador `;`, vírgula decimal, datas dd/mm/aaaa). Os arquivos têm dados de clientes: guarde com cuidado.

## 5.13 Senhas criptografadas, registro de ações, reajuste em massa e indicação

### Senhas dos streamings criptografadas
Na primeira vez que o sistema sobe, as senhas dos grupos que estavam em texto puro são criptografadas (AES-256-GCM) no banco e, portanto, nos backups. No painel e na área do cliente nada muda: você e os clientes em dia continuam vendo a senha normalmente. A chave fica em `data/chave-senhas.key` (ou no valor `CHAVE_SENHAS` do `.env`, se você preferir) e **não entra no backup**. Você recebe um aviso no WhatsApp, uma vez, para baixar a chave: painel, aba **Mensagens**, em Backup, botão **Baixar chave das senhas**. Guarde esse arquivo fora do servidor (gerenciador de senhas). Se perder a chave e o servidor, o resto volta do backup e você só digita as senhas de novo.

### Aba Atividade
Mostra, em ordem, o que aconteceu: ações no painel (criar/editar/excluir grupo e membro, mudar senha sem mostrar a senha, marcar pago, reajuste, aprovar pedido), ações do bot (Pix confirmado, cobranças enviadas, entrada e saída do grupo, descontos aplicados), comandos seus pelo WhatsApp e pedidos dos clientes. Tem filtro por origem e busca. Guarda 90 dias. Serve para descobrir quem mudou algo, ou por que um valor está diferente.

### Reajuste de preço em massa
Aba **Grupos**, no grupo: **Reajustar mensalidades**. Escolha aumentar em % ou um valor fixo para todos, e o mês em que vale (do mês atual até 6 meses à frente). **Ver prévia** mostra cada membro com o valor antigo e o novo; só depois dela o botão **Aplicar reajuste** é liberado. Mensalidades já pagas nunca mudam; as em aberto a partir do mês escolhido passam ao valor novo. Se marcado, cada cliente recebe um WhatsApp com valor antigo, novo e mês (o texto é editável na aba Textos). Limites: percentual entre -50 e 100, valor fixo até R$ 1.000.

### Indicação com desconto
**Pelo site:** quem cria o cadastro na área do cliente vê o campo opcional **Alguém indicou você?** (WhatsApp de quem indicou). Ao escolher o streaming, a indicação é registrada sozinha se esse número for de um cliente ativo (você recebe "Indicado por Fulano" no aviso). Número inválido, que não é cliente ou o próprio número são ignorados em silêncio, sem atrapalhar o cadastro.

Ao cadastrar um membro novo, o campo **Indicado por** (opcional) liga o amigo a quem indicou. Quando o amigo paga a primeira mensalidade, quem indicou ganha `INDICACAO_DESCONTO_PERCENT` % (padrão 50) de desconto em uma mensalidade: a próxima em aberto e ainda sem Pix gerado. Se não houver uma elegível, o desconto fica garantido e é aplicado no dia seguinte, pela rotina. Quem indicou é avisado no WhatsApp. A lista fica em Membros, seção **Indicações**, e a área do cliente mostra o cartão "Indique um amigo". Use `INDICACAO_DESCONTO_PERCENT=0` para desligar tudo. Não vale para quem já era cliente nem para o mesmo número.

### Sobre os avisos de renovação do cartão
Já existiam: o resumo diário que o bot manda no seu WhatsApp traz "Renovações" dos grupos que cobram no seu cartão nos próximos `AVISAR_RENOVACAO_DIAS_ANTES` dias (padrão 2).

## 5.14 Entrada automática no grupo e cadastro pela área do cliente

### Você cadastra no painel
Ao criar um membro **sem** marcar "Já está no grupo", o sistema adiciona a pessoa ao grupo do WhatsApp na hora, **se o grupo tiver vaga** (e se a automação de grupos estiver ligada e o grupo tiver o vínculo configurado). O painel avisa o resultado: adicionado, grupo cheio (não adicionei), falha (adicione à mão) ou sem automação (adicione à mão). Quem já pagou o mês e está fora do grupo, por exemplo porque a adição falhou, é adicionado sozinho pela conferência de 10 em 10 minutos (uma tentativa por hora por pessoa). Quem está em atraso nunca é readicionado sozinho.

### A pessoa se cadastra sozinha
Na área do cliente, quem digita um número sem cadastro vê "Quer ser cliente?": informa o nome, recebe o código no WhatsApp e entra. Só depois de confirmar o número ela vê os streamings, com valor e vagas livres:
- **Há vaga:** "Quero entrar" cria o plano dela, com a primeira mensalidade e o Pix. Ela só entra no grupo e só vê login e senha **depois de pagar**. Se não pagar em `CADASTRO_PRAZO_DIAS` dias (padrão 2), a vaga é liberada e você é avisado. Comprovante enviado segura a vaga.
- **Sem vaga:** "Entrar na lista de espera" daquele streaming (e "Sair da lista"). Você já recebia o aviso quando uma vaga abre.
O valor é o da última mensalidade do grupo, ou, se o grupo está vazio, o custo dividido pelas vagas. Ajuste depois em Editar membro se precisar. Você recebe um aviso no WhatsApp a cada cadastro, entrada em lista e escolha de plano. Com `CADASTRO_AUTOMATICO=nao`, ninguém entra sozinho: só lista de espera. O cadastro público tem limites (5 por hora por endereço, 3 por dia por número, 500 no total) e cadastros parados há 30 dias são apagados.

## 5.15 Adicionar ao grupo pelo painel e convite por link (Spotify Família etc.)

### Adicionar e remover do grupo do WhatsApp com um clique
Na aba **Membros**, cada linha tem **Adicionar ao grupo** (ou **Remover do grupo**), e em **O que fazer agora** os itens "Adicionar" e "Remover" têm **Adicionar agora** / **Remover agora**. O sistema faz pelo WhatsApp do bot e marca o membro. Os botões só aparecem se a automação de grupos estiver ligada e o grupo tiver o vínculo com o grupo do WhatsApp (Editar grupo, campo "Grupo do WhatsApp"). Se o WhatsApp recusar (por exemplo, privacidade do contato), o painel avisa e você faz à mão e marca "Já adicionei". O interruptor manual "No grupo" continua existindo.

### Convite por link
Alguns serviços não têm login e senha compartilhados: você manda um **link de convite** (Spotify Família, YouTube Premium Família e parecidos). Em **Editar grupo**, preencha **Link de convite** (precisa começar com https://). O link fica criptografado no banco, como as senhas.
- **Depois do 1º pagamento confirmado**, o cliente recebe o convite no WhatsApp sozinho (uma vez). Desligue com `CONVITE_AUTOMATICO=nao`.
- Na aba Membros, **Enviar convite** / **Reenviar convite** manda na hora, e a linha mostra quando foi enviado.
- Na área do cliente, quem está em dia vê **Ver link de convite** (ou o link junto com login e senha, se o grupo tiver os dois) e o botão **Abrir convite**.
- O texto da mensagem é editável na aba Textos ("Convite por link").
**Importante:** os links do Spotify Família costumam valer para **uma pessoa só** e expiram. Gere um link novo no Spotify antes de cada novo membro, cole em Editar grupo e então envie o convite. Se o mesmo link for reutilizado, o segundo cliente pode não conseguir entrar.

## 5.16 Comunicado, pedidos de ajuda, importar CSV, desconto, multa e ajudante

### Comunicado em massa
Aba **Comunicado**: escolha **todos os clientes**, **um grupo** ou **um cliente só**, escreva a mensagem (use `{nome}` para o primeiro nome), clique em **Ver prévia** (mostra quantas pessoas recebem e um exemplo) e depois em **Enviar comunicado**. As mensagens saem uma por vez, com pausa entre elas. O histórico dos últimos envios aparece embaixo.

**Agendar para uma data e hora:** marque **Agendar para depois**, escolha a data e a hora, clique em **Ver prévia** e depois em **Agendar comunicado**.
- Os agendados aparecem em **Agendados**, do mais próximo ao mais distante, com o botão **Cancelar** (vale até a hora do envio).
- O horário é o do servidor (`TZ` do `.env`, padrão `America/Sao_Paulo`). Dá para agendar de 1 minuto até 90 dias à frente, com no máximo 50 agendamentos esperando.
- A lista de quem recebe é montada **na hora do envio**: quem entrou no grupo depois recebe, quem saiu não recebe. Se o cliente escolhido sair antes, o agendamento não sai e o motivo aparece na lista.
- O sistema confere a cada minuto. Se a rotina de cobranças estiver rodando, o comunicado espera ela terminar, para não somar envios ao mesmo tempo. Vários agendados para o mesmo horário saem um depois do outro.
- Se o WhatsApp estiver desconectado na hora, o envio espera ele voltar. Passadas 12 horas do horário marcado, o comunicado não sai mais (para não chegar fora de hora) e fica como **Interrompido**.
- Para horários antes das 8h ou depois das 21h, o painel mostra um aviso: mensagem fora de hora incomoda e aumenta o risco de denúncia e bloqueio do número.
- O ajudante não tem acesso a comunicados, nem aos agendados.
- Limite por envio: `COMUNICADO_MAX=150` (mínimo 10, máximo 500). Passou disso, envie por grupo.
- Só um comunicado por vez. Se 3 envios seguidos falharem (ex.: WhatsApp caiu), ele é interrompido.
- **Só funciona com o WhatsApp por QR code (Evolution).** Na API oficial da Meta a mensagem livre não é permitida.
- Mandar mensagem em massa pelo número não oficial tem risco de bloqueio: use com moderação e só para clientes que já falam com você.

### Pedido de ajuda pela área do cliente
Em cada plano o cliente tem **Estou com problema** (senha, convite, grupo, pagamento ou outro, com texto opcional). Você recebe no WhatsApp e em **O que fazer agora**. Para fechar, clique em **Resolvido** ou responda `resolvido 12` (o número vem na mensagem). O cliente é avisado. Um pedido aberto por plano de cada vez e no máximo 5 por hora.

### Importar membros por CSV
Aba **Membros → Importar CSV**. Colunas aceitas (qualquer ordem, `;` ou `,`): **nome, telefone, grupo** (nome do streaming, igual ao cadastrado), e opcionais **valor, dia** (vencimento) e **obs**. O arquivo do botão *Exportar CSV* também serve. Sem valor usa o valor sugerido do grupo; sem dia, 10.
- **Ver prévia** mostra as linhas válidas e os erros com o número da linha (telefone inválido, grupo inexistente, já cadastrado, grupo cheio). Nada é gravado na prévia.
- Marque **Já estão no grupo** (padrão) para não tentar adicioná-los de novo, e **Marcar o mês atual como pago** se já pagaram este mês.
- Máximo 500 linhas e 300 KB.

### Ligar e desligar pelo painel (aba Ajustes)
Na aba **Ajustes** você liga e desliga **Desconto ao antecipar** (até 3 faixas de meses e %) e **Multa por atraso** (percentual e/ou valor fixo, e a partir de quantos dias), sem mexer no `.env`. Desligar vale na hora; para ligar, marque a caixa, confira os números e clique em **Salvar**. O que você salvar ali tem prioridade sobre o `.env`; sem nada salvo, vale o `.env`. O ajudante não vê essa aba.

### Desconto ao antecipar vários meses
Opcional. `ANTECIPAR_DESCONTO=3:5,6:10` significa 5% de desconto adiantando 3 ou mais meses e 10% com 6 ou mais. A área do cliente mostra "(X% de desconto)". Vale só para os meses futuros adiantados, não para o que já está em aberto. Se o cliente gerar o Pix e não pagar, depois de 3 dias o valor dos meses volta ao normal.

### Multa por atraso
Opcional, desligada por padrão. `MULTA_ATRASO_PERCENT=2` (0 a 2) e/ou `MULTA_ATRASO_VALOR` (valor fixo), a partir de `MULTA_APOS_DIAS=3` dias de atraso. **A multa nunca passa de 2% da mensalidade**, mesmo com valor fixo: é o limite usual da multa por atraso em relação de consumo (art. 52, § 1º, do CDC). Aplicada **uma única vez** por mensalidade, e as cobranças passam a dizer "inclui multa por atraso de R$ x". Multa e taxa de reativação **não se somam**: quem já tem uma não recebe a outra na mesma mensalidade.
**Atenção:** se o cliente já tinha um Pix aberto com o valor antigo e pagar esse Pix, o sistema avisa você ("o valor pago não bate") em vez de confirmar sozinho: confira e confirme no painel.

### Login de ajudante
Para alguém que ajuda no dia a dia sem ver o dinheiro. No `.env`: `AJUDANTE_USUARIO=` e `AJUDANTE_SENHA=` (use uma senha **diferente** da sua). Ele entra no mesmo endereço do painel.
- **Pode:** ver pagamentos e membros, confirmar pagamento, cobrar, cadastrar/editar membros, adicionar/remover do grupo, enviar convite, resolver pedidos de ajuda, lista de espera e aprovar/recusar pausas.
- **Não vê e não faz:** senhas, logins e links de convite dos streamings, custos, lucro, gráficos, grupos, WhatsApp, mensagens, textos, atividade, comunicado, backup, importar/exportar CSV.
- As ações dele aparecem na aba Atividade como **Ajudante**.
- Ele continua vendo nome e telefone dos clientes. Para tirar o acesso, apague as duas linhas do `.env` e rode `docker compose up -d`.

### Prazo extra para quem está atrasado (combinou com você)
Quando o cliente fala com você e você dá mais uns dias, use o prazo extra para o bot não atrapalhar:
- No painel: em **O que fazer agora** (itens de atraso e de remoção) clique em **Dar prazo**, ou na aba Pagamentos abra o menu **⋯** da mensalidade e escolha **Dar mais prazo para pagar**. Informe quantos dias a partir de hoje (1 a `PRAZO_MAX_DIAS`, padrão 15) e se quer avisar o cliente.
- Pelo WhatsApp (do seu número): `prazo 12 3` dá 3 dias ao pagamento 12 (sem o número de dias, são 3). O número do pagamento aparece nos avisos do bot.
- **Durante o prazo** o bot não manda cobrança de atraso nem "último aviso", não cobra multa e **não remove do grupo**. O cliente continua vendo o acesso na área dele e lá aparece "Prazo combinado: até dd/mm".
- No **último dia** do prazo o cliente recebe um lembrete com o Pix ("vence hoje").
- **Passou o dia** e não pagou: o bot remove na rotina seguinte, sem esperar novos avisos (você já combinou), e manda a mensagem de remoção com o valor para voltar.
- Para desfazer: **Mudar prazo → Tirar o prazo**. Pagou antes? É só confirmar o pagamento normalmente.
- O texto avisado ao cliente é editável na aba Textos ("Prazo extra combinado"). O ajudante não pode dar prazo; só você.

### Tela de entrada do painel
O painel agora abre uma **tela de login do próprio site** (usuário e senha, com botão Mostrar) no lugar da caixa do navegador. Depois de entrar, a sessão dura 7 dias neste navegador (cookie protegido, só enviado ao seu site) e o botão **Sair** fica no topo. Ao clicar em **Sair**, aquela sessão é invalidada no servidor: mesmo uma cópia do cookie deixa de funcionar. O usuário e a senha são os mesmos do `.env` (`PAINEL_USUARIO` e `PAINEL_SENHA`; o ajudante entra pela mesma tela). Mantém a proteção de 8 tentativas erradas = bloqueio de 15 minutos. Se você trocar a senha no `.env`, todas as sessões antigas caem sozinhas. Ferramentas e scripts que usam usuário e senha no cabeçalho continuam funcionando.

### Várias contas por grupo, valor manual e link quando não dá para adicionar
- **Contas:** no cadastro do grupo, em *Contas do grupo*, crie uma linha por streaming (ex.: Netflix, Disney+, HBO), cada uma com o login e a senha dela (até 10). O cliente em dia vê cada conta separada na área dele, com botão Copiar. Trocar a senha de qualquer conta permite avisar os clientes. Todas as senhas ficam criptografadas.
- **Valor do membro:** o campo **Você cobra de cada membro (R$/mês)** é obrigatório ao criar ou editar um grupo, e é você quem define. Ele vira o valor padrão ao cadastrar alguém (o campo do membro já vem preenchido, e dá para mudar por pessoa), ao entrar pela área do cliente, na lista de espera e na importação por CSV. O sistema não calcula mais valor sozinho para grupos com esse campo preenchido. Grupos antigos continuam como estavam até você editá-los e informar o valor.
- **Não deu para adicionar no grupo:** se o WhatsApp recusar (pessoa que só aceita convite, ou bot sem ser administrador), o sistema manda o link do grupo para a pessoa e avisa você. Depois que ela entrar, marque **Já adicionei**. O bot precisa ser administrador para gerar o link.
- **Caixas de confirmação:** a área do cliente agora usa caixas próprias, no mesmo visual do site, em vez das do navegador.

## 5.17 Saúde do negócio e termos de uso

### Saúde do negócio (Visão geral)
No fim da Visão geral (só para você, o ajudante não vê) aparecem:
- **Inadimplência (90 dias):** do que venceu nos últimos 90 dias, quanto ainda não foi pago. Comprovante em conferência conta como pago; quem escolheu um plano e ainda não pagou a primeira vez fica de fora.
- **Saídas por mês:** média dos últimos 3 meses (quem saiu ÷ clientes no começo do mês) e quanto tempo, em média, quem saiu ficou.
- **Vagas paradas:** vagas livres somadas e quanto dinheiro elas deixam de trazer por mês, pelo valor atual de cada grupo.
- **Grupos no prejuízo:** grupos com lucro previsto negativo no mês.
- **Tabela mês a mês:** clientes no começo, quem entrou, quem saiu (cancelou ou foi removido no painel), quem desistiu (escolheu pela página e não pagou) e a taxa de saída.

Na tabela **Por grupo** entrou a coluna **Situação**: *Lotado e no lucro*, *Vaga parada*, *No prejuízo* (dá lucro se lotar) ou *Prejuízo mesmo lotado* (o valor por vaga não cobre a assinatura: reveja o preço).

A data de saída passou a ser guardada nesta versão. Quem saiu antes só tem data se foi por cancelamento aprovado; os demais ficam fora da conta (o painel avisa quantos são). Os números ficam mais precisos com o passar dos meses.

### Termos de uso com aceite registrado (aba Ajustes)
1. Em **Ajustes → Termos de uso**, clique em **Carregar modelo**. O texto já vem completo e usa as regras configuradas no sistema (multa, prazo de remoção, taxa de reativação, pausa, indicação, desconto ao antecipar). Complete os campos entre colchetes (nome, CPF ou CNPJ, endereço, contatos, prazo de resposta) e **peça para alguém revisar** antes de publicar. Se mudar alguma regra no `.env` ou em Ajustes, carregue o modelo de novo e publique uma versão nova. O arquivo `TERMOS-DE-USO-rascunho.txt` mostra o texto com valores de exemplo. Depois clique em **Publicar termos**. O sistema não publica texto que ainda tenha campos como `[SEU NOME]`.
2. Daí em diante, quem cria cadastro pela área do cliente vê os termos num **pop-up** ao tocar em *Criar cadastro* e precisa marcar **Li e aceito** para concluir.
3. Quem já é cliente e ainda não aceitou vê o **pop-up** sozinho ao entrar na área do cliente. Se tocar em *Agora não*, o pop-up volta na próxima visita e um aviso fica no topo da página. O acesso e o pagamento continuam normais; o aceite só é exigido para entrar em outro grupo. Os termos também ficam no link *Termos de uso*, no rodapé.
4. Mudar o texto e publicar cria uma **versão nova** e pede novo aceite. As versões antigas e os aceites continuam guardados.

Cada aceite guarda: nome, telefone, versão, código (hash SHA-256) do texto exato aceito, data e hora, IP e navegador. O aceite feito no cadastro só **vale** depois que a pessoa confirma o número com o código do WhatsApp (até lá, qualquer um poderia ter digitado o número de outra pessoa). Para guardar como prova, use **Baixar todos (CSV)**. Membros cadastrados por você no painel não passam por essa tela: o aceite deles acontece quando entram na área do cliente.

## 6. Segurança do servidor

Depois de instalar, rode **uma vez**:

```bash
cd /opt/gestor-streaming && bash proteger.sh
```

Pode rodar de novo quando quiser. O que ele faz:

- **Firewall:** fecha tudo que não for o SSH (acesso ao servidor), o 80 e o 443 (o site). A Evolution e o banco já ficam sem acesso de fora.
- **Bloqueio de tentativas:** quem erra a senha do servidor 5 vezes seguidas fica bloqueado por 1 hora (fail2ban).
- **Atualizações automáticas** de segurança do Ubuntu (sem reiniciar sozinho; se ele pedir reinício, o relatório avisa).
- **Cabeçalhos de segurança** no site, com cadeado obrigatório.
- **Permissões:** o `.env` e a pasta `data/` ficam legíveis só pelo root.
- Mostra um **relatório** com o que está aberto para a internet. Deve aparecer só o SSH, o 80 e o 443.

O próprio painel também bloqueia por 15 minutos o endereço que errar a senha 8 vezes.

**O que você mesmo deve cuidar:**
- Use uma **senha forte e única** para o root do servidor e para o painel. É a proteção mais importante.
- Se você mesmo errar a senha do servidor 5 vezes, ficará bloqueado por 1 hora. Espere, ou entre pelo terminal do navegador no painel da Hostinger.
- O acesso por **chave SSH** (em vez de senha) é mais seguro ainda, mas não é ligado automaticamente, porque se a chave não estiver certa você perde o acesso ao servidor. Faça só se quiser e com calma.
- Nunca compartilhe o `.env`, os backups nem os comprovantes: têm telefone e dados dos seus clientes.

## 6.1 Testes automáticos

Antes de mexer nas regras de cobrança, rode os testes (precisam do Node 22.5 ou mais novo, sem instalar nada):

```bash
node --test test/*.test.js
```

Eles conferem datas e vencimentos, o Pix copia e cola, a recusa de comprovantes que não são imagem ou PDF, o teto da multa, a assinatura do Mercado Pago, o que os colegas de grupo enxergam e o calendário completo de uma cobrança (lembrete, vence hoje, atraso, último aviso, remoção com taxa e volta ao grupo depois do pagamento). Usam um banco temporário e o modo teste: nada é enviado e o banco de verdade não é tocado.

## 7. Problemas comuns

- **"Sem resposta" ou "Desconectado" na aba WhatsApp**: rode `docker compose logs evolution`. Se o celular do bot ficou muito tempo sem internet, gere o QR de novo.
- **O backup não chega no WhatsApp**: veja a aba Mensagens, onde aparece o motivo. O arquivo continua guardado em `data/backups/` e você pode baixar pelo painel.
- **O cliente diz que mandou o comprovante e nada aconteceu**: o sistema só aceita **foto** ou **PDF** (confere o conteúdo do arquivo, não só o nome). Outros arquivos são recusados e o cliente recebe um pedido para mandar a foto ou o PDF.
- **O bot envia mas não recebe comprovantes**: confira se o `WEBHOOK_TOKEN` está preenchido e clique em **Gerar QR code** de novo (isso reconfigura o recebimento).
- **Não consegue adicionar ao grupo**: o número do bot precisa ser administrador. Alguns clientes bloqueiam adição por privacidade; nesse caso o painel mostra a falha na aba Mensagens e você manda o link de convite do grupo.
- **Cliente escreve e o bot diz que não está cadastrado**: confira o telefone no cadastro (DDD + número). O sistema já ignora a diferença do 9º dígito.
- **Número banido**: coloque outro chip, gere o QR de novo na aba WhatsApp e pronto.

## Estrutura

```
src/server.js     servidor, API do painel, webhooks e agendador
src/negocio.js    regras: mensalidades, cobranças, comprovantes, grupos
src/whatsapp.js   conexão com a Evolution API (e com a API oficial, se um dia quiser)
src/util.js       datas, telefones e Pix copia e cola
src/db.js         banco SQLite
src/backup-email.js  cópia diária criptografada por e-mail
src/indicadores.js   inadimplência, saídas, vagas paradas e grupos no prejuízo
src/termos.js     termos de uso: versões e aceites
src/restaurar.js  abre os backups .gsbk (veja "Restaurar do e-mail") e testa backups (--testar)
src/monitor.js    avisos de sistema fora do ar, ping para monitor externo
src/verificar-backup.js  confere se um backup abre (integridade do banco)
test/             testes automáticos (rode: node --test test/*.test.js)
public/index.html painel
instalar.sh       instalação guiada (perguntas na tela)
proteger.sh       firewall, bloqueios e atualizações automáticas
docker-compose.yml, Dockerfile   o sistema em contêineres
data/             banco e comprovantes (faça backup)
```

### 5.18 Prévia do link no WhatsApp

Ao mandar o link da área do cliente (`https://seu-site/cliente/`) no WhatsApp, aparece uma prévia com imagem, título e descrição. A imagem fica em `public/cliente/previa.jpg` (1200×630) e o ícone em `public/cliente/icone.png`; para trocar, substitua os arquivos mantendo o nome.

- Defina `URL_PUBLICA` no `.env` com o endereço público (com `https://`). Sem ela, o site usa o endereço pelo qual foi aberto, o que funciona atrás do proxy mas é menos garantido.
- O WhatsApp guarda a prévia em cache. Se trocar a imagem e a prévia antiga continuar, mande o link com algo no fim, como `/cliente/?v=2`.
- O site precisa estar no ar com HTTPS para a prévia aparecer; em `localhost` ela não funciona.

### 5.19 WhatsApp caindo: histórico e reconexão

Na aba **WhatsApp**, o bloco **Histórico da conexão** mostra cada queda com o motivo informado pelo WhatsApp (a Evolution avisa o bot na hora). Cada queda também aparece na aba Atividade.

- Quedas comuns (internet, instabilidade): o bot tenta reabrir a sessão sozinho, no máximo a cada 5 minutos, sem precisar de QR.
- "Aberta em outro lugar": o mesmo número está conectado em outra Evolution ou servidor. Feche a outra.
- "Desconectou este aparelho" ou "recusou o acesso": precisa ler o QR de novo (e, no segundo caso, ver se o número tem alguma restrição no celular).
- `rate-overlimit` (429) nos logs da Evolution: o WhatsApp está limitando o número porque a Evolution consulta os grupos demais. O bot já configura a Evolution para ignorar mensagens de grupo (ele não as usa; adicionar, remover e link do grupo continuam funcionando). Desligue com `EVOLUTION_AJUSTAR=nao`.
- Para ver o que a Evolution registrou: `docker compose logs --tail 200 evolution`. Para ver se ela está reiniciando sozinha: `docker compose ps` (coluna STATUS) e `docker stats --no-stream` (memória).

### 5.20 Mensagens que não saíram com o WhatsApp desconectado

Se uma mensagem falha porque o WhatsApp do bot está desconectado, ela vai para a **fila de envio** e sai sozinha quando a conexão volta (o bot confere a cada minuto e logo que a Evolution avisa que reconectou), na mesma ordem.

- **Cobranças do dia** (lembrete, vence hoje, atraso, último aviso) não usam a fila: a rotina não fecha o dia enquanto o WhatsApp está fora e manda quando ele voltar. Assim ninguém recebe a mesma cobrança duas vezes.
- **Ficam de fora** o código de acesso da área do cliente (vale poucos minutos), o backup em arquivo (o do dia seguinte substitui) e a cobrança manual pelo painel (o erro aparece na hora para você decidir).
- **Comunicados**: se o WhatsApp cai no meio, o restante vai para a fila.
- Mensagens na fila há mais de 48 horas são descartadas (ajuste com `FILA_ENVIO_HORAS`, de 1 a 168). Na aba **WhatsApp** aparece quantas estão esperando, com os botões **Enviar agora** e **Descartar**.

### 5.21 Logs com tamanho limitado

Cada serviço guarda no máximo 3 arquivos de log de 10 MB (no `docker-compose.yml`), e a Evolution só registra erros e avisos. Sem isso, o log cresce até encher o disco. Para investigar quedas com mais detalhe, coloque `EVOLUTION_LOG_LEVEL=ERROR,WARN,INFO` no `.env` e rode `docker compose up -d` (volte depois para o padrão).

### 5.22 Proteção do número (ritmo de envio)

- No máximo `WA_LIMITE_HORA` mensagens por hora (padrão 80; cada cobrança são 2: texto + Pix). O que passar espera na fila de envio; as cobranças esperam o próximo lote.
- Respostas a quem escreveu para o bot e códigos de acesso não entram no limite.
- Se o WhatsApp responder `rate-overlimit`, o bot pausa todos os envios e as entradas em grupo: 15 min na primeira vez, depois 30, 60 e até 2 horas se continuar acontecendo (volta a 15 min depois de 6 horas sem problema). A aba **WhatsApp** mostra a pausa e quantas mensagens saíram na última hora.

### 5.23 Avisos quando algo para (monitoramento)

**Sem configurar nada:**
- Se o servidor ficar mais de 15 minutos desligado, quando voltar o bot te avisa no WhatsApp (e por e-mail, se o Gmail estiver configurado) quanto tempo ficou fora.
- Se o backup do dia falhar, não passar no teste ou ficar 3 dias sem cópia fora do servidor, você recebe aviso.
- Os avisos por e-mail vão para `ALERTA_EMAIL` (ou `GMAIL_USUARIO`).

**Aviso enquanto o servidor está fora (grátis, recomendado):** o bot não consegue avisar se ele mesmo caiu, então use um serviço externo.

1. Crie uma conta em healthchecks.io (plano gratuito; confira os limites atuais no site) e crie um "check" com período de 5 minutos e tolerância de 10 minutos.
2. Copie a URL de ping (começa com `https://hc-ping.com/...`) e coloque no `.env`: `MONITOR_URL=https://hc-ping.com/...`. Rode `docker compose up -d`.
3. Configure no healthchecks.io para te avisar por e-mail (ou Telegram). Se o servidor parar, o bot para de mandar o ping e você é avisado. Se o WhatsApp ficar desconectado mais de 10 minutos, o bot manda um sinal de falha e você também é avisado.

Alternativa: um monitor de site (UptimeRobot, por exemplo) apontando para `https://seu-dominio/saude` (responde 200 quando o sistema e o banco estão bem) ou `https://seu-dominio/saude/whatsapp` (responde 503 quando o WhatsApp está fora há mais de 10 minutos).

### 5.24 Teste dos backups

Todo dia, logo depois de gerar o backup, o bot abre o arquivo, roda a checagem de integridade do banco e conta membros e pagamentos. O resultado aparece em **Mensagens > Backup**, junto com a data da última cópia fora do servidor (WhatsApp ou e-mail).

Para testar um arquivo você mesmo, sem mexer em nada (por exemplo, um `.gsbk` baixado do Gmail), coloque-o na pasta `restaurar/` e rode:

```bash
docker compose run --rm -v "$PWD/restaurar:/restaurar" gestor sh -c 'node src/restaurar.js --testar /restaurar/*'
```

Cada arquivo aparece como `OK` (com quantos membros e pagamentos tem) ou `FALHOU` (com o motivo). Vale fazer isso uma vez por mês com um backup do e-mail: é a garantia de que ele abre quando você precisar.

### 5.25 Entrada e saída do grupo na hora

O bot pede à Evolution o aviso `GROUP_PARTICIPANTS_UPDATE`. Assim:

- **Entrou pelo link:** o membro vira "No grupo" na hora (antes levava até 6 horas) e o link não é mandado de novo.
- **Saiu sozinho (ou foi removido por outra pessoa):** o membro vira "Fora", você recebe um aviso no WhatsApp e o bot **não** coloca a pessoa de volta sozinho, porque a saída pode ter sido de propósito. O cadastro continua ativo e a cobrança continua. Se a pessoa desistiu, encerre o cadastro no painel. Se foi engano, use "Adicionar ao grupo".
- **Número escondido:** às vezes o WhatsApp manda um código anônimo (`@lid`) no lugar do número. Nesse caso o bot confere só quem recebeu o link e ainda consta fora, no máximo 3 pessoas por vez.

Na aba **WhatsApp** aparece quando chegou o último aviso de grupo. Se aparecer "nenhum aviso recebido ainda" mesmo depois de alguém entrar, a sua versão da Evolution não está mandando esse aviso. Nada quebra: a conferência antiga, de tempos em tempos, continua funcionando.

### 5.26 Resumo do mês

Todo dia 1º, a partir da `HORA_ENVIO`, chega no seu WhatsApp o fechamento do mês anterior, e também no e-mail, se o Gmail estiver configurado. O resumo traz:

- quanto entrou, o custo e o lucro, comparado com o mês anterior;
- quantas mensalidades foram pagas e quanto ficou em aberto;
- quem entrou e quem saiu;
- os grupos no prejuízo.

Se o servidor estiver fora no dia 1º, o resumo sai até o dia 3. Para ver o resumo a qualquer hora, use **Visão geral > Ver o resumo do mês passado**. Para desligar, coloque `RESUMO_MENSAL=nao` no `.env`.

### 5.27 Testes automáticos no GitHub

O arquivo `.github/workflows/testes.yml` faz o GitHub rodar todos os testes a cada envio de código. É grátis, inclusive em repositório privado, dentro da cota mensal. Só funciona se o projeto estiver no GitHub.

O arquivo `.gitignore` impede que o `.env` (suas senhas), a pasta `data/` (banco, backups, comprovantes e a chave das senhas) e os zips sejam enviados. **Use repositório privado**, e antes do primeiro envio confira com `git status` que nenhum desses arquivos aparece na lista.
