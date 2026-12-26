import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Ordinary Vitest transforms erase types. Check the actual planning expression
// without loading the workspace, Node types, or the standard library graph.
const worker = readFileSync(
  new URL("../apps/renderer-worker/src/worker.ts", import.meta.url),
  "utf8",
);
const start = worker.indexOf("      const planned = candidates.map(");
const end = worker.indexOf("      const renderReady =", start);
if (start < 0 || end <= start) throw new Error("Admission planning not found");
const planning = worker.slice(start, end);
const states = readFileSync(
  new URL("../deploy/scripts/host-resources.d.mts", import.meta.url),
  "utf8",
).match(/export type ResourceWaitReason =[^;]+;/)?.[0];
if (states === undefined) throw new Error("Admission states not found");

function diagnostics(expression: string) {
  const sources = new Map([
    [
      "globals.d.ts",
      `interface Array<T> {
         [index:number]: T;
         map<U>(callback:(value:T)=>U): U[];
         find(predicate:(value:T)=>unknown): T|undefined;
         at(index:number): T|undefined;
       }
       declare const Date: {now():number;parse(value:string):number};`,
    ],
    [
      "planning.ts",
      `${states}
       type AdmissionState = "ready" | ResourceWaitReason;
       interface Candidate {id:string;queued_at:string}
       declare const candidates: Candidate[];
       declare const hostState: AdmissionState;
       declare const storageNeed: {render:object};
       declare function assessWork(memoryBytes:number|undefined,storage:object): {state:AdmissionState}|undefined;
       declare const config: {image:string;admissionWaitTimeoutMs?:number;maximumMemoryBytes?:number};
       declare const minimumMemory: number|undefined;
       declare const database: {worker:{setAdmissionReason(blocked:boolean,time:string,id:string,message:string):void}};
       declare function planRenderMemory(db:unknown,candidate:Candidate|undefined,image:string,minimum:number|undefined,now?:number,maximum?:number): {limit:number;minimum?:number};
       declare function nowIso():string;
       declare function resourceWaitMessage(state:AdmissionState,longWait:boolean):string;
       let admissionAfter: Candidate|undefined;
       ${expression}`,
    ],
  ]);
  const options: ts.CompilerOptions = {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    noLib: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2023,
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, languageVersion) => {
    const source = sources.get(name);
    return source === undefined
      ? undefined
      : ts.createSourceFile(name, source, languageVersion, true);
  };
  host.fileExists = (name) => sources.has(name);
  host.readFile = (name) => sources.get(name);
  const program = ts.createProgram([...sources.keys()], options, host);
  return program.getSemanticDiagnostics().map((diagnostic) => ({
    code: diagnostic.code,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  }));
}

describe("Worker admission planning types", () => {
  it("preserves the admission-state union across map, find and fallback", () => {
    expect(diagnostics(planning)).toEqual([]);
  });

  it("detects the CI regression when the state is an inferred literal", () => {
    // An inferred literal type makes the map result sensitive to widening.
    const literal = planning.replace(
      /const state: AdmissionState =\s+assessWork\(plan\.minimum, storageNeed\.render\)\?\.state \?\? "ready";/,
      'const state = plan.minimum === undefined ? "ready" : "memory_low";',
    );
    expect(literal).not.toBe(planning);
    expect(diagnostics(literal)).toEqual([]);
    const widened = literal.replace(
      "return { candidate, plan, state } as const;",
      "return { candidate, plan, state };",
    );
    expect(widened).not.toBe(literal);
    const errors = diagnostics(widened);
    expect(errors.map((error) => error.code)).toEqual([2322]);
    expect(errors[0]?.message).toContain("Type 'string' is not assignable");
  });
});
