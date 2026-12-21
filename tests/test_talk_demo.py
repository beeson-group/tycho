import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_the_broucke_demo_of_tycho_talk_reads_the_broucke_example_of_this_repository():
    spec = importlib.util.spec_from_file_location("talk_demo_broucke", ROOT / "talk" / "src" / "backdrops" / "broucke.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.BROUCKE == ROOT / "examples" / "broucke"
    assert (module.BROUCKE / "build.py").is_file()
