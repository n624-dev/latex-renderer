# Homebrew package release

The formula installs the renderer CLI, its compatibility commands, and Local
MCP. Homebrew provides the runtime through `node@24` and manages the package
files. The client keeps API keys in the user's existing configuration
directory. The formula supports Apple Silicon Macs only.

1. Validate the candidate on a native Apple Silicon runner with
   the **homebrew** workflow.
2. Publish the Stable client release. Run the **homebrew** workflow with its tag
   in `published_stable` to test the same verified ZIP that users will get.
3. Wait for [Latest promotion](../../DEPLOYMENT.md) after signed APT publication.
   Regenerate the formula for that immutable Stable tag with an authenticated GitHub CLI.

   ```sh
   node deploy/homebrew/published-formula.mjs vX.Y.Z > n624-latex.rb
   ```

   The generator checks the immutable release, expected asset URL, size,
   SHA-256, and build attestation. Manually publish the generated formula as
   `Formula/n624-latex.rb` on the default branch of the public
   `n624-dev/homebrew-tap` repository.

4. After publishing the formula, dispatch the **homebrew** workflow with the
   same tag in `published_stable` and `verify_public_tap` enabled. The workflow
   compares the public formula with the regenerated one and checks installation
   and removal on Apple Silicon. Roll out the updated downloads page and
   installation guides after this verification passes.

   To check setup manually from a fresh installation on an Apple Silicon Mac,
   run the following commands.

   ```sh
   brew install n624-dev/tap/n624-latex
   n624-latex setup
   ```

   The setup screen can configure Codex and Claude Code integrations. For a
   legacy migration, use `type -a n624-latex` to identify any old launcher
   ahead of Homebrew on PATH. Open the Homebrew client directly with
   `"$(brew --prefix)/bin/n624-latex" setup` if an older copy takes priority.
   Put the Homebrew bin directory first on PATH for subsequent commands.

   Integration setup adds Local MCP where it has yet to be configured. Existing
   registrations keep their current settings and launcher. To switch an
   existing registration to Homebrew, run `brew --prefix` and use the resulting
   absolute `bin/n624-latex` path for the `latex-renderer` server's
   `command` field in Codex or Claude Code. Set `args` to `["mcp"]`. Leave the other MCP settings as
   they are, restart the AI tool, and confirm the connection before uninstalling
   an older copy of the client.

Apple Silicon users update with `brew upgrade n624-dev/tap/n624-latex`. Intel
users with an existing Homebrew installation can follow the [client migration
guide](https://latex-render.n624.jp/en/docs/client/#migrate-intel-homebrew).

`brew uninstall n624-dev/tap/n624-latex` removes the package binaries. Users can
run `n624-latex auth logout --remove-legacy` before uninstalling to delete the
selected profile and legacy file. Remove other profiles separately. Users
who configured Local MCP can remove its registration from the corresponding AI
tool when they stop using it. Reinstalling the package restores the launcher at
the same path.
