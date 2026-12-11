from __future__ import annotations

import http.client
import importlib.util
import json
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
VIDEO = bytes(range(10))
NAME = "laptop.tail0000.ts.net"


def load_preview() -> Any:
    spec = importlib.util.spec_from_file_location("site_preview", ROOT / "site" / "preview.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def preview():
    return load_preview()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get(port: int, path: str = "/", headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request("GET", path, headers=headers or {})
        response = connection.getresponse()
        return response.status, dict(response.getheaders()), response.read()
    finally:
        connection.close()


def write_site(out: Path, text: str) -> None:
    (out / "index.html").write_text(text)
    (out / "tile.mp4").write_bytes(VIDEO)


@pytest.fixture
def served(preview, tmp_path):
    folder = tmp_path / "preview"
    folder.mkdir()
    preview.publish(folder, lambda out: write_site(out, "first"))
    server = preview.Server(0, folder)
    thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
    thread.start()
    yield folder, server.server_address[1]
    server.shutdown()
    server.server_close()
    thread.join()


def test_a_whole_file_is_served_with_its_length_and_the_promise_of_byte_ranges(served):
    _, port = served
    status, headers, body = get(port, "/tile.mp4")
    assert (status, body, headers["Content-Length"], headers["Accept-Ranges"]) == (200, VIDEO, "10", "bytes")


@pytest.mark.parametrize(
    ("asked", "first", "last"),
    [("bytes=2-5", 2, 5), ("bytes=3-", 3, 9), ("bytes=-4", 6, 9), ("bytes=7-99", 7, 9), ("bytes=-99", 0, 9)],
)
def test_a_byte_range_is_answered_with_206_and_only_its_bytes(served, asked, first, last):
    _, port = served
    status, headers, body = get(port, "/tile.mp4", {"Range": asked})
    assert status == 206
    assert headers["Content-Range"] == f"bytes {first}-{last}/10"
    assert headers["Content-Length"] == str(last - first + 1)
    assert headers["Content-Type"] == "video/mp4"
    assert body == VIDEO[first : last + 1]


@pytest.mark.parametrize("asked", ["bytes=10-", "bytes=12-14", "bytes=-0", "bytes=5-2"])
def test_a_range_outside_the_file_is_answered_with_416(served, asked):
    _, port = served
    status, headers, _ = get(port, "/tile.mp4", {"Range": asked})
    assert (status, headers["Content-Range"]) == (416, "bytes */10")


def test_the_site_is_served_at_the_root_as_on_the_live_site(served):
    _, port = served
    assert get(port, "/")[::2] == (200, b"first")


def test_the_old_site_is_served_until_the_new_one_is_built(preview, served):
    folder, port = served

    def build(out: Path) -> None:
        (out / "index.html").write_text("second")
        assert get(port, "/")[2] == b"first"
        (out / "tile.mp4").write_bytes(VIDEO)

    preview.publish(folder, build)
    assert get(port, "/")[2] == b"second"
    assert [p.name for p in folder.glob("site-*")] == [(folder / "current").read_text()]


def test_a_failed_build_leaves_the_old_site_served_and_removes_its_folder(preview, served):
    folder, port = served

    def build(out: Path) -> None:
        (out / "index.html").write_text("half")
        raise subprocess.CalledProcessError(1, ["build"])

    with pytest.raises(subprocess.CalledProcessError):
        preview.publish(folder, build)
    assert get(port, "/")[2] == b"first"
    assert len(list(folder.glob("site-*"))) == 1


class Tailscale:
    def __init__(self, *, present: bool = True, state: str = "Running", status: int = 0):
        self.present, self.state, self.status = present, state, status
        self.commands: list[list[str]] = []

    def __call__(self, command: list[str]) -> subprocess.CompletedProcess[str]:
        if not self.present:
            raise FileNotFoundError(command[0])
        self.commands.append(command)
        stdout = json.dumps({"BackendState": self.state, "Self": {"DNSName": f"{NAME}."}}) if command[1] == "status" else ""
        return subprocess.CompletedProcess(command, self.status, stdout, "")


def test_the_port_is_published_in_the_tailnet_over_https(preview):
    tailscale = Tailscale()
    assert preview.publish_tailnet(8137, tailscale) == f"https://{NAME}:8137/"
    assert tailscale.commands == [
        ["tailscale", "status", "--json"],
        ["tailscale", "serve", "--bg", "--https=8137", "http://127.0.0.1:8137"],
    ]


def test_the_mapping_of_the_port_is_removed_from_the_tailnet(preview):
    tailscale = Tailscale()
    preview.unpublish_tailnet(8137, tailscale)
    assert tailscale.commands == [["tailscale", "status", "--json"], ["tailscale", "serve", "--https=8137", "off"]]


@pytest.mark.parametrize("tailscale", [Tailscale(present=False), Tailscale(status=1), Tailscale(state="Stopped")])
def test_nothing_is_published_without_a_running_tailscale(preview, tailscale):
    assert preview.publish_tailnet(8137, tailscale) is None
    preview.unpublish_tailnet(8137, tailscale)
    assert all(c[1] == "status" for c in tailscale.commands)


def ended(preview, pid: int) -> bool:
    deadline = time.monotonic() + 10
    while preview.alive(pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    return not preview.alive(pid)


def test_a_second_start_replaces_the_server_of_the_first_and_a_stop_ends_it(preview, tmp_path, capsys):
    port, folder, tailscale = free_port(), tmp_path / "preview", Tailscale()
    try:
        preview.start(port, folder, build=lambda out: write_site(out, "first"), run=tailscale)
        first = int((folder / "server.pid").read_text())
        preview.start(port, folder, build=lambda out: write_site(out, "second"), run=tailscale)
        second = int((folder / "server.pid").read_text())
        assert first != second
        assert ended(preview, first)
        assert preview.alive(second)
        assert get(port, "/")[2] == b"second"
        assert capsys.readouterr().out.splitlines()[-2:] == [f"http://127.0.0.1:{port}/", f"https://{NAME}:{port}/"]
    finally:
        preview.stop(port, folder, run=tailscale)
    assert ended(preview, second)
    assert not (folder / "server.pid").exists()
    assert tailscale.commands[-1] == ["tailscale", "serve", f"--https={port}", "off"]
    with pytest.raises(ConnectionRefusedError):
        get(port)


def test_a_stop_leaves_alone_a_process_that_took_the_pid_of_a_server_that_is_gone(preview, tmp_path):
    other = subprocess.Popen(["sleep", "30"])
    try:
        (tmp_path / "server.pid").write_text(str(other.pid))
        preview.stop_server(free_port(), tmp_path)
        assert other.poll() is None
        assert not (tmp_path / "server.pid").exists()
    finally:
        other.kill()
        other.wait()
