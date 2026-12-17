#!/usr/bin/env bash
# Proteção do servidor. Rode como root, dentro da pasta do projeto:  bash proteger.sh
# Pode rodar mais de uma vez sem problema.
set -uo pipefail
cd "$(dirname "$0")"
export DEBIAN_FRONTEND=noninteractive

if [ "$(id -u)" -ne 0 ]; then echo "Rode como root (use: sudo bash proteger.sh)"; exit 1; fi
ok()   { echo "  [ok] $*"; }
aviso(){ echo "  [atenção] $*"; }

echo "== 1/6 Atualizando o sistema =="
apt-get update -y >/dev/null 2>&1
apt-get -y -o Dpkg::Options::=--force-confold upgrade >/dev/null 2>&1 && ok "pacotes atualizados" || aviso "não consegui atualizar agora; tente de novo mais tarde"

echo "== 2/6 Atualizações de segurança automáticas =="
apt-get install -y unattended-upgrades >/dev/null 2>&1
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
ok "o servidor aplica sozinho as correções de segurança (sem reiniciar sozinho)"

echo "== 3/6 Firewall =="
apt-get install -y ufw >/dev/null 2>&1
# Descobre a porta do SSH ANTES de ligar o firewall, para você não perder o acesso
PORTAS_SSH="$(sshd -T 2>/dev/null | awk '/^port /{print $2}' | sort -u | tr '\n' ' ')"
PORTAS_SSH="$(printf '%s 22' "$PORTAS_SSH" | tr ' ' '\n' | grep -E '^[0-9]+$' | sort -u | tr '\n' ' ')"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for p in $PORTAS_SSH; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null && ok "firewall ligado: só entram SSH (${PORTAS_SSH% }), 80 e 443" || aviso "não consegui ligar o firewall"

echo "== 4/6 Bloqueio de quem tenta adivinhar a senha do servidor =="
apt-get install -y fail2ban python3-systemd >/dev/null 2>&1
PORTAS_CSV="$(echo "$PORTAS_SSH" | xargs | tr ' ' ',')"
cat > /etc/fail2ban/jail.local <<EOF
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1
bantime  = 1h
findtime = 10m
maxretry = 5
backend  = systemd

[sshd]
enabled = true
port    = ${PORTAS_CSV}
EOF
systemctl enable fail2ban >/dev/null 2>&1
systemctl restart fail2ban && ok "5 senhas erradas seguidas bloqueiam o endereço por 1 hora" || aviso "fail2ban não iniciou; veja: systemctl status fail2ban"

echo "== 5/6 Cabeçalhos de segurança no site =="
if [ -f /etc/caddy/Caddyfile ]; then
  DOMINIO="$(awk 'NF{print $1; exit}' /etc/caddy/Caddyfile)"
  if [ -n "$DOMINIO" ] && [[ "$DOMINIO" != "{" ]]; then
    cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"
    cat > /etc/caddy/Caddyfile.novo <<EOF
${DOMINIO} {
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "no-referrer"
    -Server
  }
  reverse_proxy localhost:3000
}
EOF
    if caddy validate --config /etc/caddy/Caddyfile.novo --adapter caddyfile >/dev/null 2>&1; then
      mv /etc/caddy/Caddyfile.novo /etc/caddy/Caddyfile
      systemctl reload caddy && ok "cabeçalhos aplicados em ${DOMINIO}" || aviso "não consegui recarregar o Caddy"
    else
      rm -f /etc/caddy/Caddyfile.novo
      aviso "configuração nova não passou na validação; mantive a antiga"
    fi
  else aviso "não achei o domínio no Caddyfile; pulei"; fi
else aviso "Caddyfile não encontrado; pulei"; fi

echo "== 6/6 Permissões dos arquivos =="
[ -f .env ] && chmod 600 .env && ok ".env só o root lê"
[ -d data ] && chmod 700 data && ok "pasta data/ só o root acessa"

echo
echo "================ RELATÓRIO ================"
echo "-- Firewall:"; ufw status | sed 's/^/   /'
echo "-- fail2ban (sshd):"; fail2ban-client status sshd 2>/dev/null | sed 's/^/   /' || echo "   indisponível"
echo "-- Portas abertas para a internet (deve aparecer só SSH, 80 e 443):"
ss -tlnH 2>/dev/null | awk '{print $4}' | grep -Ev '^(127\.|\[::1\]|::1)' | sed 's/^/   /' | sort -u
echo "-- Containers e portas publicadas (só o painel em 127.0.0.1 é esperado):"
docker ps --format '   {{.Names}}  {{.Ports}}' 2>/dev/null
if docker ps --format '{{.Ports}}' 2>/dev/null | grep -E '(^|, )(0\.0\.0\.0|\[::\]):' | grep -vE ':(80|443)->' >/dev/null; then
  aviso "há container com porta aberta para a internet; me mande esse relatório"
fi
echo
[ -f /var/run/reboot-required ] && echo "[atenção] O servidor pede reinício para concluir atualizações. Quando puder, rode: reboot (o sistema volta sozinho em 1 a 2 minutos)."
echo "Pronto. Antes de fechar esta janela, abra o painel no navegador e confira se continua funcionando."
