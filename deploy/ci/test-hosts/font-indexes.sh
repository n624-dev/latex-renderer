# Inserted in the disposable candidate installer after APT has verified and
# used the snapshot. Match native binary stanzas, never dpkg status alone.
pins=/opt/renderer/woff2-packages.tsv
proof=/opt/renderer/woff2-indexes.tsv
arch=$(dpkg --print-architecture)
lists=$(mktemp -d)
for suite in bookworm bookworm-security; do
  set -- /var/lib/apt/lists/*_"$snapshot"_dists_"$suite"_InRelease
  test "$#" = 1
  release=$1
  gpgv --keyring /usr/share/keyrings/debian-archive-keyring.gpg "$release"
  set -- "${release%_InRelease}"_main_binary-"$arch"_Packages*
  test "$#" = 1
  index=$lists/$suite
  /usr/lib/apt/apt-helper cat-file "$1" > "$index"
  digest=$(sha256sum "$index")
  digest=${digest%% *}
  grep -Eq "^ +$digest +[0-9]+ main/binary-$arch/Packages$" "$release"
  signature=$(sha256sum "$release")
  printf '%s\t%s\t%s\n' "$suite" "${signature%% *}" "$digest" >> "$proof"
done
awk -v arch="$arch" '
  NR == FNR { need[$3] = $4 " " $5; next }
  /^Package: / { package=$2; version=cpu="" }
  /^Version: / { version=$2 }
  /^Architecture: / { cpu=$2 }
  /^SHA256: / && cpu == arch && package in need && need[package] == (version " " $2) { found[package]=1 }
  END { for (p in need) if (!(p in found)) exit 1 }
' "$pins" "$lists/bookworm" "$lists/bookworm-security"
rm -rf "$lists"
