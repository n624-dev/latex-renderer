# Branch rehearsal only. These records can never satisfy transition-evidence.jq.
def digest: type == "string" and test("^[0-9a-f]{64}$");
map(.phase) == ["paused","ready","applied","ingress-helper","ingress-observer","ingress-retained","ingress-expired"] and
all(.[:3][];
  .commit == $sha and .digest == $digest and .mode == $mode and .architecture == $arch and
  (.slot | digest) and .baseline.tag == "v" + ({earliest: [1,7,4], latest: [1,7,8]}[$baseline] | join("."))) and
all(.[]; .boot | type == "string" and test("^[0-9a-f]{32}$")) and
(map(.boot) | unique | length == 3) and
(.[1:6] | map(.boot) | unique | length == 1) and
.[1].slot == .[2].slot and .[2].policy == "complete" and .[2].render == true and .[2].data == true and
.[3].controller == "strict" and .[3].runtime == "registered" and .[5].runtime == "confirmed-fixture" and
.[3].updateRefusal == "rollback-incompatible" and
(.[3] | .image == $image and .selected == true and .rollback == false and .candidate == true and .proc == true and .cgroup == true) and
(.[4] | .profile == "completion-copy" and .proc == true and .cgroup == true) and
(.[6] | .timer == "latex-renderer-ingress-completion.timer" and
 .service == "latex-renderer-ingress-completion.service" and .afterTarget == true and
 .status == 78 and .diagnosticRefused == true) and
all(.[5:][]; (.files | digest) and (.lock | digest)) and
.[5].files == .[6].files and .[5].lock != .[6].lock and
.[6].stoppedRefused == true and .[6].onlineRefused == true
