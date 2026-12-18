#!/usr/bin/env python3
"""Install or remove the per-user macOS job that re-applies Abyss after Orca updates."""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess

BASE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("ABYSS_ORCA_CACHE") or Path.home() / "Library/Application Support/AbyssOrca")
APP = Path("/Applications/Orca.app")
LABEL = "com.abyss.orca-reapply"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
PYTHON = Path("/opt/homebrew/bin/python3")
REQUIREMENT = 'anchor apple generic and identifier "com.stablyai.orca" and certificate leaf[subject.OU] = "6CX3WHS9HZ"'


def launchctl(*args):
    env = {"HOME": str(Path.home()), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}
    return subprocess.run(["/bin/launchctl", *args], check=False, env=env)


def is_official():
    return subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", "-R=" + REQUIREMENT, str(APP)],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def is_abyss_patched():
    unpacked = APP / "Contents/Resources/app.asar.unpacked"
    config = unpacked / "out/shared/agent-launch/catalog/tui-agent-config.js"
    assets = unpacked / "out/renderer/assets"
    return (config.is_file() and "abyss -i" in config.read_text(errors="ignore")
            and any(path.name.startswith("agent-catalog-") and path.suffix == ".js"
                    and "Abyss" in path.read_text(errors="ignore") for path in assets.glob("*.js")))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    domain = f"gui/{os.getuid()}"
    if args.uninstall:
        launchctl("bootout", f"{domain}/{LABEL}")
        PLIST.unlink(missing_ok=True)
        print("Removed", LABEL)
        return
    if not PYTHON.is_file():
        raise SystemExit("Homebrew Python is required at " + str(PYTHON))
    if not APP.is_dir():
        raise SystemExit("Orca is not installed at " + str(APP))
    if not (CACHE / "node_modules").is_dir() or not (CACHE / "typescript").is_dir():
        raise SystemExit("Prepare the Orca build cache first: " + str(CACHE))
    CACHE.mkdir(parents=True, exist_ok=True)
    state = CACHE / "installed"
    if not state.exists():
        info = plistlib.loads((APP / "Contents/Info.plist").read_bytes())
        digest = info["ElectronAsarIntegrity"]["Resources/app.asar"]["hash"]
        if is_official() or is_abyss_patched():
            state.write_text(digest + "\n")
        else:
            raise SystemExit("Refusing to trust an unrecognized Orca installation")
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    log = CACHE / "reapply.log"
    plist = {
        "Label": LABEL,
        "ProgramArguments": [str(PYTHON), str(BASE / "reapply.py")],
        "RunAtLoad": True,
        "StartInterval": 120,
        "ProcessType": "Background",
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }
    PLIST.write_bytes(plistlib.dumps(plist))
    launchctl("bootout", f"{domain}/{LABEL}")
    result = launchctl("bootstrap", domain, str(PLIST))
    if result.returncode != 0:
        raise SystemExit("Could not load " + str(PLIST))
    launchctl("enable", f"{domain}/{LABEL}")
    print("Installed", LABEL, "running", BASE / "reapply.py")


if __name__ == "__main__":
    main()
