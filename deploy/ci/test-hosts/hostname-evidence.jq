# A single sealed validation build, two sign-in policies and two mandatory
# rollback cases. Never accept a truncated or combined set of artifacts.
def hash: type == "string" and test("^[a-f0-9]{64}$");
def fields: ["phase","origin","generation","commit","tag","digest","package","boot","slot","image",
             "mode","architecture","run","leaf","policy","configuration","scope","methods","admin",
             "callback","revoked"];
def before: "https://before.renderer.test:8443";
def after: "https://after.renderer.test:8443";
. as $records |
map(.phase) == ["paused","ready","applied","hostname-change","hostname-return",
                "dual-wrong-owner","dual-expired","dual-change","dual-return"] and
($sha | test("^[0-9a-f]{40}$")) and ($digest | test("^sha256:[0-9a-f]{64}$")) and
($package | hash) and ($run | test("^[1-9][0-9]*/[1-9][0-9]*$")) and
all(.[]; .commit == $sha and .digest == $digest and .mode == $mode and .architecture == $arch and
    (.boot | type == "string" and test("^[a-f0-9]{32}$")) and (.slot | hash)) and
all(.[:3][]; .baseline.tag == "v" + ({earliest: [1,7,4], latest: [1,7,8]}[$baseline] | join("."))) and
.[0].boot != .[1].boot and .[0].slot != .[1].slot and
.[0].policy == "fenced" and .[0].passiveInstall == true and .[0].lockBusy == true and
.[1].policy == "complete" and .[1].notify == true and .[1].restoredUnits == true and
.[2].policy == "complete" and .[2].render == true and .[2].data == true and
all(.[1:][]; .boot == $records[2].boot and .slot == $records[2].slot) and
all(.[3:][]; .tag == $tag and .run == $run and .image == $image and .package == $package and
    .admin == 200 and .scope == "lan" and .revoked == true and
    all((.policy,.leaf,.generation,.configuration); hash)) and
(.[3:] | map(.leaf) | unique | length == 1) and
(.[3:] | map(.generation) | unique | length == 6) and
all(.[3:5][]; .methods == ["password"] and .callback == null and .policy == $records[3].policy) and
.[3].policy != .[5].policy and
all(.[5:][]; .methods == ["password","oidc"] and .policy == $records[5].policy and
    .callback == ((if .phase == "dual-return" then before else after end) + "/auth/oidc/callback")) and
all(.[5:7][]; keys == ((fields + ["rolledBack"]) | sort) and .rolledBack == true and .origin == before and
    .configuration == $records[5].configuration) and
((.[3:5] + .[7:]) |
  map(.origin) == [after,before,after,before] and
  all(.[]; keys == ((fields + ["confirmationMs","authorized","denied","job","source","output"]) | sort) and
      (.confirmationMs | type == "number" and . == floor and . >= 0 and . < 300000) and
      .authorized == "create_render" and .denied == "INSUFFICIENT_SCOPE" and
      (.job | type == "string" and test("^job_[a-f0-9]{32}$")) and
      all((.source,.output); hash)) and
  (map(.job) | unique | length == 4) and (map(.source) | unique | length == 4) and
  (map(.output) | unique | length == 4) and (map(.configuration) | unique | length == 4))
