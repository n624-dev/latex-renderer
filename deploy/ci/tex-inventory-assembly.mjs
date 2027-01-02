// Load the optional codecs only for a new, unclaimed index. A missing CI
// helper is an evidence gap, just like an unreadable receipt directory.
export function texInventoryAssembly(trustedReceiptDirectory) {
  return {
    async trustedTexAnnotations(bytes, children) {
      if (
        typeof trustedReceiptDirectory !== "string" ||
        !trustedReceiptDirectory
      )
        return;
      const { produceTexBundle } = await import("./tex-inventory-bundle.mjs");
      const { annotateNewTexIndex } =
        await import("./tex-index-annotations.mjs");
      const bundles = {};
      for (const architecture of ["amd64", "arm64"]) {
        const { manifestDigest, configDigest, receipt } =
          children[architecture];
        if (!receipt) continue;
        const result = await produceTexBundle(
          trustedReceiptDirectory,
          { architecture, manifestDigest, configDigest },
          receipt,
        );
        if (result.status === "ok") bundles[architecture] = result.bytes;
      }
      const annotated = await annotateNewTexIndex(
        bytes,
        { amd64: children.amd64.bytes, arm64: children.arm64.bytes },
        bundles,
      );
      return JSON.parse(annotated).annotations;
    },
  };
}
