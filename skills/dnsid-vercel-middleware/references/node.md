# Node.js 24.22.1 or later (Prerequisites)

The recipe checks only the major version, so check the exact floor before step 2. Look for an installed Node that
passes it before asking the user to install one. This prints the `bin` folder and version of each that passes, and
exits 0 when it lists one and 1 when none passes; it runs as written in bash and in zsh (macOS's default shell), with
or without any version manager installed:

```sh
{ which -a node; find "$HOME/.nvm/versions/node" "$HOME/.local/share/fnm/node-versions" "$HOME/.volta/tools/image/node" \
    "$HOME/.local/share/mise/installs/node" "$HOME/.asdf/installs/nodejs" /usr/local/n/versions/node \
    /opt/homebrew/opt/node@24 /usr/local/opt/node@24 -maxdepth 4 -path '*/bin/node'; } 2>/dev/null |
while read -r n; do
  [ -x "$n" ] && "$n" -e 'const [a,b,c]=process.versions.node.split(".").map(Number); process.exit(a===24&&b*1000+c>=22001?0:1)' && echo "$(dirname "$n")  $("$n" --version)"
done | grep .
```

If the first `node` on `PATH` is listed, use it as it is. If only another folder is listed, put it in front of `PATH`
on **every** command of the task: your commands may each run in a new shell, so `nvm use` and the like don't last, and
the recipe's scripts start `node`, `npm` and `npx` themselves. Two forms:

- one command, a pipe included: `PATH="<bin folder>:$PATH" bash -o pipefail -c 'scripts/deploy.sh 2>&1 | sed …'`;
- a `for` loop, a background start (`nohup … &`) or several commands, which can't take a prefix: start the same shell
  command with `export PATH="<bin folder>:$PATH";`, then the rest.

This check, run after either form, stops loudly when the active Node is out of range instead of running under it (the
dependency loop in `own-api.md` step 6 starts with it):

```sh
node -e 'const [a,b,c]=process.versions.node.split(".").map(Number); if (!(a===24&&b*1000+c>=22001)) { console.error(`Node.js ${process.version} is active, not 24.22.1 or a later 24.x: put a passing bin folder first on PATH`); process.exit(1); }'
```

If none is listed, ask the user; with their approval they install a later 24.x with the version manager they already
use (`nvm install 24`, `fnm install 24`, `volta install node@24`, `mise install node@24`, `asdf install nodejs
<24.x.y>`), or give you the folder of a 24.x install. Never install a version manager or change shell configuration
yourself. Then take the new install's `bin` folder from its manager and use a form above:

| Manager | The `bin` folder |
|---|---|
| nvm | `bash -c '. "$NVM_DIR/nvm.sh" && dirname "$(nvm which 24)"'` |
| fnm | `fnm exec --using=24 bash -c 'dirname "$(command -v node)"'` |
| Volta | `dirname "$(volta which node)"` |
| mise | `echo "$(mise where node@24)/bin"` |
| asdf | `echo "$(asdf where nodejs <24.x.y>)/bin"` |

Run here: the search, in bash and in zsh 5.9 (it listed `/opt/node24/bin` 24.22.3 and `/usr/bin` 24.22.1, and nvm
and fnm folders in a scratch home, skipping a 22.x; it exited 0, and 1 with no passing Node); the nvm row (nvm 0.41.0,
`nvm install 24` gave 24.22.3); both `PATH` forms with `/opt/node24/bin`, and the range check under it and under a
22.x (stopped, exit 1). `npm test` then passed every test (the count is the `ℹ pass` line it prints). The other managers' commands are
their own and were not run.
