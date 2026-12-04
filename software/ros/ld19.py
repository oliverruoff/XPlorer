"""Incremental LD19 frame decoder. Range samples are in metres."""
import struct

FRAME_SIZE = 47


def crc8(payload):
    crc = 0
    for byte in payload:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ (0x4D if crc & 0x80 else 0)) & 0xFF
    return crc


class Decoder:
    def __init__(self):
        self.buffer = bytearray()

    def feed(self, data):
        self.buffer.extend(data)
        while True:
            index = self.buffer.find(b'\x54\x2c')
            if index < 0:
                self.buffer[:] = self.buffer[-1:]
                return
            del self.buffer[:index]
            if len(self.buffer) < FRAME_SIZE:
                return
            frame = self.buffer[:FRAME_SIZE]
            if crc8(frame[:-1]) != frame[-1]:
                del self.buffer[0]
                continue
            del self.buffer[:FRAME_SIZE]
            start = struct.unpack_from('<H', frame, 4)[0] / 100
            end = struct.unpack_from('<H', frame, 42)[0] / 100
            advance = (end - start) % 360 / 11
            for index in range(12):
                distance, intensity = struct.unpack_from('<HB', frame, 6 + 3 * index)
                yield (start + index * advance) % 360, distance / 1000, intensity
