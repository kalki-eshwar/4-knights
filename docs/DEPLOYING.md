# Deploying the server

This puts `sq-server` on an Ubuntu server of your own, with HTTPS: online play,
accounts with cloud storage, and the website. GitHub installs every new release
on it. Do not host `sq serve`: that backend, for developing in a browser, can read and
write files on its computer and must never be reachable from outside.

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
over SSH. The server takes the one that fits and tries it. Then:

1. Everybody in the app is told that the server restarts in 60 minutes, with a
   countdown. When nobody is connected, it goes ahead at once instead.
2. Games that could not be finished in time no longer start.
3. At the hour, games still going end without a result, and no rating changes.
4. The database is copied (`online.sqlite.before-update`), the new version goes in
   and is started. Accounts, settings, games and files stay as they are.
5. If it does not answer, the version before it is put back, and if that one cannot
   read the database any more, the copy too. What the new one left is kept as
   `online.sqlite.after-update-…`.
6. If Ubuntu's own updates wait for a restart of the machine, it restarts.

GitHub waits for the new version and then checks that somebody can sign up. On the
server you can change your mind while it waits:

```bash
sudo 4knights restart-in 0      # now
sudo 4knights restart-in 120    # in two hours
sudo 4knights restart-off       # not at all; the version that waits is thrown away
journalctl -u 4knights-apply    # what happened
```

An update can be cut off at any point, by a crash, a power cut or a lost connection to
GitHub. It then goes on by itself, also after the machine starts again: either the new
version is put in place and answers, or the old one runs. Games being played are only in
memory, so a crash ends them without a result and no rating changes. What cannot be
repaired from the server itself is a broken disk, or a machine that does not start again:
keep a copy of a backup elsewhere (below), and *Watch server* tells you.

Versions before 0.21 cannot announce anything, so the update away from one of them
restarts at once. Run `deploy/setup.sh` again after an update of 4Knights that changes
it; running it does not interrupt games.

The deploy key can only hand over a new build. It gives no shell, no files and
no tunnels. The server program has an account of its own without rights to
anything but its database.

## Who may keep files

Anyone can make an account. Cloud storage takes an invitation. Make an account for yourself in the app, then let it invite
others:

```bash
sudo 4knights owner YOUR-NAME
```

*Settings > Account* in the app then has a list of invitations, where you make them and take them back. The same from the
server:

```bash
sudo 4knights invite Anna from the club    # prints the code
sudo 4knights invitations
sudo 4knights uninvite 3                   # its number in the list, or its code
```

Taking one back stops syncing and ends the links that person shared. Their files stay, for when you invite them again.
Whoever had files when invitations came in was invited by that. To let everyone keep files, add `--cloud-for-everyone` to
the service.

## Room and cost

Cloud storage is on the server's own disk, 10 GB for each person and 30 GB for
everybody together, and 6 GB of the disk always stay free. When that is used up,
new uploads are refused; the server never asks the hosting company for more. To
change the limits, add `--cloud-each-gb`, `--cloud-total-gb`,
`--cloud-keep-free-gb` or `--cloud-monthly-gb` to the service with
`sudo systemctl edit 4knights`.

*Watch server* runs every day on GitHub. It fails, and GitHub mails you, when the
server does not answer, its certificate is about to run out, or 70 % of the room
or of the month's traffic is used. All traffic counts, online play too; once it is
used up, downloads and the website stop until next month and games go on.

## Looking after it

```bash
systemctl status 4knights          # is it running?
journalctl -u 4knights -f          # what it says; also why somebody could not sign up
ls -l /var/lib/4knights/backups    # daily copies, the last seven (as root)
```

The copies are of the database: accounts, games and the list of files. The files
in `/var/lib/4knights/cloud` are not copied; every device that syncs has its own.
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
