import { createHash } from "node:crypto";
import { authoringTopics, type AuthoringTopic } from "./renderer-mcp.js";
// The CJS client builds resolve this module to its embedded variant.
import { readAuthoringGuideTopic } from "./authoring-guide-source.fs.js";

export { authoringTopics };
export type { AuthoringTopic };

async function loadGuide() {
  const topics = await Promise.all(
    authoringTopics.map(async (topic) => {
      const body = await readAuthoringGuideTopic(topic);
      if (Buffer.byteLength(body, "utf8") > 8192)
        throw new Error("Authoring guide topic exceeds its delivery limit");
      return [topic, body] as const;
    }),
  );
  const version = createHash("sha256")
    .update(JSON.stringify(topics))
    .digest("hex");
  return { version, topics: new Map(topics) };
}

let guide: ReturnType<typeof loadGuide> | undefined;

export async function getAuthoringGuide(topic: AuthoringTopic) {
  const current = await (guide ??= loadGuide().catch((error: unknown) => {
    guide = undefined;
    throw error;
  }));
  const body = current.topics.get(topic);
  if (body === undefined)
    throw new Error("Authoring guide topic does not exist");
  return { version: current.version, topic, body, topics: authoringTopics };
}
