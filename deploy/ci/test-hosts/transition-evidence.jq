# The job must complete all five checks on one host and one candidate.
def unit($suffix): .units[] | select(.unit == ("latex-renderer-" + $suffix));
map(.phase) == ["paused", "ready", "applied", "restored", "recovered"] and
all(.[];
  .commit == $sha and .digest == $digest and .mode == $mode and .architecture == $arch and
  (.boot | test("^[0-9a-f]{32}$")) and
  (.slot | test("^[0-9a-f]{64}$")) and
  .baseline.tag == "v" + ({earliest: [1, 7, 4], latest: [1, 7, 8]}[$baseline] | join("."))) and
(map(.boot) | unique | length == 3) and
.[1].boot == .[2].boot and .[2].boot == .[3].boot and
(.[0] | .policy == "fenced" and .passiveInstall and .lockBusy and .installedLatest == "up-to-date" and .managedLatest == "unavailable") and
.[0].before == .[1].units and .[0].slot != .[1].slot and
(.[1:] | map(.slot) | unique | length == 1) and
all(.[1:][];
  .policy == "complete" and
  ([unit("update-manager.socket") | .active] == [($mode == "compact")]) and
  ([unit("update-manager.service") | .active] == [true])) and
(.[1] | .notify and .restoredUnits) and
(.[2] | .data and .render) and
(.[3] | (.route == "application" or .route == "full-recovery") and .verifiedRecovery and .advisory and .backup) and
(.[4] | .recovery and .notify and .render)
