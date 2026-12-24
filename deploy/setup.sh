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
#   - updates that spoil nobody's game: everybody is told an hour before (see
#     4knights-apply below)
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

had="$(cat /etc/systemd/system/4knights.service 2>/dev/null || true)"
cat > /etc/systemd/system/4knights.service <<'UNIT'
[Unit]
Description=4Knights server
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/4knights/sq-server
# Never gives up starting again after crashes.
StartLimitIntervalSec=0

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
# Takes the server program from a .tar.gz on standard input, which holds
# sq-server-x86_64 and sq-server-aarch64, and lets 4knights-apply put it in
# place: in an hour, announced to everybody, or at once when nobody is
# connected or no server runs that could announce it.
set -eu
dir=/opt/4knights
server() { runuser -u fourknights -- "$dir/sq-server" --db /var/lib/4knights/online.sqlite "$@"; }
exec 9> /run/4knights-install.lock
flock -w 300 9 || { echo "Another installation is running." >&2; exit 1; }
trap 'rm -f "$dir/sq-server.new"' EXIT
# Only the one file, to a fixed place: an archive cannot write anywhere else.
head -c 209715200 | tar -xzO "sq-server-$(uname -m)" > "$dir/sq-server.new"
chmod 755 "$dir/sq-server.new"
sync
# Tried as the service's own account, never as root.
runuser -u fourknights -- "$dir/sq-server.new" --help > /dev/null || { echo "The new program does not run on this server." >&2; exit 1; }
answers=no
[ "$(curl -fsS -m 5 http://127.0.0.1:8165/health 2>/dev/null)" != ok ] || answers=yes
if [ $answers = yes ] && [ -e "$dir/sq-server" ] && cmp -s "$dir/sq-server" "$dir/sq-server.new"; then
  echo "This version is already running."
  exit 0
fi
if [ $answers = yes ] && server --help | grep -q restart-in; then
  # One that waits already is replaced by this newer one, and its hour stays.
  mv "$dir/sq-server.new" "$dir/sq-server.next"
  server restart-in 60 --if-empty --keep-sooner || { rm -f "$dir/sq-server.next"; exit 1; }
  systemctl start --no-block 4knights-apply.service
  echo "The new version goes in then. To do it now: 4knights restart-in 0. To call it off: 4knights restart-off."
  exit 0
fi
mv "$dir/sq-server.new" "$dir/sq-server.next"
: > "$dir/apply-now"
flock -u 9
# Not from here: it has to go on when the connection to GitHub breaks.
systemctl start 4knights-apply.service || { echo "It did not work: journalctl -u 4knights-apply" >&2; exit 1; }
SCRIPT
chmod 755 /usr/local/sbin/4knights-install

cat > /usr/local/sbin/4knights-apply <<'SCRIPT'
#!/bin/sh
# Puts the program that 4knights-install left as sq-server.next in place, once
# the running server has ended its games (with the file apply-now: at once).
# Accounts, settings, games and files are not touched, and the database is
# copied first. Goes back to the program before it when the new one does not
# answer. Restarts the machine when Ubuntu's own updates wait for that.
#
# It can be cut off anywhere, by a crash or a power cut: run again (systemd
# does that, also when the machine starts) it goes on from what it finds.
#   sq-server.next  a new version that is not in place yet
#   checking        one that was put in place and has not answered yet
set -eu
dir=/opt/4knights
db=/var/lib/4knights/online.sqlite
as() { runuser -u fourknights -- "$@"; }
sql() { as sh -c 'umask 077; exec sqlite3 "$1" ".timeout 10000" "$2"' sh "$db" "$1"; }
healthy() {
  i=0
  while [ $i -lt 30 ]; do
    [ "$(curl -fsS -m 2 http://127.0.0.1:8165/health 2>/dev/null)" = ok ] && return 0
    i=$((i + 1))
    sleep 1
  done
  return 1
}
runs() {
  systemctl start 4knights.service || true
  healthy
}
# Whether the program just put in place answers; if not, back to the one before.
check() {
  if runs; then
    rm -f "$dir/checking"
    echo "The new version is running."
    return 0
  fi
  echo "The new version did not answer." >&2
  journalctl -u 4knights.service -n 20 --no-pager >&2 || true
  systemctl stop 4knights.service || true
  [ ! -e "$dir/sq-server.previous" ] || mv "$dir/sq-server.previous" "$dir/sq-server"
  if runs; then
    echo "Went back to the version before it." >&2
  elif [ -e "$db.before-update" ]; then
    # The new version may have changed the database so that the old one cannot
    # read it. What it left is kept next to it, not deleted.
    echo "The version before it does not answer either: trying it with the database from before the update." >&2
    systemctl stop 4knights.service || true
    left="$db.after-update-$(date +%F-%H%M%S)"
    # Restoring is one transaction: never half of it, and never no database.
    { sql ".backup '$left'" && sql ".restore '$db.before-update'"; } || true
    if runs; then echo "It runs with that. The other one is $left." >&2; else echo "It still does not answer." >&2; fi
  fi
  rm -f "$dir/checking"
  return 1
}
apply() {
  # Whatever can fail for want of room comes before the server is stopped.
  if [ -e "$dir/sq-server" ]; then
    cp -p "$dir/sq-server" "$dir/sq-server.old"
    mv "$dir/sq-server.old" "$dir/sq-server.previous"
  fi
  systemctl stop 4knights.service
  if [ -e "$db" ]; then
    as rm -f "$db.new-copy"
    if ! { sql ".backup '$db.new-copy'" && as mv "$db.new-copy" "$db.before-update"; }; then
      echo "The database could not be copied, so nothing was changed." >&2
      rm -f "$dir/sq-server.next"
      return 1
    fi
  fi
  : > "$dir/checking"
  # On the disk before the program is replaced, should the power go.
  sync
  mv "$dir/sq-server.next" "$dir/sq-server"
  sync
  check
}
# However this ends, the server is not left switched off.
trap 'systemctl start --no-block 4knights.service || true' EXIT
exec 9> /run/4knights-install.lock
if [ -e "$dir/checking" ]; then
  flock 9
  echo "The last update was cut off: looking whether the server answers."
  check
  flock -u 9
fi
# Again when yet another build came in meanwhile.
while [ -e "$dir/sq-server.next" ]; do
  if [ ! -e "$dir/apply-now" ] && ! as "$dir/sq-server" --db "$db" restart-wait; then
    rm -f "$dir/sq-server.next"
    exit 0
  fi
  flock 9
  rm -f "$dir/apply-now"
  apply
  flock -u 9
done
rm -f "$dir/apply-now"
trap - EXIT
if [ -e /var/run/reboot-required ]; then
  echo "Restarting the machine for Ubuntu's updates."
  systemctl reboot
fi
SCRIPT
chmod 755 /usr/local/sbin/4knights-apply
cat > /etc/systemd/system/4knights-apply.service <<'UNIT'
[Unit]
Description=Install the new 4Knights server when its games are over
# Also after a restart of the machine in the hour before, or in the middle.
After=4knights.service
ConditionPathExists=|/opt/4knights/sq-server.next
ConditionPathExists=|/opt/4knights/checking

[Service]
Type=oneshot
TimeoutStartSec=infinity
# When it was killed; an update that did not work is not tried again.
Restart=on-abnormal
RestartSec=5
ExecStart=/usr/local/sbin/4knights-apply

[Install]
WantedBy=multi-user.target
UNIT

# --- For whoever runs the server: 4knights owner NAME, 4knights invite,
# 4knights restart-in 30, … ---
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
systemctl enable -q 4knights.service 4knights-apply.service caddy
systemctl enable -q --now 4knights-backup.timer
systemctl restart caddy
# A server that runs as it should is left alone, and so are the games on it.
if [ -e /opt/4knights/sq-server ]; then
  if [ "$had" = "$(cat /etc/systemd/system/4knights.service)" ]; then systemctl start 4knights.service; else systemctl restart 4knights.service; fi
fi
echo "Ready. The server program is $([ -e /opt/4knights/sq-server ] && echo installed || echo 'not here yet: run the Deploy server workflow')."
