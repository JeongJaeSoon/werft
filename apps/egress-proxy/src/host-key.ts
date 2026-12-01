import { isIP } from "node:net";
import { normalizeHost } from "./policy.ts";

/**
 * A host in the one spelling an upstream URL naming it is read in: lower
 * case, no trailing dot, an address as the URL parser writes it (which reads
 * `2130706433` and `0x7f.1` as 127.0.0.1), and an IPv4-mapped address as
 * the IPv4 address a socket takes it to. null when the text is not a host
 * alone: a port, a path, a zone. A key's key is itself: a deny entry is kept
 * as its key and compared with an upstream's, so `x..` has to be `x` too.
 */
export function hostKey(host: string): string | null {
  const bare =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!/^[0-9A-Za-z._:-]+$/.test(bare)) return null;
  const v6 = bare.includes(":");
  if (v6 && isIP(bare) !== 6) return null;
  try {
    const key = normalizeHost(
      new URL(`http://${v6 ? `[${bare}]` : bare.replace(/\.+$/, "")}/`)
        .hostname,
    );
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(key);
    if (mapped !== null) {
      const high = Number.parseInt(mapped[1] ?? "", 16);
      const low = Number.parseInt(mapped[2] ?? "", 16);
      return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
    }
    return key === "" ? null : key;
  } catch {
    return null;
  }
}

/** An address's key, whatever zone it was written with. */
export function addressKey(address: string): string | null {
  const zone = address.indexOf("%");
  return hostKey(zone < 0 ? address : address.slice(0, zone));
}

const NAT64 = "64:ff9b::";

/**
 * The IPv4 address a NAT64 address (64:ff9b::/96) is translated to, where
 * a connection to it arrives; null for any other address. A key writes the
 * four zero groups as its `::`, so only the last two can follow it.
 */
export function nat64Ipv4(address: string): string | null {
  const key = addressKey(address);
  if (key === null || !key.startsWith(NAT64)) return null;
  const tail = key.slice(NAT64.length);
  const groups = tail === "" ? [] : tail.split(":");
  if (groups.length > 2) return null;
  const [high = 0, low = 0] = [
    ...Array.from({ length: 2 - groups.length }, () => "0"),
    ...groups,
  ].map((group) => Number.parseInt(group, 16));
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}
