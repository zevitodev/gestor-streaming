#!/usr/bin/env bash
# Instalador do GroupStreaming. Rode como root dentro da pasta do projeto:  bash instalar.sh
set -euo pipefail
cd "$(dirname "$0")"

if [ "$(id -u)" -ne 0 ]; then echo "Rode como root (use: sudo bash instalar.sh)"; exit 1; fi

pergunta() { # pergunta "texto" "padrao" -> resposta em $RESP
  local t="$1" p="${2:-}"
  if [ -n "$p" ]; then read -r -p "$t [$p]: " RESP; RESP="${RESP:-$p}"; else
    RESP=""; while [ -z "$RESP" ]; do read -r -p "$t: " RESP; done; fi
}
definir() { # definir CHAVE valor  (troca a linha no .env)
  grep -v "^$1=" .env > .env.tmp || true
  printf '%s=%s\n' "$1" "$2" >> .env.tmp && mv .env.tmp .env
}

echo "== GroupStreaming: instalação =="
AUTO=0
if [ -f respostas.env ]; then
  # Modo sem perguntas: lê tudo de respostas.env
  while IFS='=' read -r k v || [ -n "$k" ]; do
    case "$k" in DOMINIO|USUARIO|SENHA|ADMIN|PIXCHAVE|PIXNOME|PIXCIDADE) printf -v "$k" '%s' "${v%$'\r'}" ;; esac
  done < respostas.env
  AUTO=1
  DOMINIO="${DOMINIO:-vtgrupos.tech}"; USUARIO="${USUARIO:-admin}"; PIXCIDADE="${PIXCIDADE:-Sao Paulo}"
  for v in SENHA ADMIN PIXCHAVE PIXNOME; do
    if [ -z "${!v:-}" ] || [[ "${!v}" == *PREENCHA* ]]; then echo "ERRO: preencha $v no arquivo respostas.env"; exit 1; fi
  done
  [ "${#SENHA}" -ge 8 ] || { echo "ERRO: SENHA precisa ter 8 caracteres ou mais"; exit 1; }
  ADMIN="55${ADMIN#55}"
else
  pergunta "Domínio do painel" "vtgrupos.tech"; DOMINIO="$RESP"
  pergunta "Usuário do painel" "admin"; USUARIO="$RESP"
  while :; do read -r -s -p "Senha do painel (mín. 8 caracteres): " SENHA; echo
    [ "${#SENHA}" -ge 8 ] && break; echo "Muito curta."; done
  pergunta "Seu WhatsApp pessoal com DDD (só números, ex: 11999998888)" ""; ADMIN="55${RESP#55}"
  pergunta "Sua chave Pix (CPF, e-mail, telefone ou aleatória)" ""; PIXCHAVE="$RESP"
  pergunta "Nome completo que aparece no Pix" ""; PIXNOME="$RESP"
  pergunta "Cidade (sem acento)" "Sao Paulo"; PIXCIDADE="$RESP"
fi

# DNS
IP_SERVIDOR="$(curl -4 -fsS https://ifconfig.me 2>/dev/null || true)"
IP_DOMINIO="$(getent ahostsv4 "$DOMINIO" | awk '{print $1; exit}' || true)"
if [ -n "$IP_SERVIDOR" ] && [ "$IP_DOMINIO" != "$IP_SERVIDOR" ]; then
  echo
  echo "ATENÇÃO: $DOMINIO aponta para '${IP_DOMINIO:-nada}', mas este servidor é $IP_SERVIDOR."
  echo "Sem isso o cadeado (HTTPS) não é emitido. Corrija o registro A no DNS."
  if [ "$AUTO" = 0 ]; then
    read -r -p "Continuar mesmo assim? (s/N) " C; [ "${C,,}" = "s" ] || exit 1
  fi
fi

echo "== Instalando Docker e Caddy (pode levar alguns minutos) =="
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
if ! command -v caddy >/dev/null; then
  apt-get update -y
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "== Gerando configuração =="
[ -f .env ] && cp .env ".env.backup.$(date +%s)"
cp .env.exemplo .env
definir PAINEL_USUARIO "$USUARIO"
definir PAINEL_SENHA "$SENHA"
definir ADMIN_TELEFONE "$ADMIN"
definir PIX_CHAVE "$PIXCHAVE"
definir PIX_NOME "$PIXNOME"
definir PIX_CIDADE "$PIXCIDADE"
definir EVOLUTION_API_KEY "$(openssl rand -hex 32)"
definir WEBHOOK_TOKEN "$(openssl rand -hex 16)"
definir POSTGRES_SENHA "$(openssl rand -hex 16)"
chmod 600 .env

printf '%s {\n  reverse_proxy localhost:3000\n}\n' "$DOMINIO" > /etc/caddy/Caddyfile
systemctl enable --now caddy >/dev/null 2>&1 || true
systemctl reload caddy

echo "== Subindo o sistema =="
docker compose up -d --build

echo
[ "$AUTO" = 1 ] && rm -f respostas.env   # apaga a senha em texto puro do servidor
echo "Pronto! Abra https://$DOMINIO  (usuário: $USUARIO)"
echo "Depois vá na aba WhatsApp e leia o QR code com o celular do bot."
echo "Se o cadeado ainda não apareceu, espere 1 a 2 minutos e recarregue."
