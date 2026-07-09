# homebase

The bones for your own [chezmoi](https://www.chezmoi.io/) dotfiles — **bring your own configs**.

homebase is a **framework, not a config**. It sets up the machinery that's fiddly to get
right and stays out of the way on everything personal. It has *no opinion* about which
editor, terminal, shell, or prompt you use — you add those; homebase just makes them
portable, secure, and synced.

## What you get

- **Self-configuring init** — one `chezmoi init` interviews you (name, email, machine role) and writes your per-machine config.
- **Roles** — `personal` / `work` as a first-class primitive, so one repo can render different files per machine.
- **Secrets done right** — [age](https://age-encryption.org/) encryption wired in. Secrets live as ciphertext in git and decrypt **non-interactively** on apply. No plaintext, ever.
- **Near-live sync** — a launchd agent runs `chezmoi update` on a timer, so machines stay in sync through git (history + real merges), not manual copying.
- **Real files, not symlinks** — immune to apps that clobber symlinked configs when they save.
- **CI** — validates the init template renders (for each role) and shellchecks the scripts on every push.

## What you *don't* get (on purpose)

No shell config, no editor/terminal/prompt configs, no package lists. Those are yours.
homebase ships an empty source tree with the plumbing around it.

## Install

```sh
sh -c "$(curl -fsLS get.chezmoi.io)" -- init --apply pzurek/homebase
```

You'll be asked your name, email, and machine **role** once; answers persist and are reused
on later machines.

## Add your first config

```sh
chezmoi add ~/.gitconfig             # track a plain dotfile
chezmoi add --encrypt ~/.config/foo  # track something sensitive (age-encrypted)
chezmoi edit ~/.gitconfig            # edit the source, then `chezmoi apply`
```

Gate files by role in `home/.chezmoiignore` — see the example inside it.

## Docs

- [`docs/secrets.md`](docs/secrets.md) — age setup, adding secrets
- [`docs/add-a-machine.md`](docs/add-a-machine.md) — onboarding a new machine + auto-sync

## License

MIT — see [`LICENSE`](LICENSE).
