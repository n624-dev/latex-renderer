# Branch rehearsal only. These records can never satisfy transition-evidence.jq.
def digest: type == "string" and test("^[0-9a-f]{64}$");
def timer:
  .timer == "latex-renderer-ingress-completion.timer" and
  .service == "latex-renderer-ingress-completion.service" and .afterTarget == true;
($image == "debian" and $arch == "amd64" and $mode == "compact" and $baseline == "earliest") as $first |
map(.phase) == (["paused","ready","applied","ingress-helper","ingress-observer"] +
  (if $first then ["ingress-candidate","ingress-pending","ingress-online"] else [] end) +
  ["ingress-retained","ingress-expired"]) and
all(.[:3][];
  .commit == $sha and .digest == $digest and .mode == $mode and .architecture == $arch and
  (.slot | digest) and .baseline.tag == "v" + ({earliest: [1,7,4], latest: [1,7,8]}[$baseline] | join("."))) and
all(.[]; .boot | type == "string" and test("^[0-9a-f]{32}$")) and
(map(.boot) | unique | length == (if $first then 4 else 3 end)) and
(.[1:5] | map(.boot) | unique | length == 1) and
(if $first then
  .[5] as $candidate | .[6] as $pending | .[7] as $online |
  ($sha | test("^[0-9a-f]{40}$")) and ($digest | test("^sha256:[0-9a-f]{64}$")) and
  .[2].slot == $candidate.slot and .[2].boot == $candidate.boot and
  ($candidate | keys == (["phase","boot","slot","commit","digest","tls","profileRefusal","worker","pair",
                         "lock","routes","cleanup","published"] | sort) and
    .commit == $sha and .digest == $digest and .tls == "custom" and
    .profileRefusal == "runtime-unconfirmed" and .routes == true and .cleanup == true and .published == false and
    all((.worker,.pair,.lock); digest) and .worker != ("0" * 64)) and
  ($pending | keys == (["phase","boot","decision","runtime","worker","pair","lock"] | sort) and
    .decision == "seeded-commit" and .runtime == "confirmed-fixture" and
    .boot == $candidate.boot and .worker == $candidate.worker and .pair == $candidate.pair and .lock == $candidate.lock) and
  ($online | keys == (["phase","boot","pair","lock","timer","service","afterTarget","status","cleared"] | sort) and
    timer and .status == 0 and .cleared == true and .pair == $candidate.pair and .lock != $candidate.lock) and
  $online.boot == .[-2].boot and $online.lock == .[-2].lock and .[-1].lock != $candidate.lock
else .[2].boot == .[-2].boot end) and
.[1].slot == .[2].slot and .[2].policy == "complete" and .[2].render == true and .[2].data == true and
.[3].controller == "strict" and .[3].runtime == "registered" and .[-2].runtime == "confirmed-fixture" and
.[3].updateRefusal == "rollback-incompatible" and
(.[3] | .image == $image and .selected == true and .rollback == false and .candidate == true and .proc == true and .cgroup == true) and
(.[4] | .profile == "completion-copy" and .proc == true and .cgroup == true) and
(.[-1] | timer and .status == 78 and .diagnosticRefused == true) and
all(.[-2:][]; (.files | digest) and (.lock | digest)) and
.[-2].files == .[-1].files and .[-2].lock != .[-1].lock and
.[-1].stoppedRefused == true and .[-1].onlineRefused == true
