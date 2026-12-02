import os from 'os';

// Finds this machine's current LAN IPv4 address so file links handed to phones
// keep working when the network changes (new Wi-Fi, hotspot, ethernet), without
// anyone editing an IP address in a config file.

// Adapters that exist on a dev PC but are not reachable from a phone on the Wi-Fi.
const VIRTUAL = /vethernet|wsl|docker|virtualbox|vmware|hyper-v|vpn|tailscale|zerotier|loopback|bluetooth|\btun\b|\btap\b|^br-|^veth/i;
const PREFERRED = [
  [/wi-?fi|wlan|wireless|^wl|^en\d/i, 2],
  [/ethernet|^eth/i, 1],
];

const isPrivate = (ip) =>
  /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);

/** Pure: pick the best LAN address from an os.networkInterfaces()-shaped object, or null. */
export function pickLanIp(interfaces = os.networkInterfaces()) {
  let best = null;
  for (const [name, addrs] of Object.entries(interfaces || {})) {
    if (VIRTUAL.test(name)) continue;
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !isPrivate(a.address)) continue; // skips 127.x and 169.254.x too
      const score = PREFERRED.reduce((s, [re, pts]) => (re.test(name) ? Math.max(s, pts) : s), 0);
      if (!best || score > best.score) best = { ip: a.address, score, name };
    }
  }
  return best ? best.ip : null;
}
