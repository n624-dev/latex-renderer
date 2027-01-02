# Dedicated prerequisite only. Re-emit only the checked public records.
def hash: type == "string" and test("^[a-f0-9]{64}$") and . != ("0" * 64);
def archive: type == "string" and test("^sha256:[a-f0-9]{64}$");
def prerequisites: .prerequisitesOnly == true and .published == false and .qualified == false;
def identity: {tag, commit, digest};
def run: "\(.runId)/\(.attempt)";
def transport:
  map(.unit) == ["latex-renderer-update-manager.service", "latex-renderer-update-manager.socket",
                 "latex-renderer-update-refresh.timer"] and
  all(.[]; keys == ["active","enabled","unit"] and (.active | type == "boolean") and
      (.enabled | type == "string" and test("^[a-z-]{0,32}$")));
def fields: ["phase","mode","boot","architecture","commit","digest","baseline","slot","policy","units","serving"];

$builds[0].previous as $a | $builds[0].current as $b |
.[0] as $pause | .[1] as $served |
select(
  ($builds | length == 1) and ($builds[0] | prerequisites) and
  ($arch == "amd64" or $arch == "arm64") and ($package | hash) and ($pin | archive) and
  ($transfer | test("^[1-9][0-9]*$")) and ($run | test("^[1-9][0-9]*/[1-9][0-9]*$")) and
  ($a | run | test("^[1-9][0-9]*/[1-9][0-9]*$")) and $a.runId != $b.runId and
  ($b | run) == $run and $b.tag == $tag and $b.commit == $sha and $b.digest == $digest and
  $a.commit != $sha and $a.digest != $digest and $a.tag != $tag and
  all(($a,$b); (.commit | test("^[a-f0-9]{40}$")) and (.digest | archive) and
      (.tag | test("^v1\\.13\\.0-rc\\.[1-9][0-9]*$"))) and
  map(.phase) == ["paused","serving-a"] and $pause.boot != $served.boot and $pause.slot != $served.slot and
  all(.[];
    .architecture == $arch and .mode == "classic" and .commit == $sha and .digest == $digest and
    (.boot | test("^[a-f0-9]{32}$")) and (.slot | hash) and (.units | transport) and
    .baseline == $pause.baseline and
    (.baseline | keys == ["commit","digest","tag","version"] and .tag == "v" + ([1,7,4] | join(".")) and
      .tag == "v" + .version and (.commit | test("^[a-f0-9]{40}$")) and (.digest | archive)) and
    .serving == {$run,$transfer,receipt:$pin,previous:($a | identity),current:($b | identity),
                 prerequisitesOnly:true,published:false,qualified:false}) and
  ($pause |
    keys == ((fields + ["passiveInstall","lockBusy","installedLatest","managedLatest","before","version","verifier"]) | sort) and
    .policy == "fenced" and .verifier == "regular" and .passiveInstall == true and .lockBusy == true and
    .installedLatest == "up-to-date" and .managedLatest == "unavailable" and
    .version == ($tag | ltrimstr("v") | sub("-rc"; "~rc")) and
    (.before | transport and map(.active) == [true,false,true])) and
  ($served |
    keys == ((fields + ["result","notify","render","routesVerified","recoveryVerified","listenerStopped"]) | sort) and
    .policy == "complete" and .notify == true and .render == true and .routesVerified == true and
    .recoveryVerified == true and .listenerStopped == true and (.units | map(.active) == [true,false,false])) and
  ($served.result |
    keys == (["architecture","commit","digest","slot","nativePackage","runtime","worker","oldConfig","oldRecord",
              "recovery","ciphertext","schema","prerequisitesOnly","published","qualified"] | sort) and
    prerequisites and .architecture == $arch and .commit == $a.commit and .digest == $a.digest and
    .slot == $served.slot and .nativePackage == $package and
    (.runtime | keys == ["corepack","generation","node"] and
      (.generation | test("^node-26\\.[0-9]+\\.[0-9]+-corepack-[0-9]+\\.[0-9]+\\.[0-9]+$"))) and
    all((.runtime.node,.runtime.corepack,.worker,.oldConfig,.oldRecord,.ciphertext); hash) and
    (.schema | type == "number" and . == floor and . > 0) and
    (.recovery | test("^rp-[0-9]{13}-[a-f0-9]{12}$")))
) | $pause, ($served + {previousRun: ($a | run)})
