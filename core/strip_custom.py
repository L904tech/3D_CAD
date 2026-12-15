import sys
def leb(b, i):
    r = s = 0
    while True:
        x = b[i]; i += 1; r |= (x & 0x7f) << s; s += 7
        if x < 0x80: return r, i
src, dst = sys.argv[1], sys.argv[2]
b = open(src, 'rb').read()
out = bytearray(b[:8]); i = 8; dropped = 0
while i < len(b):
    sid = b[i]; n, j = leb(b, i + 1); end = j + n
    if sid == 0:
        nl, k = leb(b, j); name = b[k:k+nl].decode('utf8', 'replace')
        keep = name.startswith('__wasm_bindgen') or name == 'target_features'
        if not keep:
            dropped += n; print('drop', name, n); i = end; continue
    out += b[i:end]; i = end
open(dst, 'wb').write(out); print('kept', len(out), 'dropped', dropped)
