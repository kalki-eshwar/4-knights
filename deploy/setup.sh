#!/bin/sh
# Prepares an Ubuntu server (24.04 or later) to run 4Knights: online play,
# accounts with cloud storage, and the website.
# Safe to run again: it updates what it set up before and keeps the database.
#
#   ssh you@server 'sudo sh -s -- --domain play.example.com --deploy-key "ssh-ed25519 AAAA... github"' < deploy/setup.sh
#
# It sets up:
#   - sq-server as a service with an account of its own, reachable only from
#     this machine, with its database and people's (encrypted) files in
#     /var/lib/4knights
#   - Caddy in front of it, which gets and renews the HTTPS certificate
#   - a daily copy of the database, the last seven kept
#   - the account `knights-deploy`, whose key can do one thing: hand over a
#     new build of the server (see 4knights-install below)
# The server program itself arrives with the first deployment.
set -eu

domain=""
deploy_key=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) domain="${2:?--domain needs a name}"; shift 2 ;;
    --deploy-key) deploy_key="${2:?--deploy-key needs a public key}"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "Run this as root (sudo)." >&2; exit 1; }
case "$domain" in
  ""|*[!A-Za-z0-9.-]*) echo "Give the server's name: --domain play.example.com" >&2; exit 2 ;;
esac
case "$deploy_key" in
  *"
"*) echo "The deploy key must be one line." >&2; exit 2 ;;
  ""|"ssh-ed25519 "*) ;;
  *) echo "The deploy key must be an ssh-ed25519 public key." >&2; exit 2 ;;
esac
. /etc/os-release
[ "$ID" = ubuntu ] && [ "${VERSION_ID%%.*}" -ge 24 ] || { echo "This needs Ubuntu 24.04 or later, not $PRETTY_NAME." >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -qy caddy sqlite3 curl sudo

# --- The service ---
id fourknights >/dev/null 2>&1 || useradd --system --home-dir /var/lib/4knights --no-create-home --shell /usr/sbin/nologin fourknights
install -d -m 755 /opt/4knights

cat > /etc/systemd/system/4knights.service <<'UNIT'
[Unit]
Description=4Knights server
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/4knights/sq-server

[Service]
User=fourknights
Group=fourknights
StateDirectory=4knights
StateDirectoryMode=0750
ExecStart=/opt/4knights/sq-server --bind 127.0.0.1 --port 8165 --trust-proxy --db /var/lib/4knights/online.sqlite --cloud /var/lib/4knights/cloud
Restart=always
RestartSec=2
# Finished games are saved before it stops.
TimeoutStopSec=30
LimitNOFILE=20000
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
UNIT

# --- Daily copy of the accounts, ratings and games ---
cat > /etc/systemd/system/4knights-backup.service <<'UNIT'
[Unit]
Description=Copy the 4Knights database
ConditionPathExists=/var/lib/4knights/online.sqlite

[Service]
Type=oneshot
User=fourknights
Group=fourknights
UMask=0077
ExecStart=/usr/local/sbin/4knights-backup
UNIT
cat > /etc/systemd/system/4knights-backup.timer <<'UNIT'
[Unit]
Description=Copy the 4Knights database every day

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > /usr/local/sbin/4knights-backup <<'SCRIPT'
#!/bin/sh
set -eu
dir=/var/lib/4knights/backups
mkdir -p "$dir"
file="$dir/online-$(date +%F).sqlite"
rm -f "$file.new"
sqlite3 /var/lib/4knights/online.sqlite ".timeout 10000" ".backup '$file.new'"
mv "$file.new" "$file"
ls -1 "$dir"/online-*.sqlite | sort -r | tail -n +8 | while read -r old; do rm -f "$old"; done
SCRIPT
chmod 755 /usr/local/sbin/4knights-backup

# --- Installing a new build ---
cat > /usr/local/sbin/4knights-install <<'SCRIPT'
#!/bin/sh
# Installs the server program from a .tar.gz on standard input, which holds
# sq-server-x86_64 and sq-server-aarch64. Goes back to the program before it
# when the new one does not answer.
set -eu
dir=/opt/4knights
healthy() {
  i=0
  while [ $i -lt 20 ]; do
    [ "$(curl -fsS -m 2 http://127.0.0.1:8165/health 2>/dev/null)" = ok ] && return 0
    i=$((i + 1))
    sleep 1
  done
  return 1
}
exec 9> /run/4knights-install.lock
flock -n 9 || { echo "Another installation is running." >&2; exit 1; }
trap 'rm -f "$dir/sq-server.new"' EXIT
# Only the one file, to a fixed place: an archive cannot write anywhere else.
head -c 209715200 | tar -xzO "sq-server-$(uname -m)" > "$dir/sq-server.new"
chmod 755 "$dir/sq-server.new"
# Tried as the service's own account, never as root.
runuser -u fourknights -- "$dir/sq-server.new" --help > /dev/null || { echo "The new program does not run on this server." >&2; exit 1; }
if [ -e "$dir/sq-server" ] && cmp -s "$dir/sq-server" "$dir/sq-server.new" && healthy; then
  echo "This version is already running."
  exit 0
fi
[ ! -e "$dir/sq-server" ] || cp -p "$dir/sq-server" "$dir/sq-server.previous"
mv "$dir/sq-server.new" "$dir/sq-server"
systemctl restart 4knights.service || true
if healthy; then
  echo "The new version is running."
  exit 0
fi
echo "The new version did not answer." >&2
journalctl -u 4knights.service -n 20 --no-pager >&2 || true
if [ -e "$dir/sq-server.previous" ]; then
  mv "$dir/sq-server.previous" "$dir/sq-server"
  systemctl restart 4knights.service || true
  if healthy; then echo "Went back to the version before it." >&2; else echo "The version before it does not answer either." >&2; fi
fi
exit 1
SCRIPT
chmod 755 /usr/local/sbin/4knights-install

# --- For whoever runs the server: 4knights owner NAME, 4knights invite, … ---
cat > /usr/local/bin/4knights <<'SCRIPT'
#!/bin/sh
# Written by deploy/setup.sh.
[ $# -gt 0 ] || set -- --help
exec sudo -u fourknights /opt/4knights/sq-server --db /var/lib/4knights/online.sqlite "$@"
SCRIPT
chmod 755 /usr/local/bin/4knights

# --- The account GitHub signs in with ---
id knights-deploy >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/knights-deploy --shell /bin/sh knights-deploy
echo 'knights-deploy ALL=(root) NOPASSWD: /usr/local/sbin/4knights-install ""' > /etc/sudoers.d/4knights-deploy
chmod 440 /etc/sudoers.d/4knights-deploy
visudo -cqf /etc/sudoers.d/4knights-deploy
if [ -n "$deploy_key" ]; then
  # The files belong to root, so the account cannot loosen its own limits.
  install -d -m 755 -o root -g root /var/lib/knights-deploy /var/lib/knights-deploy/.ssh
  printf 'restrict,command="sudo /usr/local/sbin/4knights-install" %s\n' "$deploy_key" > /var/lib/knights-deploy/.ssh/authorized_keys
  chmod 644 /var/lib/knights-deploy/.ssh/authorized_keys
fi

# --- HTTPS ---
if [ -e /etc/caddy/Caddyfile ] && ! grep -q '4Knights' /etc/caddy/Caddyfile; then
  cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-4knights"
fi
cat > /etc/caddy/Caddyfile <<CADDY
# 4Knights. Written by deploy/setup.sh.
$domain {
	header Strict-Transport-Security "max-age=31536000"
	request_body {
		max_size 33MB
	}
	reverse_proxy 127.0.0.1:8165
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1 || { echo "The Caddy configuration is not valid." >&2; exit 1; }

# --- Firewall: let the web in, change nothing else ---
if command -v ufw > /dev/null && ufw status | grep -q '^Status: active'; then
  ufw allow 80/tcp > /dev/null
  ufw allow 443 > /dev/null
else
  # Some hosts' Ubuntu images refuse everything but SSH with plain iptables rules.
  for tables in iptables ip6tables; do
    command -v $tables > /dev/null || continue
    $tables -S INPUT 2>/dev/null | grep -qE -- '-P INPUT DROP|-j (REJECT|DROP)' || continue
    for rule in "tcp 80" "tcp 443" "udp 443"; do
      set -- $rule
      $tables -C INPUT -p "$1" --dport "$2" -j ACCEPT 2>/dev/null || $tables -I INPUT 1 -p "$1" --dport "$2" -j ACCEPT
    done
  done
  ! command -v netfilter-persistent > /dev/null || netfilter-persistent save > /dev/null 2>&1 || true
fi

systemctl daemon-reload
systemctl enable -q 4knights.service caddy
systemctl enable -q --now 4knights-backup.timer
systemctl restart caddy
[ ! -e /opt/4knights/sq-server ] || systemctl restart 4knights.service
echo "Ready. The server program is $([ -e /opt/4knights/sq-server ] && echo installed || echo 'not here yet: run the Deploy server workflow')."
