"""Downloads JPL's Three-Body Periodic Orbit Catalog, one request at a time, and keeps every answer as a file.

The catalog is served by the API ``https://ssd-api.jpl.nasa.gov/periodic_orbits.api`` of NASA/JPL Solar System
Dynamics, which is documented at ``https://ssd-api.jpl.nasa.gov/doc/periodic_orbits.html``. The script asks for
every family branch of the seven systems, i.e. for 294 answers of about 160 MB together. Each answer is written
unchanged to ``<cache>/<system>_<family>[_L<point>][_<branch>].json``. A file that is already in the cache is not
asked for again, hence a run that was stopped continues where it ended. The address, the time of the download,
the member count, and the SHA-256 of every answer are written to ``<cache>/manifest.json``.
An answer missing from the manifest is recorded using the modification time of its cached file.

The rules that JPL sets for its APIs are kept. One request is sent at a time, with a pause between two requests.
After an error the script waits, at first for 10 s and then twice as long each time, and it stops after five
errors in a row. It stops at once when the API refuses a request as bad (status 400), and it does not keep this
answer. The User-Agent header names this script, the version of pytycho, and the address of the TyCHO repository.
A person who runs the script may add a contact with the environment variable ``TYCHO_FETCH_CONTACT``, whose value
is appended to the header. The page of the example never calls the API.

The script imports only pytycho, for its version, and the standard library::

    uv run python examples/periodic-orbit-catalog/fetch.py

Python checks the certificate of the API against the certificate bundle of the system. Where this bundle lacks the
root of the certificate, as it did on macOS 27 in December 2026, the script stops and says so. The bundle of the package certifi
has this root, and Python reads the path of another bundle from the environment variable ``SSL_CERT_FILE``::

    SSL_CERT_FILE=$(uv run --with certifi python -m certifi) uv run --with certifi python examples/periodic-orbit-catalog/fetch.py
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from pytycho import __version__

HERE = Path(__file__).resolve().parent
API = "https://ssd-api.jpl.nasa.gov/periodic_orbits.api"
REPOSITORY = "https://github.com/beeson-group/tycho"
SYSTEMS = ("sun-earth", "sun-mars", "earth-moon", "mars-phobos", "jupiter-europa", "saturn-enceladus", "saturn-titan")
RESONANCES = ("11", "12", "13", "14", "21", "23", "31", "32", "34", "41", "43")
# each family maps to the libration points and the branches that the API takes for it
FAMILIES: dict[str, tuple[tuple[int, ...], tuple[str, ...]]] = {
    "lyapunov": ((1, 2, 3), ()),
    "halo": ((1, 2, 3), ("N", "S")),
    "vertical": ((1, 2, 3, 4, 5), ()),
    "axial": ((1, 2, 3, 4, 5), ()),
    "longp": ((4, 5), ()),
    "short": ((4, 5), ()),
    "butterfly": ((), ("N", "S")),
    "dragonfly": ((), ("N", "S")),
    "dro": ((), ()),
    "dpo": ((), ()),
    "lpo": ((), ("E", "W")),
    "resonant": ((), RESONANCES),
}
PAUSE = 1.0
FIRST_WAIT = 10.0
ERRORS_IN_A_ROW = 5


def user_agent() -> str:
    """The User-Agent header, with the value of ``TYCHO_FETCH_CONTACT`` appended when this variable is set."""
    agent = f"tycho-periodic-orbit-catalog/{__version__} (+{REPOSITORY})"
    contact = os.environ.get("TYCHO_FETCH_CONTACT", "").strip()
    return f"{agent} {contact}" if contact else agent


def requests() -> list[dict[str, str]]:
    """The query of every family branch of every system, in the order of the download."""
    queries = []
    for system in SYSTEMS:
        for family, (points, branches) in FAMILIES.items():
            for point in points or (None,):
                for branch in branches or (None,):
                    query = {"sys": system, "family": family}
                    if point is not None:
                        query["libr"] = str(point)
                    if branch is not None:
                        query["branch"] = branch
                    queries.append(query)
    return queries


def file_name(query: dict[str, str]) -> str:
    """The name of the file that keeps the answer to a query."""
    parts = [query["sys"], query["family"]]
    if "libr" in query:
        parts.append(f"L{query['libr']}")
    if "branch" in query:
        parts.append(query["branch"])
    return "_".join(parts) + ".json"


def download(url: str, agent: str) -> bytes:
    """Returns one answer of the API."""
    request = urllib.request.Request(url, headers={"User-Agent": agent, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=300) as response:
        return response.read()


def download_answer(url: str, agent: str) -> tuple[bytes, dict] | None:
    """The response body and its parsed JSON, or None after a terminal error."""
    wait = FIRST_WAIT
    for attempt in range(1, ERRORS_IN_A_ROW + 1):
        try:
            body = download(url, agent)
            return body, json.loads(body)
        except (OSError, http.client.HTTPException, UnicodeDecodeError, json.JSONDecodeError) as error:
            if isinstance(error, urllib.error.HTTPError):
                with error:
                    if error.code == 400:
                        print(f"the API refused {url} as a bad request: {error.read().decode(errors='replace')}", file=sys.stderr)
                        return None
            if isinstance(error, ssl.SSLCertVerificationError) or isinstance(getattr(error, "reason", None), ssl.SSLCertVerificationError):
                print(f"the API's certificate was not verified ({error}). See SSL_CERT_FILE in the docstring.", file=sys.stderr)
                return None
            if attempt == ERRORS_IN_A_ROW:
                print(f"stopped after {attempt} errors in a row, the last one for {url}: {error}", file=sys.stderr)
                return None
            print(f"{url}: {error}, waiting {wait:.0f} s", file=sys.stderr)
            time.sleep(wait)
            wait *= 2
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Downloads JPL's Three-Body Periodic Orbit Catalog into a cache folder.")
    parser.add_argument("--cache", type=Path, default=HERE / "data" / "jpl", help="the folder that keeps the answers")
    parser.add_argument("--system", action="append", choices=SYSTEMS, help="download only this system (may be given several times)")
    args = parser.parse_args(argv)
    args.cache.mkdir(parents=True, exist_ok=True)
    manifest_path = args.cache / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    agent = user_agent()
    queries = [q for q in requests() if not args.system or q["sys"] in args.system]
    for index, query in enumerate(queries, 1):
        name = file_name(query)
        path = args.cache / name
        if path.is_file() and name in manifest:
            continue
        url = f"{API}?{urllib.parse.urlencode(query)}"
        try:
            body = path.read_bytes()
            answer = json.loads(body)
            downloaded = False
        except (FileNotFoundError, UnicodeDecodeError, json.JSONDecodeError):
            result = download_answer(url, agent)
            if result is None:
                return 1
            body, answer = result
            pending = path.with_suffix(".tmp")
            pending.write_bytes(body)
            pending.replace(path)
            downloaded = True
        manifest[name] = {
            "url": url,
            "retrieved": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(timespec="seconds"),
            "count": int(answer.get("count", 0)),
            "sha256": hashlib.sha256(body).hexdigest(),
        }
        pending = manifest_path.with_suffix(".tmp")
        pending.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n")
        pending.replace(manifest_path)
        print(f"[{index}/{len(queries)}] {name}: {manifest[name]['count']} members, {len(body) / 1e6:.1f} MB", flush=True)
        if downloaded:
            time.sleep(PAUSE)
    total = sum(entry["count"] for entry in manifest.values())
    print(f"{len(manifest)} answers and {total} members in {args.cache}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
