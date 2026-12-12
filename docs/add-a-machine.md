# Adding a machine

```sh
# 1. Put your age key in place first (see secrets.md).
mkdir -p ~/.config/chezmoi
# ...copy key.txt here over a trusted channel...

# 2. Bootstrap. You'll be prompted for name/email/role.
sh -c "$(curl -fsLS get.chezmoi.io)" -- init --apply pzurek/homebase

```

Pick `role = work` on work machines, `personal` otherwise. Use the role in your
own configs (and in `.chezmoiignore`) to render different files per machine.

## Optional sync on macOS

Homebase uses the current chezmoi instance. Its source must be `home/` in a clean Git checkout on `main`.
Use your own writable `origin`. Git must work without a password prompt. Keep your normal Git signing settings.
If you use an older sync agent, stop it first. Do not run two agents on the same files.

1. Install Bun, Git, age and chezmoi. Use chezmoi 2.75 or later.
2. From the public homebase checkout, build the command. Add `~/.local/bin` to your shell path.

```sh
bun install --frozen-lockfile --ignore-scripts
mkdir -p "$HOME/.local/bin"
bun build sync/homebase.ts --compile --outfile "$HOME/.local/bin/homebase"
```

3. Review `chezmoi status`. Resolve any differences before the first sync.
4. Run `homebase sync`, then `homebase status`. The first sync records the common version of each file.
5. To enable automatic sync, run these commands from the same checkout:

```sh
agent="$HOME/Library/LaunchAgents/com.homebase.chezmoi-update.plist"
mkdir -p "$HOME/Library/LaunchAgents"
chezmoi execute-template < install/launchd/chezmoi-update.plist.tmpl > "$agent"
plutil -lint "$agent" && launchctl bootstrap "gui/$(id -u)" "$agent"
```

To stop the agent, run `launchctl bootout "gui/$(id -u)/com.homebase.chezmoi-update"`.
Remove its plist to keep it off after login. To update Homebase, repeat the build step.

## What sync changes

Edit a managed file in its app. Every ten minutes, Homebase compares the file with its last synced version and Git.
It combines independent JSON, JSONC and TOML settings. It uses Git for separate text edits and preserves comments.
It treats arrays as single values. Homebase keeps the local file and the remote revision when a merge is unsafe.
It never adds unmanaged files. Chezmoi still controls roles, templates and one-way scripts.

Homebase checks ordinary uploads with `chezmoi add --dry-run --secrets=error`. This check cannot detect every secret.
Keep credentials in [encrypted files](secrets.md). Homebase decrypts them locally and uploads only age ciphertext.
It stores revision IDs and hashes in the local Git directory. It does not store decrypted files there.

If you receive a notification, run `homebase status`. For a conflict, run `homebase resolve`.
Choose a version, enter a value, edit in Zed or decide later. For an encrypted file, the terminal hides both values.
If you delete a file or change template output, review it manually. Homebase does not propagate deletions.
If Git is offline, Homebase tries again at the next interval. It never pushes manual commits or uncommitted source edits.
