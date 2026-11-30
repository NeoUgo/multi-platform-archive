"""Read and write JSON messages on Chrome's native messaging pipes."""

import json
import struct

FRAME = struct.Struct('=I')


def read_request(stream):
    header = stream.read(FRAME.size)
    if len(header) != FRAME.size:
        raise ValueError('Invalid frame header')
    (size,) = FRAME.unpack(header)
    if not 1 <= size <= 1024:
        raise ValueError('Invalid request size')
    payload = stream.read(size)
    if len(payload) != size:
        raise ValueError('Incomplete request')
    return json.loads(payload.decode('utf-8'))


def respond(stream, reply):
    payload = json.dumps(reply, ensure_ascii=False).encode('utf-8')
    stream.write(FRAME.pack(len(payload)))
    stream.write(payload)
    stream.flush()
