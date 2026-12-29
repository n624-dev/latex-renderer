import {
  gatewayForwardingHeader,
  standaloneGatewayHeader,
  standaloneGatewayMarker,
} from "../../packages/shared/src/standalone-probe.mjs";

export function expectResponse(response, status, marker) {
  const { headers } = response;
  const single = (name, value) => {
    const values = headers[name.toLowerCase()];
    return value === undefined
      ? values === undefined
      : values?.length === 1 && values[0] === value;
  };
  if (
    response.status !== status ||
    headers.location ||
    headers["content-encoding"] ||
    !single(gatewayForwardingHeader, undefined) ||
    !single(standaloneGatewayHeader, marker)
  )
    throw new Error("Unexpected candidate routing evidence");
  if (status === 200 || status === 401) {
    const types = headers["content-type"];
    if (
      types?.length !== 1 ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(types[0])
    )
      throw new Error("Expected candidate JSON");
  } else if (
    !single("strict-transport-security", "max-age=63072000") ||
    !response.body.includes(`<title>${status} `)
  )
    throw new Error("Expected a local Nginx denial");
}

export async function expectDirectGateway(response, method, path, requestId) {
  expectResponse(response, 401, await standaloneGatewayMarker(method, path));
  const ids = response.headers["x-request-id"];
  if (
    ids?.length !== 1 ||
    ids[0] !== requestId ||
    response.body !==
      JSON.stringify({
        error: {
          code: "UNAUTHORIZED",
          message: "Bearer API key is required",
          requestId,
        },
      })
  )
    throw new Error("Unexpected candidate Gateway rejection");
}
