import type { RendererDatabase } from "@latex-renderer/database";
import { pinRenderFonts } from "../../packages/database/src/font-selection.js";

export function projectWriter(other: RendererDatabase) {
  other.raw.exec(`
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('account','alice','Test','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','account','Test','prefix','hash','v1','[]','date','test');
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
      VALUES ('project','alice','Document','date','date');
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES ('source','alice',0,printf('%064d',0),'storage','ready','date','date','expiry');
  `);
  return (id: string, font: string, saved = false) =>
    other.transaction(() => {
      other.raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,project_revision_id,source_id,queued_at)
      VALUES (?,'alice','account','key','queued','test',0,printf('%064d',0),'date','date',?,'source','date')`,
        )
        .run(id, saved ? "rev" : null);
      pinRenderFonts(
        other,
        { id, userId: "alice", fontIds: [font], engine: "lualatex" },
        saved ? { id: "rev" } : undefined,
      );
    });
}

export function saveRevision(other: RendererDatabase, font: string) {
  other.raw
    .prepare(
      `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
        VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date',?)`,
    )
    .run(font);
  other.raw.prepare("INSERT INTO revision_fonts VALUES ('rev',?)").run(font);
}
