import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { RendererDatabase } from "@latex-renderer/database";
import { RemoteRenderService } from "../../packages/remote-mcp-core/src/index.ts";

const [storage, id, phase] = process.argv.slice(2);
const database = new RendererDatabase(`${storage}/renderer.sqlite3`);
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const publishing =
    sql === "COMMIT" &&
    this.prepare("SELECT status FROM sources WHERE id=?").get(id)?.status ===
      "ready";
  if (publishing && phase === "before") process.kill(process.pid, "SIGKILL");
  exec.call(this, sql);
  if (publishing && phase === "after") process.kill(process.pid, "SIGKILL");
};

try {
  const renders = new RemoteRenderService(
    database,
    storage,
    "test",
    "https://latex.example.test",
  );
  await renders.finalizeSourceUpload(
    { userId: "user_test", scopes: ["mcp:render"] },
    id,
  );
} finally {
  database.close();
}
