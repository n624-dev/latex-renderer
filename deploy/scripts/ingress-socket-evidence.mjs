import { constants } from "node:fs";
import { endianness } from "node:os";
import { addressValue } from "../../packages/server-setup-core/src/ingress-review.mjs";

// Linux lists listening sockets first. Cap the scan even on a busy host.
// A socket in this network namespace alone proves nothing about its owner.
/** @param {number} [peerPort] */
export function socketInode(io, { host, port, uniqueListener }, uid, peerPort) {
  const { family, value } = addressValue(host);
  const ipv6 = family === 6;
  const bytes = Buffer.from(
    value.toString(16).padStart(ipv6 ? 32 : 8, "0"),
    "hex",
  );
  if (endianness() === "LE") bytes.swap32();
  const address = bytes.toString("hex").toUpperCase();
  const endpoint = (number) =>
    address + ":" + number.toString(16).toUpperCase().padStart(4, "0");
  const local = endpoint(port);
  const remote = peerPort === undefined ? null : endpoint(peerPort);
  const fd = io.openSync(
    ipv6 ? "/proc/net/tcp6" : "/proc/net/tcp",
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const bytes = Buffer.alloc(256 * 1024);
    let length = 0;
    while (length < bytes.length) {
      const n = io.readSync(fd, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    let listener = null;
    for (const line of bytes
      .toString("ascii", 0, length)
      .split("\n")
      .slice(1, -1)) {
      const fields = line.trim().split(/\s+/);
      if (
        uniqueListener &&
        remote === null &&
        (fields.length < 10 || !/^[0-9A-F]{2}$/.test(fields[3]))
      )
        return null;
      if (remote === null && fields[3] !== "0A") return listener;
      if (uniqueListener && remote === null && fields[1] === local) {
        if (
          listener ||
          fields[7] !== String(uid) ||
          !/^[1-9]\d*$/.test(fields[9])
        )
          return null;
        listener = fields[9];
        continue;
      }
      if (
        fields[1] === local &&
        (remote === null || (fields[3] === "01" && fields[2] === remote)) &&
        fields[7] === String(uid) &&
        /^[1-9]\d*$/.test(fields[9])
      )
        return fields[9];
    }
    return length < bytes.length && bytes[length - 1] === 10 ? listener : null;
  } finally {
    io.closeSync(fd);
  }
}

/** @param {number} [peerPort] The source port of a connection from the same local IP. */
export function ownedSocket(io, plan, uid, pid, peerPort) {
  const inode = socketInode(io, plan, uid, peerPort);
  if (!inode) return null;
  const descriptors = `/proc/${pid}/fd`;
  for (const name of io.readdirSync(descriptors)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (io.readlinkSync(descriptors + "/" + name) === `socket:[${inode}]`)
        return inode;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return null;
}
