#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' '{"phase":"preparing"}' > "$RUNNER_TEMP/transition.jsonl"
assets=$RUNNER_TEMP/transition-assets
repo=$RUNNER_TEMP/transition-repo
version=${RELEASE_TAG#v}
test "$(git rev-parse HEAD)" = "$SOURCE_COMMIT"
test "$(node -p 'require("./package.json").version')" = "$version"
test "$(dpkg --print-architecture)" = "$CI_ARCHITECTURE"
case "$GITHUB_WORKFLOW_REF" in
    */server-update-validation.yml@refs/heads/*) sums=SHA256SUMS ;;
    */server-release.yml@*) sums=VERIFIED-SHA256SUMS ;;
    *) exit 65 ;;
esac
(cd "$assets" && sha256sum --strict --check "$sums")
unzip -q "$assets/latex-renderer-client-$version.zip" -d client-dist
mkdir "$repo"
node deploy/apt/build-package.mjs "$CI_ARCHITECTURE" "$repo"
node deploy/apt/check-package.mjs "$repo"/*.deb "$RELEASE_TAG"
cp "$(command -v node)" "$assets/node24"
git archive HEAD | gzip > "$assets/checkout.tar.gz"

export GNUPGHOME
GNUPGHOME=$(mktemp -d "$RUNNER_TEMP/key.XXXXXX")
trap 'gpgconf --kill all; rm -rf "$GNUPGHOME"' EXIT
cd "$repo"
apt-ftparchive packages . > Packages
apt-ftparchive release . > "$GNUPGHOME/Release"
mv "$GNUPGHOME/Release" .
gpg --batch --passphrase '' --quick-generate-key "Disposable transition" rsa3072 sign 1d
gpg --batch --export > transition.gpg
gpg --batch --clearsign --output InRelease Release
