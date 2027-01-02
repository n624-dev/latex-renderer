# The wrapper checks the complete guest stream before destroying this host.
def hash: type == "string" and test("^[a-f0-9]{64}$");
def timestamp: type == "string" and test("^[0-9-]{10}T[0-9:]{8}\\.[0-9]{3}Z$");
($cell == "debian-amd64-classic" or $cell == "ubuntu-arm64-compact") and
map(.phase) == (["stable-source", "stable-target"] +
  (if $cell == "ubuntu-arm64-compact" then ["stable-cloudflare"] else [] end) +
  ["stable-dpkg", "stable-backup", "stable-retirement"]) and
all(.[]; .cell == $cell) and
all(.[:2][]; (.slot | hash) and (.digest | test("^sha256:[a-f0-9]{64}$")) and .timeoutSeconds == 180) and
(.[0] | .tag == "v" + ([1,12,2] | join(".")) and .commit == "84f1bcb17285e93b6c914054f87de7f823bcaeb5") and
(.[1] | .tag == $tag and (.tag | test("^v1\\.13\\.0-rc\\.[1-9][0-9]*$")) and
  .commit == $sha and .digest == $digest and (.recoveryPoint | test("^rp-[0-9]{13}-[0-9a-f]{12}$"))) and
.[0].slot != .[1].slot and .[0].commit != $sha and .[0].digest != $digest and
($cell != "ubuntu-arm64-compact" or .[2].result == "offline-profile-admin-url-absent") and
(.[-3] | .changes == 10 and all([.initial,.burst,.followUp,.restored][]; type == "number" and . >= 0) and
  .initial < .burst and .burst < .followUp and .followUp < .restored) and
.[-2].slot == .[1].slot and
(.[-2] | .readersExited == true and (.directories | length == 4) and
  (.archive | test("^latex-renderer-[0-9T.-]+Z\\.tar\\.age$")) and
  (.verifiedAt | timestamp) and (.digest | hash) and (.sha256 | hash)) and
.[-2].archive == .[-1].archive and .[-2].verifiedAt == .[-1].verifiedAt and
.[-2].digest == .[-1].digest and .[-2].sha256 == .[-1].sha256 and
(.[-1] | (.retired_at | timestamp) and .verifiedAt <= .retired_at and
  .removed == true and .preserved == 2 and .archiveRecovered == true)
