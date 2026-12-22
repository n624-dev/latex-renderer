import { setTimeout as wait } from "node:timers/promises";
import { isMainModule } from "../scripts/is-main-module.mjs";
import { compareReleaseVersions } from "../scripts/release-version.mjs";
import {
  tagCommit,
  verifyReleaseDraft,
} from "../scripts/verify-release-draft.mjs";
import {
  api,
  authorize,
  command,
  observeLatest,
  byTag,
  archiveIdentity,
  latest,
  releaseNumber,
  requireIdentity,
  restore,
  same,
  stable,
} from "./stable.mjs";

export async function publish(
  tag,
  request = api,
  verify = verifyReleaseDraft,
  preflight = authorize,
  pause = (ms) => wait(ms),
) {
  const version = stable(tag);
  const previous = latest(request);
  if (compareReleaseVersions(version, stable(previous.tag)) <= 0)
    throw new Error("Publish a newer Stable tag");
  const draft = () => {
    const item = request(
      "releases",
      "--paginate",
      "--jq",
      `.[] | select(.tag_name == "${tag}" and .draft == true)`,
    );
    if (item.draft !== true) throw new Error("Expected one Stable draft");
    const commit = tagCommit(request, tag);
    const details = archiveIdentity(item, tag, commit);
    return {
      details,
      body: item.body,
      assets: item.assets.map(({ id, name, digest }) => [id, name, digest]),
    };
  };
  const before = draft();
  if (!(await verify(tag)))
    throw new Error("Verify the final draft before publication");
  preflight();
  if (!same(latest(request), previous))
    throw new Error("Check Latest before publication");
  // Publication is final. Confirm the verified draft last.
  requireIdentity(draft(), before);
  console.log("Previous Latest", previous.tag, previous.releaseId);
  try {
    const published = request(
      "releases/" + before.details.releaseId,
      "-X",
      "PATCH",
      "-F",
      "draft=false",
      "-F",
      "prerelease=false",
      "-f",
      "make_latest=false",
    );
    if (releaseNumber(published) !== before.details.releaseId)
      throw new Error("Check Latest after publication");
    await observeLatest(request, previous, before.details, pause);
    const { details } = byTag(request, tag);
    requireIdentity(details, before.details);
    console.log(JSON.stringify(details));
  } catch (error) {
    await restore(request, previous, before.details, error, pause);
  }
}

if (isMainModule(import.meta.url))
  await command(() => publish(process.argv[2]), process.argv[2] ?? "");
