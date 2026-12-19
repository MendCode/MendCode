# mendcode

MendCode is a coding-agent terminal: sessions that outlive the terminal, on MendCode's own engine, Claude Code, Codex or pi, with
your own logins.

```sh
npm install -g mendcode
mendcode
```

The package downloads nothing when it installs: the binary for your machine comes in one of its optional packages
(`@mendcode/cli-darwin-arm64`, `-darwin-x64`, `-linux-x64`, `-linux-arm64`, `-windows-x64`), byte for byte the signed binary of
the GitHub release with the same version. Update with `npm install -g mendcode@latest`; `npm install -g mendcode@beta` follows
the beta channel.

Documentation, other ways to install and the release signatures: https://github.com/MendCode/MendCode
