// Require a complete heap type-address section; tool failure is never zero.
export function parseNativeContextAddresses(raw, pid) {
  if (!new RegExp("^Process " + pid + ": \\d+ zones$", "m").test(raw) ||
      !/^All zones: \d+ nodes malloced/gm.test(raw) ||
      !/^Found:.*C\+\+ classes.*CFTypes$/m.test(raw))
    throw Error("Incomplete native heap address report");
  const heading = "Active blocks in all zones that match pattern 'WebCore::WebGL2RenderingContext':";
  const parts = raw.split(heading);
  if (parts.length !== 2) throw Error("Missing/ambiguous context address section");
  const rows = parts[1].split("\n").map(line=>line.trim()).filter(Boolean);
  const addresses = rows.map(line=>{
    const match=line.match(/^(0x[0-9a-f]+): WebCore::WebGL2RenderingContext \(\d+ bytes\)$/i);
    if(!match)throw Error("Unknown context address row");
    return match[1];
  });
  if(new Set(addresses).size!==addresses.length)throw Error("Duplicate context addresses");
  return addresses;
}
