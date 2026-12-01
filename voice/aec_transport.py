"""Local voice with echo cancelling: mic and speakers through macOS Voice Processing I/O.

The Swift helper `aec/vpio` plays the bot's voice and records the mic through the same
voice-processing unit (what FaceTime uses), so the bot's own voice is removed from the mic.
That lets Simon interrupt on speakers without the bot hearing itself.

Protocol (see aec/vpio.swift): stdout = mic PCM 16 kHz mono s16le;
stdin = 'A'+len+PCM (24 kHz mono s16le) to play, 'F'+0 to flush on interruption.
"""
import asyncio
import os
import struct
import subprocess
import threading
import time
from pathlib import Path

from loguru import logger
from pipecat.frames.frames import InputAudioRawFrame, InterruptionFrame, OutputAudioRawFrame, StartFrame
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_input import BaseInputTransport
from pipecat.transports.base_output import BaseOutputTransport
from pipecat.transports.base_transport import BaseTransport, TransportParams

HERE = Path(__file__).resolve().parent
HELPER = HERE / "aec" / "vpio"
SOURCE = HERE / "aec" / "vpio.swift"
IN_RATE, OUT_RATE = 16000, 24000
CHUNK = IN_RATE // 50 * 2          # 20 ms of mic audio, in bytes
LEAD = 0.12                         # seconds of bot audio queued ahead in the helper


def ensure_helper() -> Path:
    """Compile the helper if it's missing or older than its source."""
    if not HELPER.exists() or HELPER.stat().st_mtime < SOURCE.stat().st_mtime:
        logger.info("Building the echo-cancelling helper (aec/vpio)…")
        subprocess.run(["swiftc", "-O", str(SOURCE), "-o", str(HELPER)], check=True)
    return HELPER


class _Helper:
    def __init__(self):
        self.proc = subprocess.Popen([str(ensure_helper())], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, bufsize=0)
        self.lock = threading.Lock()
        threading.Thread(target=self._log, daemon=True).start()

    def _log(self):
        for line in self.proc.stderr:
            logger.info(line.decode(errors="replace").rstrip())

    def send(self, kind: bytes, body: bytes = b""):
        with self.lock:
            try:
                self.proc.stdin.write(kind + struct.pack("<I", len(body)) + body)
            except (BrokenPipeError, ValueError):
                pass

    def close(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=2)
        except Exception:
            self.proc.kill()


class AECInput(BaseInputTransport):
    def __init__(self, helper: _Helper, params: TransportParams):
        super().__init__(params)
        self._h = helper
        self._thread = None

    async def start(self, frame: StartFrame):
        await super().start(frame)
        loop = self.get_event_loop()

        def reader():
            out = self._h.proc.stdout
            while True:
                data = out.read(CHUNK)
                if not data:
                    break
                f = InputAudioRawFrame(audio=data, sample_rate=IN_RATE, num_channels=1)
                asyncio.run_coroutine_threadsafe(self.push_audio_frame(f), loop)

        if not self._thread:
            self._thread = threading.Thread(target=reader, daemon=True)
            self._thread.start()
        await self.set_transport_ready(frame)


class AECOutput(BaseOutputTransport):
    def __init__(self, helper: _Helper, params: TransportParams):
        super().__init__(params)
        self._h = helper
        self._play_until = 0.0

    async def start(self, frame: StartFrame):
        await super().start(frame)
        await self.set_transport_ready(frame)

    async def write_audio_frame(self, frame: OutputAudioRawFrame) -> bool:
        # Pace like a real speaker: stay at most LEAD seconds ahead, so an interruption has little to flush.
        now = time.monotonic()
        ahead = self._play_until - now
        if ahead > LEAD:
            await asyncio.sleep(ahead - LEAD)
            now = time.monotonic()
        dur = len(frame.audio) / 2 / frame.sample_rate / max(1, frame.num_channels)
        self._play_until = max(self._play_until, now) + dur
        self._h.send(b"A", frame.audio)
        return True

    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InterruptionFrame):
            self._h.send(b"F")           # stop what the helper still has queued
            self._play_until = 0.0


class AECTransport(BaseTransport):
    """Drop-in for LocalAudioTransport with echo cancelling (16 kHz in, 24 kHz out)."""

    def __init__(self, params: TransportParams):
        super().__init__()
        self._h = _Helper()
        self._in = AECInput(self._h, params)
        self._out = AECOutput(self._h, params)

    def input(self):
        return self._in

    def output(self):
        return self._out

    def close(self):
        self._h.close()


def available() -> bool:
    return os.uname().sysname == "Darwin" and (HELPER.exists() or SOURCE.exists())
