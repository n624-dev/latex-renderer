const digest = /^sha256:[a-f0-9]{64}$/;
export function verifyBuilderImage(info, proof, id) {
  if (
    proof.version !== 1 ||
    !/^[a-f0-9]{64}$/.test(proof.identity) ||
    !digest.test(proof.baseImageId) ||
    id !== proof.runtimeImageId ||
    !digest.test(proof.runtimeImageId) ||
    !digest.test(proof.configDigest) ||
    info.Id !== proof.runtimeImageId ||
    info.Config?.Labels?.["jp.n624.latex-renderer.runtime-identity"] !==
      proof.identity ||
    info.Config?.Labels?.["jp.n624.latex-renderer.base-image-id"] !==
      proof.baseImageId ||
    !proof.layers?.length ||
    JSON.stringify(info.RootFS?.Layers) !== JSON.stringify(proof.layers)
  )
    throw new Error("Runtime differs from the manager build");
}

export function activeRuntimeBuilder(current) {
  const proof = current?.runtimeBuildProof;
  if (proof?.builder === "manager")
    return proof.version === 1 &&
      proof.runtimeImageId === current.runtimeImageId &&
      proof.baseImageId === current.baseImageId &&
      proof.baseDigest === current.baseDigest &&
      proof.identity === current.runtimeIdentity &&
      digest.test(proof.configDigest) &&
      proof.layers?.length
      ? "manager"
      : "unknown";
  return proof?.version === 1 || current?.runtimeSource === "local-build"
    ? "worker"
    : "unknown";
}
