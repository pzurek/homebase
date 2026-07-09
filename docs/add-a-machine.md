# Adding a machine

```sh
# 1. Put your age key in place first (see secrets.md).
mkdir -p ~/.config/chezmoi
# ...copy key.txt here over a trusted channel...

# 2. Bootstrap. You'll be prompted for name/email/role.
sh -c "$(curl -fsLS get.chezmoi.io)" -- init --apply pzurek/homebase

# 3. Enable background sync (macOS).
cp ~/.local/share/chezmoi/install/launchd/chezmoi-update.plist \
   ~/Library/LaunchAgents/com.homebase.chezmoi-update.plist
launchctl load ~/Library/LaunchAgents/com.homebase.chezmoi-update.plist
```

Pick `role = work` on work machines, `personal` otherwise. Use the role in your
own configs (and in `.chezmoiignore`) to render different files per machine.

## Day-to-day

| Command | Does |
|---------|------|
| `chezmoi edit <file>` | edit source, then `apply` |
| `chezmoi re-add`        | pull local edits back into the repo |
| `chezmoi diff`          | preview what apply would change |
| `chezmoi update`        | git pull + apply (the agent does this for you) |
