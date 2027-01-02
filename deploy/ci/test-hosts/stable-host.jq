# The wrapper checks the complete guest stream before destroying this host.
def hash: type == "string" and test("^[a-f0-9]{64}$");
def timestamp: type == "string" and test("^[0-9-]{10}T[0-9:]{8}\\.[0-9]{3}Z$");
def positive: type == "number" and . > 0 and floor == .;
def upgrade:
($cell == "debian-amd64-classic" or $cell == "ubuntu-arm64-compact") and
map(.phase) == (["stable-source", "stable-target"] +
  (if $cell == "ubuntu-arm64-compact" then ["stable-cloudflare"] else [] end) +
  ["stable-dpkg", "stable-font-access", "stable-font-handoff", "stable-backup", "stable-retirement"]) and
all(.[]; .cell == $cell) and
all(.[:2][]; (.slot | hash) and (.digest | test("^sha256:[a-f0-9]{64}$")) and .timeoutSeconds == 180) and
(.[0] | .tag == "v" + ([1,12,2] | join(".")) and .commit == "84f1bcb17285e93b6c914054f87de7f823bcaeb5") and
(.[1] | .tag == $tag and (.tag | test("^v1\\.13\\.0-rc\\.[1-9][0-9]*$")) and
  .commit == $sha and .digest == $digest and (.recoveryPoint | test("^rp-[0-9]{13}-[0-9a-f]{12}$"))) and
.[0].slot != .[1].slot and .[0].commit != $sha and .[0].digest != $digest and
($cell != "ubuntu-arm64-compact" or .[2].result == "offline-profile-admin-url-absent") and
(.[-5] | .changes == 10 and all([.initial,.burst,.followUp,.restored][]; type == "number" and . >= 0) and
  .initial < .burst and .burst < .followUp and .followUp < .restored) and
(.[-4] | .diagnosticRequested == false and .rootless == true and .seccomp == true and .apparmor == false and .timeout == 180 and
  all([.pid,.worker,.group,.uid,.gid,.mappedUid,.mappedGid][]; positive) and
  .worker != .mappedUid and .group != .mappedGid and
  (.daemonMapping == "matched" or .daemonMapping == "unobserved") and
  (.mounts | .node.executable == true and
    all([.node,."font-inspector",."font-structure",."font-load-probe",."font-archive",."font-zip",
      ."font-debian",."source-path",."server-icon"][];
    (.mode | test("^[0-7]{4}$")) and .readable == true and .errno == null))) and
.[-4].worker == .[-3].worker and .[-3].original == .[-2].sha256 and
(.[-3] | .registered == true and .daemonMapping == "matched" and .status == 200 and .error == null and (.request | hash) and .output == .original and
  .operations.loaded == 3 and .operations.extracted == .original and
  (.operations | all([.archive,.icon,.touch][]; hash) and .icon != .touch)) and
.[-2].slot == .[1].slot and
(.[-2] | .readersExited == true and (.directories | length == 4) and
  .refresh.result == "success" and (.refresh.at | timestamp) and (.refresh.id | test("^[a-f0-9]{32}$")) and
  (.archive | test("^latex-renderer-[0-9T.-]+Z\\.tar\\.age$")) and
  (.verifiedAt | timestamp) and (.digest | hash) and (.sha256 | hash)) and
.[-2].archive == .[-1].archive and .[-2].verifiedAt == .[-1].verifiedAt and
.[-2].digest == .[-1].digest and .[-2].sha256 == .[-1].sha256 and
(.[-1] | (.retired_at | timestamp) and .verifiedAt <= .retired_at and
  .removed == true and .preserved == 2 and .archiveRecovered == true);

def added($provider; $scope):
  .scope == $scope and .source == $provider and .confirmed == ($scope == "shared") and .visibleToOther == .confirmed and
  (.fontId | test("^font_[0-9a-f]{32}$")) and (.sha256 | hash) and
  .duplicate == "FONT_CONFLICT" and .preserved == .sha256 and
  .search == "added" and .registered == $provider and .selected == true and .automaticReason == "disabled" and
  (.original | hash) and (.targetId | positive) and
  .receipt.original == .original and .receipt.output == .sha256 and
  (.receipt.request | hash) and .receipt.error == null;

def inspectedAbel($image; $worker):
  .phase == "stable-fontsource-rejected" and .cell == $cell and
  .imageId == $image and .reader == "reader-missing" and
  .scope == "shared" and .source == "fontsource" and .family == "Abel" and
  .search == "FONT_FETCH_UNSAFE" and .selected == true and .confirmed == false and
  .registered == false and (has("registrationObserved") | not) and
  .workerCodes == ["inspect-exit70","exchange","dispatch"] and
  .receipt.worker == $worker and (.receipt.request | hash) and
  .receipt.original == "2ce3140cfa5583a6a0dcef55439fd0a621026762cecdd440b9777cbd8f0fdf1d" and
  .receipt.error == "FONT_UNAVAILABLE" and (.receipt | has("output") | not);

def weekly($admin; $slot):
  .slot == $slot and .weekElapsed == false and .event.result == "success" and
  (.event.id | test("^[a-f0-9]{32}$")) and (.event.at | timestamp) and
    .provider == $admin.registered and
    (.provider != "google-fonts" or (.previousVersion == $admin.googleCommit and (.activeVersion | test("^[a-f0-9]{40}$")))) and
    .saved == true and .id == $admin.targetId and (.revision | positive) and
    .normal == true and .security == false and
    (.automaticActive == true or (.execution == "failed-preserved" and has("automaticActive") and (.automaticActive == null or .automaticActive == false))) and
    .offline.event.result == "success" and (.offline.event.id | test("^[a-f0-9]{32}$")) and
    .offline.event.id != .event.id and (.offline.event.at | timestamp) and .offline.event.at < .event.at and
    .offline.stage == "before-admission" and .offline.preserved == $admin.sha256 and
    (.offline.original == $admin.original or .offline.original == .probe.original) and
    (.offline.waitedMs | positive) and .offline.waitedMs >= 1000 and (.offline.original | hash) and
    (.offline.request | hash) and .offline.request != .probe.request and
    .previous == $admin.sha256 and (.active | hash) and
    (.previousVersion | type == "string" and length > 0) and (.activeVersion | type == "string" and length > 0) and
    ((.execution == "applied") == (.previousVersion != .activeVersion)) and
    (.probe | (.request | hash) and (.original | hash) and (.output | hash) and (.worker | positive)) and
    (if .execution == "reinspected-unchanged" then
       .operation == null and .active == .previous and .probe.output == .active and .probe.original == $admin.original
     else
       .event.id as $event |
       (.operation | test("^updop_font_" + $event + "_[A-Za-z0-9_-]{42}$")) and
       ((.execution == "applied" and .probe.output == .active) or
        (.execution == "failed-preserved" and .active == .previous and (.error | type == "string" and length > 0)))
     end);

def restored:
  .[0] as $old | .[1] as $new |
  (map(select(.phase=="stable-font-access"))[0]) as $access |
  all([$old,$new,.[-2],.[-1]][];
    (.workerPid | test("^[1-9][0-9]*$")) and (.heartbeatPolls | positive) and .workerUid == $access.worker) and
  all(.[-3:][]; .cell == $cell) and
  (.[-3] | .phase == "stable-debian-policy" and .fixture == true and .hidden == true and
    .rejected == "INVALID_REQUEST" and .preserved == true and .revision == 3) and
  (.[-2] | .phase == "stable-restart" and .tag == $new.tag and .commit == $new.commit and
    .digest == $new.digest and .slot == $new.slot and .timeoutSeconds == 180 and .publicationVerified == true and
    (.previousPid | test("^[1-9][0-9]*$")) and .workerPid != .previousPid) and
  .[-2].workerPid == ($access.pid | tostring) and
  (.[-1] | .reader == {socket:"latex-renderer-backup-control.socket",activated:true,status:true,idle:true} and
    .phase == "stable-restored" and .route == "full-recovery" and .schemaRefused == true and
    .tag == $old.tag and .commit == $old.commit and .digest == $old.digest and .timeoutSeconds == 180 and
    .slot == $new.slot and .updaterCommit == $new.commit and (.workerPid | test("^[1-9][0-9]*$")) and
    .recoveryPoint == $new.recoveryPoint and (.ciphertext | hash) and .ciphertext == $new.ciphertext and .ownerLogin == true and .render == true);

def mcp:
  (map(select(.phase=="stable-font-access"))[0].worker) as $uid |
  (.[-7:-3] | map(.phase)) == ["stable-mcp-local","stable-mcp-direct","stable-mcp-agent","stable-mcp-public"] and
  all(.[-7:-3][]; .cell == $cell) and
  all(.[-7:-4][];
    .scope=="private" and .source=="google-fonts" and (.googleCommit | test("^[a-f0-9]{40}$")) and
    (.fontId | test("^font_[0-9a-f]{32}$")) and (.original | hash) and (.sha256 | hash) and (.pdf | hash) and
    .receipt.worker==$uid and (.receipt.request | hash) and .receipt.error==null and
    .receipt.original==.original and .receipt.output==.sha256 and
    all([.disabled,.ungranted,.explicit,.revoked,.replay,.cancelled,.debianHidden,.relayUnchanged,.restored][]; .==true)) and
  (.[-7:-4] | map(.family)==["Actor","Alata","Aboreto"] and
    (map(.fontId)|unique|length)==3 and (map(.original)|unique|length)==3 and (map(.receipt.request)|unique|length)==3) and
  .[-5].original!=(map(select(.phase=="stable-font-user"))[0].original) and
  (.[-5] | all([.enrolled,.paired,.sealed,.retired,.guestRestored][]; .==true)) and
  .[-4].loopbackRejected==true;

restored and mcp and (.[:-7] |
(if .[-4].source == "google-fonts" then -1 else -2 end) as $restore |
.[$restore] as $google | del(.[$restore]) | .[-2] as $user |
.[-3] as $admin | .[1].imageId as $image |
(if $admin.source == "google-fonts" then .[-4] else null end) as $rejection |
(if $admin.source == "google-fonts" then del(.[-4]) else . end) |
.[1].slot as $slot | .[-8].worker as $worker | .[-6].refresh.id as $prior |
($google | .phase == "stable-font-google" and .cell == $cell and .relayUnchanged == true and .restored == true and
  (.adminPid | test("^[1-9][0-9]*$")) and (.restoredPid | test("^[1-9][0-9]*$")) and .adminPid != .restoredPid and
  ((.freshIndex == true and (.indexDigest | hash)) or (.freshIndex == false and .indexDigest == null))) and
($google.adminPid != .[-4].adminPid) and
($google.freshIndex == true and .[-2].search == "added") and
(.[:-4] | upgrade) and
all(.[-4:][]; .cell == $cell) and
(.[-4:] | map(.phase)) == ["stable-font-policy","stable-font-admin","stable-font-user","stable-font-weekly"] and
(.[-4] | .transport == "https-web-api" and .browser == false and .bundlesVerified == true and .githubRelay == true and
  (.adminPid | test("^[1-9][0-9]*$")) and .initialEnabled == false and .initialDenied == true and
  .adminOnlyDeniedUser == true and .admin == ["fontsource","google-fonts"] and .user == ["google-fonts"] and
  .userSharedDenied == true and .userUpdatesDenied == true and .debian == "inputs-absent-and-denied" and
  (.rejections | length == 2 and all(.[]; IN("FONT_FETCH_DENIED","INVALID_REQUEST")))) and
($image | test("^sha256:[a-f0-9]{64}$")) and
($admin | .receipt.worker == $worker and .fontsourceFailure == null and
  (if .source == "fontsource" then
    added("fontsource";"shared") and .family == "Abel" and .reader == "ok" and .imageId == $image
  else
    added("google-fonts";"shared") and .family == "Allerta" and .googleCommit == $user.googleCommit and
    ($rejection | inspectedAbel($image; $worker) and .receipt.request != $admin.receipt.request and .receipt.request != $user.receipt.request)
  end)) and
($user | added("google-fonts";"private") and .family == "Abel" and .fontId != $admin.fontId and
  .receipt.worker == $worker and .targetId != $admin.targetId and
  .original != $admin.original and .receipt.request != $admin.receipt.request and
  (.googleCommit | test("^[a-f0-9]{40}$"))) and
(.[-1] | weekly($admin; $slot) and .probe.worker == $worker and
  .personal.fontId == $user.fontId and .personal.preserved == $user.sha256 and .personal.writeDenied == true and
  .personal.automaticOperations == 0 and .personal.reason == "disabled" and
  .event.id != $prior and .offline.event.id != $prior and
  ($rejection == null or (.probe.request != $rejection.receipt.request and .offline.request != $rejection.receipt.request)) and
  .probe.request != $admin.receipt.request and .offline.request != $admin.receipt.request))
