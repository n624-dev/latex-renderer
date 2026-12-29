import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

function run(source: string) {
  execFileSync(process.execPath, ["--input-type=module", "-e", source], {
    timeout: 15_000,
    stdio: "pipe",
  });
}

const forgeSetup = `
  import assert from "node:assert/strict";
  import { createRequire } from "node:module";
  import { generateKeyPairSync, privateEncrypt, sign, verify, constants } from "node:crypto";
  const root = createRequire(process.cwd() + "/package.json");
  const acme = createRequire(root.resolve("acme-client"));
  // Resolve through the real ACME dependency, not a test-only direct copy.
  const forge = acme("node-forge");
  assert.equal(acme("node-forge/package.json").version, "1.5.0");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 1024, publicExponent: 3
  });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const key = forge.pki.publicKeyFromPem(pem);
  const message = Buffer.from("ACME dependency regression fixture");
  const digest = forge.md.sha256.create().update(message.toString()).digest().getBytes();
  const a = forge.asn1;
  const item = (type, value, constructed = false) =>
    a.create(a.Class.UNIVERSAL, type, constructed, value);
  const oid = () => item(a.Type.OID, a.oidToDer(forge.oids.sha256).getBytes());
  const nil = () => item(a.Type.NULL, "");
  const extra = () => item(a.Type.OCTETSTRING, "unconsumed garbage");
  function signature(parameters, outerExtra = []) {
    const info = item(a.Type.SEQUENCE, [
      item(a.Type.SEQUENCE, parameters, true),
      item(a.Type.OCTETSTRING, digest), ...outerExtra
    ], true);
    const der = Buffer.from(a.toDer(info).getBytes(), "binary");
    // Correct RSA/PKCS#1 padding isolates the vulnerable ASN.1 parser. A raw
    // private operation constructs malformed encodings no normal signer emits.
    const block = Buffer.concat([Buffer.from([0, 1]),
      Buffer.alloc(128 - der.length - 3, 255), Buffer.from([0]), der]);
    return privateEncrypt({ key: privateKey, padding: constants.RSA_NO_PADDING },
      block).toString("binary");
  }
`;

it("uses the upstream RSA fixes and removes every locked sprintf-js copy", () => {
  const workspace = readFileSync("pnpm-workspace.yaml", "utf8");
  const lock = readFileSync("pnpm-lock.yaml", "utf8");
  expect(workspace).toContain('"node-forge@>=1.0.0 <1.5.0": 1.5.0');
  expect(lock).toContain("node-forge@1.5.0:");
  expect(lock).not.toMatch(/node-forge@(?!1\.5\.0:)\d/);
  expect(lock).not.toMatch(/^ {2}sprintf-js@/m);
  expect(lock).not.toMatch(
    /^ {2}(?:['"]?@anthropic-ai\/mcpb@|zod@3\.|zod-to-json-schema@)/m,
  );
});

it("keeps LF patch bytes unchanged on Windows checkouts", () => {
  // Unsetting text disables conversion in both directions, so also guard
  // against committing CRLF bytes that would change pnpm's patch hashes.
  expect(readFileSync(".gitattributes", "utf8")).toMatch(
    /^patches\/\*\.patch -text whitespace=-blank-at-eol\r?$/m,
  );
  const patches = readdirSync("patches").filter((name) =>
    name.endsWith(".patch"),
  );
  expect(patches.length).toBeGreaterThan(0);
  for (const name of patches)
    expect(readFileSync(`patches/${name}`, "utf8"), name).not.toContain("\r");
});

it("rejects forged Ed25519 signatures under an identity public key through the real ACME dependency", () => {
  run(`${forgeSetup}
    const identity = Buffer.alloc(32);
    identity[0] = 1;
    const forged = Buffer.alloc(64);
    forged[0] = 1;
    for (const message of ["admin=true", "another payload"]) {
      assert.equal(forge.ed25519.verify({
        message, encoding: "utf8", signature: forged, publicKey: identity
      }), false);
    }
    const pair = forge.ed25519.generateKeyPair();
    const valid = forge.ed25519.sign({
      message: "valid payload", encoding: "utf8", privateKey: pair.privateKey
    });
    assert.equal(forge.ed25519.verify({
      message: "valid payload", encoding: "utf8", signature: valid, publicKey: pair.publicKey
    }), true);
    assert.equal(forge.ed25519.verify({
      message: "modified payload", encoding: "utf8", signature: valid, publicKey: pair.publicKey
    }), false);
  `);
});

it("rejects nested RSA DigestAlgorithm garbage, including alternate parameter forms", () => {
  run(`${forgeSetup}
    for (const parameters of [
      [oid(), nil(), extra()],
      [oid(), extra()],
      [oid(), nil(), nil()],
      [oid(), nil(), oid()],
      [oid(), item(a.Type.NULL, "garbage inside NULL")],
      [oid(), item(a.Type.SEQUENCE, [], true)]
    ]) {
      assert.throws(() => key.verify(digest, signature(parameters)), /DigestInfo/);
    }
    assert.throws(() => key.verify(digest, signature([oid(), nil()], [extra()])),
      /DigestInfo/);
  `);
});

it("preserves normal RSA signing, optional SHA parameters, digest and padding checks", () => {
  run(`${forgeSetup}
    for (const parameters of [[oid(), nil()], [oid()]]) {
      const valid = signature(parameters);
      assert.equal(key.verify(digest, valid), true);
      assert.equal(key.verify("wrong digest", valid), false);
    }
    for (const algorithm of ["sha1", "sha256", "sha384", "sha512"]) {
      const native = sign(algorithm, message, privateKey);
      const hash = forge.md[algorithm].create().update(message.toString());
      assert.equal(key.verify(hash.digest().getBytes(), native.toString("binary")), true);
      const signer = forge.pki.privateKeyFromPem(privateKey.export({
        type: "pkcs8", format: "pem"
      }));
      const signed = Buffer.from(signer.sign(
        forge.md[algorithm].create().update(message.toString())), "binary");
      assert.equal(verify(algorithm, message, publicKey, signed), true);
    }
    assert.throws(() => key.verify(digest, "\\0".repeat(128)));
    const pss = forge.pss.create({ md: forge.md.sha256.create(),
      mgf: forge.mgf.mgf1.create(forge.md.sha256.create()), saltLength: 32 });
    const signedPss = sign("sha256", message, { key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
    assert.equal(key.verify(digest, signedPss.toString("binary"), pss), true);
  `);
});

it("rejects invalid first OID arcs and preserves PEM Buffer decoding", () => {
  run(`${forgeSetup}
    for (const invalid of ["0.42.840.113549.1.1.1", "4294977127.18.840.113549.1.1.1"]) {
      assert.throws(() => a.oidToDer(invalid));
    }
    assert.deepEqual(forge.pem.decode(Buffer.from(pem)), forge.pem.decode(pem));
  `);
});

it("uses bounded glob preprocessing through all real lint consumers", () => {
  run(`
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    const root = createRequire(process.cwd() + "/package.json");
    const eslint = createRequire(root.resolve("eslint"));
    const array = createRequire(eslint.resolve("@eslint/config-array"));
    const tseslint = createRequire(root.resolve("typescript-eslint"));
    const parser = createRequire(tseslint.resolve("@typescript-eslint/parser"));
    const estree = createRequire(parser.resolve("@typescript-eslint/typescript-estree"));
    for (const consumer of [eslint, array, estree]) {
      assert.equal(consumer("minimatch/package.json").version, "11.0.10");
      const { minimatch, Minimatch } = consumer("minimatch");
      assert(minimatch("apps/web/src/page.ts", "apps/**/*.ts"));
      assert(!minimatch("apps/web/dist/page.js", "apps/**/*.ts"));
      assert(minimatch("日本語/数式.tex", "**/*.tex"));
      assert(minimatch(".config/test.ts", "**/*.ts", { dot: true }));
      assert(new Minimatch("apps/**/*.ts").match("apps/web/src", true));
      const options = { optimizationLevel: 2, braceExpandMax: 32 };
      const bounded = new Minimatch("**/../a/b/".repeat(3) + "file", options);
      assert(bounded.set.length > 1 && bounded.set.length <= 32);
      assert.throws(
        () => new Minimatch("**/../a/b/".repeat(12) + "file", options),
        { name: "RangeError", message: /too many patterns/ }
      );
    }
    const { ESLint } = root("eslint");
    const engine = new ESLint();
    assert.equal(await engine.isPathIgnored("apps/web/dist/page.ts"), true);
    const config = await engine.calculateConfigForFile("tests/dependency-security.test.ts");
    assert(config.rules["@typescript-eslint/no-floating-promises"]);
    const result = await engine.lintText("const unused = 1;", { filePath: "deploy/scripts/glob-fixture.mjs" });
    assert(result[0].messages.some(m => m.ruleId === "no-unused-vars"));
  `);
});

it("preserves js-yaml CLI compatibility without sprintf-js and treats formats as document text", () => {
  run(`
    import assert from "node:assert/strict";
    import { execFileSync } from "node:child_process";
    import { createRequire } from "node:module";
    import { dirname, join } from "node:path";
    const web = createRequire(process.cwd() + "/apps/admin-web/package.json");
    const matter = web("gray-matter");
    const matterRequire = createRequire(web.resolve("gray-matter"));
    const yamlRequire = createRequire(matterRequire.resolve("js-yaml"));
    const parser = yamlRequire("argparse/package.json");
    assert.equal(parser.version, "3.0.3");
    assert.equal(parser.dependencies?.["sprintf-js"], undefined);
    const cli = join(dirname(matterRequire.resolve("js-yaml/package.json")), "bin/js-yaml.js");
    const run = (args, input) => execFileSync(process.execPath, [cli, ...args], {
      input, encoding: "utf8", timeout: 5000, stdio: ["pipe", "pipe", "pipe"]
    });
    assert.match(run(["--help"]), /--compact/);
    assert.equal(run(["--version"]).trim(), "3.15.2");
    assert.deepEqual(JSON.parse(run([], "title: 日本語\\ncount: 2\\n")), {
      title: "日本語", count: 2
    });
    assert.match(run([], '{"title":"Example","count":2}'), /count: 2/);
    for (const flag of ["--compact", "--trace", "--to-json", "-c", "-t", "-j"]) {
      assert.deepEqual(JSON.parse(run([flag], "count: 2\\n")), { count: 2 });
    }
    assert.throws(() => run(["--compact"], "invalid: [\\n"),
      error => error.status === 1 && !/TypeError|Cannot find module/.test(error.stderr));
    for (const value of ["%.101f", "%.101e", "%.101g", "%.0g", "%.99999999999999999999f"]) {
      const source = "---\\ntitle: '" + value + "'\\n---\\nBody";
      assert.equal(matter(source).data.title, value);
      assert.equal(JSON.parse(run([], "title: '" + value + "'\\n")).title, value);
    }
  `);
});
