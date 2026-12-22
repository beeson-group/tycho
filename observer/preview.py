from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from typing import BinaryIO

OBSERVER = Path(__file__).resolve().parent
ROOT = OBSERVER.parent
PORT = 8137
CACHE = Path.home() / ".cache" / "tycho-preview"
RANGE = re.compile(r"bytes=(\d*)-(\d*)")
CHUNK = 1 << 16
WAIT = 10.0

Runner = Callable[[list[str]], "subprocess.CompletedProcess[str]"]
Builder = Callable[[Path], None]


def run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, check=False)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, request, client_address, server: Server) -> None:
        self.remaining: int | None = None
        super().__init__(request, client_address, server, directory=str(server.current()))

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        if self.remaining is None:
            self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def send_head(self) -> BinaryIO | None:
        asked = RANGE.fullmatch(self.headers.get("Range", "").strip())
        path = self.translate_path(self.path)
        if asked is None or asked.groups() == ("", "") or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        first, last = asked.groups()
        if first:
            start, end = int(first), min(int(last), size - 1) if last else size - 1
        else:
            start, end = max(size - int(last), 0), size - 1 if int(last) > 0 else -1
        if start > end:
            self.remaining = 0
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        file = open(path, "rb")
        file.seek(start)
        self.remaining = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(self.remaining))
        self.end_headers()
        return file

    def copyfile(self, source, outputfile) -> None:
        if self.remaining is None:
            super().copyfile(source, outputfile)
            return
        while self.remaining > 0:
            chunk = source.read(min(self.remaining, CHUNK))
            if not chunk:
                break
            outputfile.write(chunk)
            self.remaining -= len(chunk)


class Server(ThreadingHTTPServer):
    def __init__(self, port: int, folder: Path, *, ends_without: Path | None = None) -> None:
        self.folder = folder
        self.ends_without = ends_without
        if ends_without is not None:
            ends_without.write_text(str(os.getpid()))
        super().__init__(("127.0.0.1", port), Handler)

    def server_bind(self) -> None:
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.socket.getsockname()

    def service_actions(self) -> None:
        if self.ends_without is not None and not names_this_process(self.ends_without):
            raise SystemExit

    def current(self) -> Path:
        return self.folder / (self.folder / "current").read_text().strip()


def names_this_process(pid_file: Path) -> bool:
    try:
        return pid_file.read_text() == str(os.getpid())
    except FileNotFoundError:
        return False


def build_observer(out: Path) -> None:
    with (out.parent / "build.log").open("w") as log:
        if not (ROOT / "web" / "node_modules").is_dir():
            subprocess.run(["npm", "--prefix", "web", "ci"], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True)
        subprocess.run(["npm", "--prefix", "web", "run", "build"], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True)
        command = [sys.executable, str(OBSERVER / "build.py"), "--fetch", "--out", str(out)]
        subprocess.run(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True)


def publish(folder: Path, build: Builder) -> None:
    fresh = Path(tempfile.mkdtemp(prefix="observer-", dir=folder))
    try:
        build(fresh)
    except BaseException:
        shutil.rmtree(fresh, ignore_errors=True)
        raise
    pointer = folder / "current.new"
    pointer.write_text(fresh.name)
    os.replace(pointer, folder / "current")
    for old in folder.glob("observer-*"):
        if old != fresh:
            shutil.rmtree(old, ignore_errors=True)


def tailnet_name(runner: Runner) -> str | None:
    try:
        status = runner(["tailscale", "status", "--json"])
    except OSError:
        return None
    if status.returncode != 0:
        return None
    found = json.loads(status.stdout)
    if found.get("BackendState") != "Running":
        return None
    return found["Self"]["DNSName"].rstrip(".")


def publish_tailnet(port: int, runner: Runner) -> str | None:
    name = tailnet_name(runner)
    if name is None:
        return None
    served = runner(["tailscale", "serve", "--bg", f"--https={port}", f"http://127.0.0.1:{port}"])
    if served.returncode != 0:
        print(f"tailscale serve failed, hence tycho.observer is not published in the tailnet: {served.stderr.strip()}", file=sys.stderr)
        return None
    return f"https://{name}:{port}/"


def unpublish_tailnet(port: int, runner: Runner) -> None:
    if tailnet_name(runner) is not None:
        runner(["tailscale", "serve", f"--https={port}", "off"])


def alive(pid: int) -> bool:
    with contextlib.suppress(ChildProcessError):
        if os.waitpid(pid, os.WNOHANG)[0] == pid:
            return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def listening(port: int) -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


def stop_server(port: int, folder: Path) -> None:
    (folder / "server.pid").unlink(missing_ok=True)
    deadline = time.monotonic() + WAIT
    while listening(port) and time.monotonic() < deadline:
        time.sleep(0.05)


def start(port: int, folder: Path, *, build: Builder = build_observer, run: Runner = run) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    try:
        publish(folder, build)
    except subprocess.CalledProcessError as error:
        raise SystemExit(f"The build failed, and the old build of tycho.observer is still served. Read {folder / 'build.log'}") from error
    stop_server(port, folder)
    log = folder / "server.log"
    pid = os.posix_spawn(
        sys.executable,
        [sys.executable, str(Path(__file__).resolve()), "--serve", "--port", str(port), "--folder", str(folder)],
        os.environ,
        file_actions=[
            (os.POSIX_SPAWN_OPEN, 0, os.devnull, os.O_RDONLY, 0),
            (os.POSIX_SPAWN_OPEN, 1, str(log), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644),
            (os.POSIX_SPAWN_DUP2, 1, 2),
        ],
    )
    deadline = time.monotonic() + WAIT
    while not listening(port):
        if not alive(pid) or time.monotonic() > deadline:
            (folder / "server.pid").unlink(missing_ok=True)
            raise SystemExit(f"The server did not start on port {port}. Read {log}")
        time.sleep(0.05)
    print(f"http://127.0.0.1:{port}/")
    tailnet = publish_tailnet(port, run)
    if tailnet is not None:
        print(tailnet)


def stop(port: int, folder: Path, *, run: Runner = run) -> None:
    stop_server(port, folder)
    unpublish_tailnet(port, run)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Builds tycho.observer from this checkout and serves it on this machine, for testing by hand."
    )
    parser.add_argument("--port", type=int, default=PORT, help=f"the port to serve tycho.observer on, {PORT} by default")
    parser.add_argument("--stop", action="store_true", help="stop the server on the port, and remove its mapping in the tailnet")
    parser.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--folder", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    folder = args.folder or CACHE / str(args.port)
    if args.serve:
        os.setsid()
        Server(args.port, folder, ends_without=folder / "server.pid").serve_forever(poll_interval=0.1)
    elif args.stop:
        stop(args.port, folder)
    else:
        start(args.port, folder)


if __name__ == "__main__":
    sys.exit(main())
