# Secrets

This repo commits **no plaintext secrets**. You encrypt your own with [age](https://age-encryption.org/); only ciphertext (`*.age`) ever lands in git.

## One-time setup per person

```sh
# 1. Generate your key (keep the private key OFF git and OFF cloud sync).
age-keygen -o ~/.config/chezmoi/key.txt
#    -> prints your PUBLIC key: age1....

# 2. Put the public key in your generated config (chezmoi.toml -> [age].recipient).
#    Safe to commit. The private key at ~/.config/chezmoi/key.txt is NOT committed.
```

Why a key file and not a passphrase? A key file decrypts **non-interactively**, so the
background `chezmoi update` agent can apply without prompting. A passphrase would
break unattended sync.

## Adding a secret

Put your secrets in a file and add it encrypted:

```sh
chezmoi add --encrypt ~/.config/secrets.env
```

chezmoi stores it as `encrypted_private_secrets.env.age` in the source repo. On
`apply`, it decrypts to `~/.config/secrets.env` (chmod 600) — source it from your
shell's rc file (e.g. `[ -f ~/.config/secrets.env ] && source ~/.config/secrets.env`).

## New machine

Copy `~/.config/chezmoi/key.txt` to the new machine over a trusted channel
(AirDrop, USB, `scp`) **before** running `chezmoi apply`. That single key file is
the only thing that can't be re-derived from git.

## Security posture

- Private key: local only, `chmod 600`, never synced, never committed.
- Secrets in repo: age ciphertext — safe even in a **public** fork.
- Plaintext on disk: only the decrypted `secrets.env` in `~`, same as any dotfile.
