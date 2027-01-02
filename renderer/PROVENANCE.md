# Renderer build provenance

The renderer image uses the dated TeX Live network snapshot
`https://texlive.info/tlnet-archive/2026/08/12/tlnet`. The Dockerfile pins the
installer SHA-512, pins the TeX Live signing-key file SHA-256, verifies the
signed checksum, and leaves the repository URL and installer digest in OCI
labels and `/opt/renderer/build-provenance.json`.

Changing the snapshot, installer digest, or signing key is a reviewed supply
chain update. A release build must still pass the representative LuaLaTeX PDF
and PNG smoke test under `deploy/security/seccomp.json`.

## WOFF2 inspection

Both Dockerfiles use the existing Bookworm and Bookworm security snapshot
`20261224T235959Z`. The [installer](install-debian-packages.sh) links a
pipe-only adapter to the Debian WOFF2 library. Review snapshot changes
alongside the [Worker receipt](../packages/database/src/font-supply-inspection.ts).
There is no runtime package acquisition.

| Component | Licence | Evidence in the image |
| --- | --- | --- |
| `woff2-reader` adapter | Apache-2.0 | `/opt/renderer/woff2-reader.pin` |
| `libwoff1` from woff2 | MIT | `/usr/share/doc/libwoff1/copyright` |
| `libbrotli1` from brotli | MIT | `/usr/share/doc/libbrotli1/copyright` |

The runtime uses Debian's C and C++ libraries. Build-only packages include
`g++`, matching `libwoff-dev` and `libbrotli-dev`. The build records their
dependency closure in `/opt/renderer/woff2-build-packages.txt`, removes it
in the same layer and compares the remaining inventory with the runtime
set. Under `/opt/renderer`, `woff2-packages.tsv` records snapshot, native
architecture, package, exact version and signed-index archive SHA-256.
`woff2-reader.cdx.json` adds the adapter hash, licences and decoder dependencies
to the evidence alongside the existing image SBOM and `debian-packages.txt`.

For each native architecture use the same profile, TeX snapshot, Debian
pins and language selections for the baseline at `aba5c286e` and candidate.
With both images already local, record uncompressed bytes and the signed
difference. Repeat for Base and Runtime. Compare their respective exported
`debian-packages.txt` files with `comm -3` under `LC_ALL=C` to identify the
exact package delta. Keep the TSV and CycloneDX evidence with the results.

```sh
docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}} {{.Size}}' "$baseline" "$candidate"
before=$(docker image inspect --format '{{.Size}}' "$baseline")
after=$(docker image inspect --format '{{.Size}}' "$candidate")
printf 'baseline_bytes=%s candidate_bytes=%s delta_bytes=%s\n' "$before" "$after" "$((after - before))"
```

### Disposable image measurements

The [branch rehearsal](../deploy/ci/test-hosts/transition.md#restricted-font-inspection)
cannot assume that the published TeX Base contains the branch decoder.
It builds two native local images through the Debian installation in
`Dockerfile.base`. In a shallow checkout the fixture removes the decoder
addition and checks the resulting prefix and installer against the two
SHA-256 values from `aba5c286e`. Both builds use the same pinned Bookworm
parent, snapshot, built-in frontend, user and working directory. If the
packaged Node links to `libatomic.so.1`, the disposable candidate explicitly
requests `libatomic1` and records its pin and notice. Check `atomic` and
`added` together when comparing the two Debian stages.

The [managed Runtime build](../deploy/scripts/build-language-runtime.sh)
inherits the selected immutable Base. The Worker mounts the packaged Node
executable alone. Its Debian package declares `libatomic1` on both amd64 and
arm64. The fingerprinted [installer](install-language-packages.sh) checks the
native package independently of language selection in the existing
`--prepare-poppler-data` step. Missing packages use the Base's signed Debian
snapshot during the build. Verify installation and the refreshed
`debian-packages.txt` against the applied image. This requires a new Runtime
build with the updated fingerprint. Published Base digests stay unchanged.

The [build check](../deploy/ci/test-hosts/font-indexes.sh) rechecks both
InRelease signatures, the uncompressed native Packages hashes and each
binary package, architecture, version and archive hash before APT cleanup.
In this disposable candidate the package TSV also covers the existing
`xz-utils` and `liblzma5` for Debian font archives. Keep both notices,
`xz.version` and `xz.sha256`. Match the executable digest to the restricted
probe and require the real XZ member check on each native architecture.
`woff2-indexes.tsv` lists suite, InRelease SHA-256 and Packages SHA-256.
The candidate includes this small receipt. Keep the package TSV, build
closure, notices, adapter licence, pin and CycloneDX supplement with both
inventories. The fixture checks the installed packages, adapter hash and
SBOM relationships and refuses removals, version changes or retained build
dependencies. `images.json` records actual Docker image IDs, sizes in bytes,
the signed size difference and added packages. These measurements exclude
TeX and language layers. Repeat the full Base and Runtime comparisons above
and review their complete SBOMs before publication.
