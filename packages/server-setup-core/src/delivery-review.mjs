// Both setup interfaces show only the saved reference, event labels and
// validated SMTP options. Never format arbitrary destination fields.
function channelName(channel) {
  return channel === "smtp" ? "SMTP" : "Webhook";
}

export function deliveryFeedback(channel, action, outcome, t) {
  const name = channelName(channel);
  if (action === "test") {
    const key =
      outcome === "accepted"
        ? "deliveryQueued"
        : outcome === "rejected"
          ? "deliveryTestRejected"
          : "deliveryTestUnknown";
    return t(key, { channel: name });
  }
  const title = t(action === "set" ? "applyTheseSettings" : "deliveryDisable");
  const result = t(
    outcome === "accepted"
      ? "hostDone"
      : outcome === "rejected"
        ? "operationFailed"
        : "couldNotVerify",
  );
  return name + " — " + title + " — " + result;
}

export function deliveryConfirmation(review, request, t) {
  const { action, channel, destination } = request;
  const saved = review.saved[channel];
  const current = review[channel];
  const name = channelName(channel);
  const rows = [];
  if (saved) rows.push(["ID", saved]);
  if (action === "test")
    return { question: t("deliveryTestQuestion", { channel: name }), rows };

  const disable = action === "disable";
  const selected = disable ? current : request.kinds;
  const change = disable
    ? "deliveryRemove"
    : !destination
      ? "deliveryKeep"
      : saved
        ? "deliveryReplace"
        : "deliveryNew";
  rows.push([t("delivery_to"), t(change)]);
  if (channel === "smtp" && destination) {
    const { connection, port } = destination;
    const mode =
      connection === "tls"
        ? "TLS"
        : connection === "starttls"
          ? "STARTTLS"
          : connection === "plainLoopback"
            ? t("delivery_plainLoopback")
            : undefined;
    if (!mode || !Number.isInteger(port) || port < 1 || port > 65535) return;
    rows.push(
      [t("delivery_connection"), mode],
      [t("delivery_port"), String(port)],
    );
  }
  rows.push([t("deliveryEvents"), selected.map((kind) => t(kind)).join(", ")]);
  const help = !saved
    ? undefined
    : disable || destination
      ? "deliveryClear"
      : current.some((kind) => !selected.includes(kind))
        ? "deliveryFilter"
        : "deliveryRetain";
  return {
    question: t(disable ? "deliveryDisableQuestion" : "deliveryApplyQuestion", {
      channel: name,
    }),
    rows,
    ...(help ? { help: t(help) } : {}),
  };
}
