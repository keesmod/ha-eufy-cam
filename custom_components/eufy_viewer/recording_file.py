"""Private recording files with explicit owners and bounded storage admission."""

from __future__ import annotations

import asyncio
import os
import tempfile
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any, BinaryIO

from .recording_diagnostics import PlaybackObservation

RECORDING_BYTES = 256 * 1024 * 1024
MAX_RECORDING_FILES = 8
CHUNK_BYTES = 256 * 1024


async def disk_call(function: Callable[..., Any], *args: Any) -> Any:
    """Join disk work on cancellation before its file can be closed or reused."""
    future = asyncio.get_running_loop().run_in_executor(None, partial(function, *args))
    cancelled = False
    while not future.done():
        try:
            await asyncio.shield(future)
        except asyncio.CancelledError:
            cancelled = True
        except Exception:
            break
    try:
        return future.result()
    finally:
        if cancelled:
            raise asyncio.CancelledError


class RecordingStorageError(ValueError):
    """A recording exceeds the shared storage allowance."""


class RecordingBudget:
    """One aggregate allowance for all pending, playing and closing recordings."""

    def __init__(self) -> None:
        self.used = 0

    def claim(self, size: int) -> None:
        if self.used + size > RECORDING_BYTES:
            raise RecordingStorageError("Recording storage limit")
        self.used += size


class RecordingFile:
    """An anonymous file survives only while preparation or a reader owns it."""

    def __init__(
        self, directory: str | None = None, budget: RecordingBudget | None = None
    ) -> None:
        self.budget = budget if budget is not None else RecordingBudget()
        self.directory = directory
        self.file: BinaryIO | None = None
        self.context: str | None = None
        self.size = 0
        self.owners = 1
        self.observation: PlaybackObservation | None = None

    async def open(self, *, context: str | None = None) -> None:
        """Create without leaving a pathname behind on process termination."""

        # Assign inside the worker so cancelled creation can still close it.
        def create() -> None:
            if context is not None:
                # Linux HAOS supports anonymous, seekable memory files. Never
                # write an opt-in preview transfer to the configuration volume.
                create_fd = getattr(os, "memfd_create", None)
                if not create_fd:
                    raise OSError("Anonymous memory storage unavailable")
                self.file = os.fdopen(create_fd("eufy-playback"), "w+b", buffering=0)
                self.context = context
                return
            if self.directory is not None:
                Path(self.directory).mkdir(mode=0o700, parents=True, exist_ok=True)
            self.file = tempfile.TemporaryFile(buffering=0, dir=self.directory)

        await disk_call(create)

    def retain(self) -> None:
        """Keep the descriptor and its storage reservation during a response."""
        if not self.owners:
            raise ValueError("Recording closed")
        self.owners += 1

    def close(self) -> None:
        """The final owner releases the file, including on expiry and errors."""
        self.owners -= 1
        if not self.owners:
            self.budget.used -= self.size
            if self.file is not None:
                self.file.close()
                self.file = None
            if self.observation is not None:
                self.observation.data["file_closed"] = True
                self.observation.mark("file_closed")
                self.observation = None

    async def aclose(self) -> None:
        """Release the file, offloading OS close() when the last owner leaves."""
        self.owners -= 1
        if not self.owners:
            file, self.file = self.file, None
            try:
                if file is not None:
                    await disk_call(file.close)
            finally:
                self.budget.used -= self.size
                if self.observation is not None:
                    self.observation.data["file_closed"] = True
                    self.observation.mark("file_closed")
                    self.observation = None

    async def write(self, chunk: bytes) -> None:
        """Apply the disk budget before writing, without whole-clip copies."""
        self.budget.claim(len(chunk))
        self.size += len(chunk)
        assert self.file is not None
        written = await disk_call(self.file.write, chunk)
        if written != len(chunk):
            raise OSError("Incomplete recording write")

    async def read(self, offset: int, size: int) -> bytes:
        """Independent offsets allow concurrent seek requests on one file."""
        assert self.file is not None
        return await disk_call(os.pread, self.file.fileno(), size, offset)
