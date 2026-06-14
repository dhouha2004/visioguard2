import logging
import subprocess

import pytest

from app.services.media_service import (
    MediaPipelineService,
    MediaProcessingError,
    PCM_WAV_CODEC,
    WHISPER_CHANNELS,
    WHISPER_SAMPLE_RATE_HZ,
)


def test_get_runtime_status_reports_ffmpeg_resolution(monkeypatch):
    def fake_which(binary_name: str) -> str | None:
        if binary_name == "ffmpeg":
            return "C:/ffmpeg/bin/ffmpeg.exe"
        if binary_name == "ffprobe":
            return "C:/ffmpeg/bin/ffprobe.exe"
        return None

    monkeypatch.setattr("app.services.media_service.shutil.which", fake_which)

    service = MediaPipelineService()
    status = service.get_runtime_status()

    assert status == {
        "found": True,
        "ffmpeg_path": "C:/ffmpeg/bin/ffmpeg.exe",
        "ffprobe_path": "C:/ffmpeg/bin/ffprobe.exe",
    }


def test_normalize_audio_invokes_ffmpeg_with_whisper_friendly_args(tmp_path, monkeypatch):
    input_path = tmp_path / "input.m4a"
    output_path = tmp_path / "normalized" / "output.wav"
    input_path.write_bytes(b"source-audio")

    recorded: dict[str, object] = {}

    def fake_run(command, *, check, capture_output, text):
        recorded["command"] = command
        recorded["check"] = check
        recorded["capture_output"] = capture_output
        recorded["text"] = text
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(b"normalized-audio")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr("app.services.media_service.shutil.which", lambda _: "C:/ffmpeg/bin/ffmpeg.exe")
    monkeypatch.setattr("app.services.media_service.subprocess.run", fake_run)

    service = MediaPipelineService()
    normalized_path = service.normalize_audio(str(input_path), str(output_path))

    command = recorded["command"]
    assert normalized_path == str(output_path.resolve())
    assert recorded["check"] is True
    assert recorded["capture_output"] is True
    assert recorded["text"] is True
    assert command[0] == "C:/ffmpeg/bin/ffmpeg.exe"
    assert command[1:5] == ["-y", "-hide_banner", "-loglevel", "error"]
    assert command[5:8] == ["-i", str(input_path.resolve()), "-vn"]
    assert command[8:14] == [
        "-acodec",
        PCM_WAV_CODEC,
        "-ar",
        str(WHISPER_SAMPLE_RATE_HZ),
        "-ac",
        str(WHISPER_CHANNELS),
    ]
    assert command[14] == str(output_path.resolve())
    assert output_path.read_bytes() == b"normalized-audio"


def test_normalize_audio_raises_when_ffmpeg_is_missing(tmp_path, monkeypatch):
    input_path = tmp_path / "input.mp3"
    output_path = tmp_path / "output.wav"
    input_path.write_bytes(b"source-audio")

    monkeypatch.setattr("app.services.media_service.shutil.which", lambda _: None)

    service = MediaPipelineService()

    with pytest.raises(MediaProcessingError) as exc_info:
        service.normalize_audio(str(input_path), str(output_path))

    assert exc_info.value.public_message == "FFmpeg is unavailable for audio normalization."
    assert exc_info.value.details["stage"] == "binary_resolution"


def test_normalize_audio_logs_stderr_and_raises_on_ffmpeg_failure(tmp_path, monkeypatch, caplog):
    input_path = tmp_path / "input.ogg"
    output_path = tmp_path / "output.wav"
    input_path.write_bytes(b"corrupt-audio")

    def fake_run(command, *, check, capture_output, text):
        raise subprocess.CalledProcessError(
            returncode=1,
            cmd=command,
            stderr="Invalid data found when processing input",
        )

    monkeypatch.setattr("app.services.media_service.shutil.which", lambda _: "C:/ffmpeg/bin/ffmpeg.exe")
    monkeypatch.setattr("app.services.media_service.subprocess.run", fake_run)

    service = MediaPipelineService()

    with caplog.at_level(logging.ERROR, logger="app.services.media_service"):
        with pytest.raises(MediaProcessingError) as exc_info:
            service.normalize_audio(str(input_path), str(output_path))

    assert exc_info.value.public_message == "Audio normalization failed."
    assert exc_info.value.details["stage"] == "normalize_audio"
    assert exc_info.value.details["stderr"] == "Invalid data found when processing input"
    assert any("Invalid data found when processing input" in message for message in caplog.messages)


def test_cleanup_temp_file_removes_existing_file(tmp_path):
    target_path = tmp_path / "normalized.wav"
    target_path.write_bytes(b"normalized-audio")

    service = MediaPipelineService()

    assert service.cleanup_temp_file(str(target_path)) is True
    assert not target_path.exists()


def test_cleanup_temp_file_is_noop_for_missing_path(tmp_path):
    service = MediaPipelineService()

    assert service.cleanup_temp_file(str(tmp_path / "missing.wav")) is False
