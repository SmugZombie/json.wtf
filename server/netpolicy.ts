import dns from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';

export type AddressPolicy = (ip: string) => boolean;

/**
 * Only globally routable unicast addresses are allowed. This rejects loopback,
 * RFC 1918 private ranges, link-local (including cloud metadata at
 * 169.254.169.254), CGNAT, multicast, reserved, unique-local IPv6 and IPv6
 * transition ranges that can embed an internal IPv4 address (6to4, NAT64, Teredo).
 */
export const isPublicAddress: AddressPolicy = (ip) => {
  if (!ipaddr.isValid(ip)) return false;
  const addr = ipaddr.process(ip); // unwraps IPv4-mapped IPv6 (::ffff:127.0.0.1)
  return addr.range() === 'unicast';
};

export class BlockedAddressError extends Error {
  code = 'EBLOCKED';
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/**
 * A DNS lookup for http.request that refuses to connect when any resolved address
 * is not allowed. Checking at connect time (instead of before the request) means
 * a DNS answer cannot change between the check and the connection.
 */
export function guardedLookup(policy: AddressPolicy): net.LookupFunction {
  const lookup = (hostname: string, options: dns.LookupOptions, callback: LookupCallback): void => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = addresses as dns.LookupAddress[];
      if (list.length === 0) return callback(Object.assign(new Error(`No addresses for ${hostname}`), { code: 'ENOTFOUND' }));
      if (list.some((a) => !policy(a.address))) {
        return callback(new BlockedAddressError(`${hostname} resolves to an address that is not allowed`));
      }
      if (options.all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
  return lookup as unknown as net.LookupFunction;
}
