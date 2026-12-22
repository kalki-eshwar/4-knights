# Deploying the online server

This puts online play (`sq-server`) on an Ubuntu server of your own, with
HTTPS, and lets GitHub install every new release on it. Only online play is
hosted: `sq serve`, the backend for developing in a browser, can read and write
files on its computer and must never be reachable from outside.

## What you need

- A server with **Ubuntu 24.04 or later**, on Intel/AMD or ARM.
- A **public IPv4 address** for it. IPv6 alone is not enough: GitHub's machines
  have no IPv6 by default, so they could not deploy to it, and many players have
  none either.
- A **domain name**, such as `play.example.com`.
- Ports **22, 80 and 443** (TCP) open in the hosting company's firewall. Cloud
  providers often have one outside the server, which the setup below cannot
  change.

## Once, by hand

1. **DNS.** At the company your domain is with, add an `A` record: name `play`
   (the part before your domain), value the server's IPv4 address. Add an
   `AAAA` record only if the server answers on IPv6 too.

2. **A key for GitHub**, used for nothing else. Do not use your own key.

   ```bash
   ssh-keygen -t ed25519 -N "" -C github-deploy -f deploy_key
   ```

3. **The server.** Fill in your sign-in, domain and the key's public half:

   ```bash
   ssh you@SERVER "sudo sh -s -- --domain play.example.com --deploy-key '$(cat deploy_key.pub)'" < deploy/setup.sh
   ```

   Running it again is safe; it keeps the database.

4. **GitHub.** Under *Settings > Secrets and variables > Actions*:

   | Kind | Name | Value |
   | --- | --- | --- |
   | Secret | `DEPLOY_SSH_KEY` | the whole of the file `deploy_key` |
   | Variable | `DEPLOY_HOST` | the server's IPv4 address |
   | Variable | `DEPLOY_KNOWN_HOSTS` | what `ssh-keyscan -t ed25519 SERVER` prints; compare it with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server |
   | Variable | `DEPLOY_DOMAIN` | `play.example.com` |
   | Variable | `ONLINE_SERVER` | `wss://play.example.com/ws`, so that the apps connect to it |

   Then delete `deploy_key` from your computer.

5. **Deploy.** Run *Deploy server* from the Actions page. After that every
   release does it by itself. Until `DEPLOY_HOST` is set the workflow does
   nothing.

## What a deployment does

GitHub tests and builds the server for both kinds of processor and sends them
over SSH. The server takes the one that fits, tries it, restarts the service and
waits for it to answer. If it does not within 20 seconds, the version before it
is put back and the deployment fails. **Games being played end when the server
restarts**, so release at a quiet time.

The deploy key can only hand over a new build. It gives no shell, no files and
no tunnels. The server program has an account of its own without rights to
anything but its database.

## Looking after it

```bash
systemctl status 4knights          # is it running?
journalctl -u 4knights -f          # what it says
ls -l /var/lib/4knights/backups    # daily copies, the last seven (as root)
```

The copies are on the same server; take one elsewhere now and then. To put one
back:

```bash
sudo systemctl stop 4knights
sudo rm -f /var/lib/4knights/online.sqlite-wal /var/lib/4knights/online.sqlite-shm
sudo install -o fourknights -g fourknights -m 640 /var/lib/4knights/backups/online-DATE.sqlite /var/lib/4knights/online.sqlite
sudo systemctl start 4knights
```

If the server cannot be reached: a sign-in that is *refused* means the key or
the user name is wrong; one that *times out* means a firewall or a missing route
at the hosting company.
