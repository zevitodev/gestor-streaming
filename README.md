# GroupStreaming

**Sistema de gestão de assinaturas compartilhadas:** controla os grupos, cobra pelo WhatsApp, recebe pelo Pix e confirma os pagamentos sozinho. Tem um painel para o administrador e uma área do cliente.

![Testes](https://github.com/zevitodev/gestor-streaming/actions/workflows/testes.yml/badge.svg)
![Node 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![Zero dependências](https://img.shields.io/badge/depend%C3%AAncias%20npm-0-blue)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

**[Ver a demonstração ao vivo](https://zevitodev.github.io/gestor-streaming/)**. Todos os dados da demonstração são fictícios.

![Visão geral do painel](docs/img/visao-geral.png)

## O problema

Quem administra grupos que dividem o custo de assinaturas passa o mês fazendo tudo à mão:
- lembrar quem paga em qual dia;
- cobrar um por um no WhatsApp;
- conferir comprovantes;
- adicionar e remover pessoas dos grupos;
- descobrir no fim do mês se teve lucro ou prejuízo.

O GroupStreaming automatiza esse ciclo inteiro. Ele está **em produção**, rodando 24 horas por dia em um VPS.

## Funcionalidades

**Cobrança automática**
- Lembrete antes do vencimento, aviso no dia e cobrança de atraso com multa limitada.
- Remoção do grupo depois do prazo e volta automática quando a pessoa paga.
- Pix copia e cola gerado no padrão EMV do Banco Central, com QR Code.
- Confirmação automática pelo Mercado Pago (webhook com verificação de assinatura, mais uma conferência periódica).

**WhatsApp (Evolution API / Baileys)**
- Bot que responde aos clientes, recebe comprovantes e avisa o administrador.
- Entrada e saída dos grupos do WhatsApp em tempo real, por webhook.
- **Fila de envio persistente:** o que falha com o WhatsApp desconectado é reenviado quando a conexão volta.
- **Proteção do número:** limite de mensagens por hora e freio progressivo (15, 30, 60 e 120 minutos) quando o WhatsApp responde `rate-overlimit`.
- Histórico de desconexões com o motivo e reconexão automática.

**Painel do administrador**
- Indicadores do mês: lucro, inadimplência em 90 dias, taxa de saída, vagas paradas e grupos no prejuízo.
- Gráfico de receita e custo, calendário de vencimentos e lista "o que fazer agora".
- Comunicados em massa, agendados por data e hora.
- Editor dos textos das mensagens.
- Registro de atividade.
- Perfil de ajudante com permissões restritas.
- Layout responsivo: no celular, as tabelas viram cartões.

**Área do cliente**
- Login sem senha, com código enviado pelo WhatsApp.
- Pagamento de vários meses com um único Pix.
- Aviso de "pagamento confirmado" em tempo real.
- Termos de uso com aceite registrado.
- Prévia do link (Open Graph) quando o endereço é compartilhado.

**Confiabilidade e segurança**
- **Backup diário verificado:** o sistema abre o arquivo, roda o `PRAGMA integrity_check` e confere a contagem de registros.
- Cópia fora do servidor por e-mail, criptografada com AES-256-GCM e chave derivada por scrypt.
- Senhas das contas guardadas no banco com AES-256-GCM.
- Monitoramento:
  - batimento a cada minuto para detectar quedas;
  - ping para o healthchecks.io;
  - alertas por WhatsApp e por e-mail.
- Logs com tamanho limitado.
- Bloqueio de força bruta no login.
- Cookies de sessão seguros e CSP restritiva na área do cliente.
- Resumo financeiro mensal enviado ao administrador todo dia 1º.

| Celular: membros | Celular: Pix | Pagamentos |
|---|---|---|
| ![](docs/img/celular-membros.png) | ![](docs/img/celular-pix.png) | ![](docs/img/pagamentos.png) |

## Decisões técnicas

- **Zero dependências npm.** O projeto usa só o que vem no Node 22: `http`, `node:sqlite`, `crypto`, `zlib` e `node:test`. Isso significa:
  - nada de `npm install`;
  - nenhuma vulnerabilidade herdada de pacotes de terceiros;
  - uma imagem Docker de poucos megabytes.
- **SQLite** com `node:sqlite`. Para um único servidor, é simples de copiar, de fazer backup e de restaurar.
- **Frontend sem framework.** HTML, CSS e JavaScript puros: o painel é uma única página, e a área do cliente monta a tela com uma pequena função `el()`, compatível com CSP estrita.
- **Infraestrutura com Docker Compose:**
  - app;
  - Evolution API;
  - Postgres;
  - Redis;
  - Caddy, com HTTPS automático.
- **Testes de integração** usam uma Evolution API falsa (um servidor HTTP local) para simular as respostas do WhatsApp, como 403 por privacidade, 409 para quem já está no grupo e 429 por excesso de mensagens.

## Arquitetura

```
Cliente (WhatsApp / navegador)
        │
   Caddy (HTTPS)
        │
  Node.js ── src/server.js        rotas, webhooks, agendador
        ├── src/negocio.js        cobrança, grupos, backup
        ├── src/whatsapp.js       Evolution API, fila e ritmo de envio
        ├── src/mercadopago.js    Pix automático
        ├── src/cliente.js        área do cliente
        └── SQLite (data/)
```

## Rodando localmente

Requer Node.js 22.5 ou mais novo. Não precisa instalar nada.

```bash
node --test test/*.test.js        # 65 testes
MODO_TESTE=sim PAINEL_SENHA=teste node src/server.js
```

Abra `http://localhost:3000`. No modo teste, as mensagens não são enviadas; elas ficam registradas na aba Mensagens.

A instalação em servidor, com Docker, está no [manual completo (LEIA-ME.md)](LEIA-ME.md).

## Autor

Desenvolvido por **SEU NOME**. [LinkedIn](https://www.linkedin.com/in/SEU-PERFIL)
