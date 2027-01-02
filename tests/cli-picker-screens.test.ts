import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { expect, it } from "vitest";
import { terminalMessages } from "../packages/server-setup-core/src/terminal-messages.mjs";
import { terminalWidth } from "../packages/server-setup-core/src/text-view.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";

// Run the same Commander entry point and readline key decoder as the CLI.
// Only transport, the terminal streams and the host operation are simulated.
const script = String.raw`
import {PassThrough} from "node:stream";
import {menuTerminal} from "./apps/cli/src/menu-terminal.ts";
import {terminalIO} from "./packages/server-setup-core/src/terminal-picker.mjs";
import {relayCommand} from "./deploy/scripts/relay-https-command.mjs";
import {reviewTerminal} from "./deploy/scripts/terminal-approval.mjs";
const action=process.argv[2];
process.stdin.isTTY=process.stdout.isTTY=true;
Object.defineProperties(process.stdout,{columns:{value:100},rows:{value:20}});
const input=Object.assign(new PassThrough(),{isTTY:true,setRawMode(raw){this.isRaw=raw;}});
const output=Object.assign(new PassThrough(),{isTTY:true,columns:100,rows:20});
output.on("data",chunk=>process.stdout.write(chunk));
const io=terminalIO(input,output);
if(action==="relay"){
 const review=reviewTerminal(input,output);
 const result=await relayCommand(["enable"],line=>io.write(line),async request=>{
  if(request.approval)throw Error("unexpected apply");
  return {action:"enable",origin:"https://renderer.example.test",createIdentity:true,units:["remote-mcp.service"],approval:"c".repeat(64)};
 },()=>{
  const pending=review();
  input.write("n\r");
  return pending;
 });
 if(result!==2||input.isRaw)throw Error("relay confirmation");
}else{
 const keys=action==="delete"?["\r","n\r"]:["\x1b[B\x03"];
 let called=false;
 globalThis.fetch=async (url,init)=>{
  if(called||String(url)!=="https://example.test/api/v1/job-tickets/list?includeAvailability=true"||(init?.method??"GET")!=="GET")process.exit(79);
  called=true;
  const items=["10:30","09:15"].map((time,i)=>{
   const createdAt="2001-12-31T"+time+":00Z";
   return {id:"job_"+(i?"b":"a").repeat(32),createdAt,updatedAt:createdAt,status:"succeeded",artifactsAvailable:true,pdfAvailable:true,documentName:i?"":process.env.LC_ALL==="ja"?"報告書.tex":"Report.tex",retryOfJobId:null,errorCode:null,outputs:["pdf"]};
  });
  return Response.json({items,hasMore:true,nextCursor:"more"});
 };
 menuTerminal.ask=move=>{
  if(!keys.length)process.exit(77);
  const pending=io.ask(move);
  input.write(keys.shift());
  return pending;
 };
 process.once("beforeExit",()=>{
  if(keys.length||!called||input.isRaw||process.exitCode!==130)process.exitCode=78;
  else process.exitCode=0;
 });
 process.argv.splice(2,1,"jobs",action);
 await import(process.argv[1]);
}
`;

it.each(["ja", "en"] as const)(
  "records the actual %s CLI screens after movement and cancellation",
  async (locale) => {
    const ja = locale === "ja";
    const w = terminalMessages(locale);
    async function capture(action: string) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          script,
          // Static imports resolve argv[1] before the eval script runs.
          "./apps/cli/src/index.ts",
          action,
        ],
        {
          cwd: new URL("..", import.meta.url),
          timeout: 30000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            LC_ALL: locale,
            LANGUAGE: "",
            N624_SETUP_LOCALE: locale,
            TZ: "UTC",
            NO_COLOR: "1",
            LATEX_RENDER_PROFILE: undefined,
            LATEX_RENDER_API_KEY: "offline",
            LATEX_RENDER_BASE_URL: "https://example.test",
            LATEX_RENDER_RENDERER_URL: undefined,
            LATEX_RENDER_GATEWAY_URL: undefined,
          },
        },
      );
      if (
        /[a-f0-9]{64}|offline|job_|approval|previewToken|planHash/i.test(
          stdout,
        ) ||
        (stdout.includes("\x1b[") &&
          stdout
            .split("\x1b[")
            .slice(1)
            .some((chunk) => /^[0-9;]*m/.test(chunk)))
      )
        throw Error("Unsafe terminal output");
      if (action === "download")
        expect(stdout.includes("\x1b[9A\x1b[J")).toBe(true);
      return stripVTControlCharacters(stdout).replaceAll("\r", "");
    }
    const download = await capture("download");
    const deletion = await capture("delete");
    const relay = await capture("relay");
    const hint = ja
      ? "↑↓で選んでEnter、または番号を入力"
      : "Use ↑↓ and Enter, or type a number";
    const title = ja
      ? "ダウンロードする文書を選んでください"
      : "Choose a document to download";
    const frames = Array.from(
      download.matchAll(new RegExp(title, "g")),
      (match) =>
        download.slice(
          match.index,
          download.indexOf(hint, match.index) + hint.length,
        ),
    );
    const first = ja
      ? "報告書.tex  2001年12月31日 10:30"
      : "Report.tex  Dec 31, 2001 10:30";
    const second = ja
      ? "無題        2001年12月31日 09:15"
      : "Untitled    Dec 31, 2001 09:15";
    const expected = [
      title,
      "",
      "> 1. " + first,
      "  2. " + second,
      "  3. " + w.next,
      "  4. " + w.manual,
      "  0. " + w.back,
      "",
      hint,
    ].join("\n");
    expect(frames.length).toBe(2);
    expect(frames[0] === expected).toBe(true);
    expect(
      frames[1] === expected.replace("> 1.", "  1.").replace("  2.", "> 2."),
    ).toBe(true);
    const confirm = deletion
      .slice(deletion.lastIndexOf(ja ? "報告書.tex（" : "Delete "))
      .split("\n")
      .slice(0, 1)
      .join("\n");
    expect(
      confirm ===
        (ja
          ? "報告書.tex（2001年12月31日 10:30）を削除しますか？ 元に戻せません。 [y/N]"
          : "Delete Report.tex (Dec 31, 2001 10:30)? This cannot be undone. [y/N]"),
    ).toBe(true);
    const { relayEnable, relayCreate, ticketServices } = setupTexts(locale);
    if (!relayEnable || !relayCreate || !ticketServices) {
      throw new Error(`Missing relay screen text for ${locale}`);
    }
    const prompt = "[y/N]";
    const plan = relay.slice(0, relay.indexOf(prompt) + prompt.length);
    const fields = [
      [w.publicAddress, "https://renderer.example.test"],
      [w.plannedAction, relayCreate],
      [ticketServices, "remote-mcp.service"],
    ] as const;
    const width = Math.max(...fields.map(([key]) => terminalWidth(key)));
    expect(
      plan ===
        [
          ja ? "HTTPS リレーを有効にしますか？" : "Turn on HTTPS relay?",
          ...fields.map(
            ([key, value]) =>
              "  " + key + " ".repeat(width - terminalWidth(key) + 2) + value,
          ),
          prompt,
        ].join("\n"),
    ).toBe(true);
    // Only exact, allow-listed screen text reaches the successful CI log.
    process.stdout.write(
      [
        "CLI_PICK_BEGIN " + locale,
        "[download]",
        frames[0],
        "[down]",
        frames[1],
        "[delete]",
        confirm,
        "[relay]",
        plan,
        "CLI_PICK_END " + locale,
        "",
      ].join("\n"),
    );
  },
  100000,
);
