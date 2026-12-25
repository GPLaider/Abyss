"""Per-user macOS job. Only replace a closed, verified Orca installation."""
import ctypes
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import subprocess
import tarfile
import tempfile
import time

BASE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("ABYSS_ORCA_CACHE") or Path.home() / "Library/Application Support/AbyssOrca")
APP = Path("/Applications/Orca.app")
REQUIREMENT = 'anchor apple generic and identifier "com.stablyai.orca" and certificate leaf[subject.OU] = "6CX3WHS9HZ"'
PATH = "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
SIGN_IDENTITY_ENV = "ABYSS_ORCA_SIGN_IDENTITY"
DEFAULT_SIGN_IDENTITY = "Abyss Orca Local"


class Deferred(Exception):
    """The installation changed or reopened while preparing; retry on the next run."""


def run(*args, cwd=BASE, timeout=300, extra=None):
    env = {"PATH": PATH, "HOME": str(cwd), **(extra or {})}
    return subprocess.check_output(args, cwd=cwd, env=env, timeout=timeout, text=True)


def signing_identity() -> str:
    configured = os.environ.get(SIGN_IDENTITY_ENV, "").strip()
    if configured:
        return configured
    try:
        listing = subprocess.check_output(
            ("/usr/bin/security", "find-identity", "-p", "codesigning"),
            stderr=subprocess.DEVNULL, text=True, timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return "-"
    if f'"{DEFAULT_SIGN_IDENTITY}"' in listing:
        return DEFAULT_SIGN_IDENTITY
    return "-"


def verify(app, official=False):
    rules = ["-R=" + REQUIREMENT] if official else []
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", *rules, app)


def identity(app):
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    digest = info["ElectronAsarIntegrity"]["Resources/app.asar"]["hash"]
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("Invalid Orca archive hash")
    return digest


def running():
    return str(APP / "Contents/MacOS/Orca") in run("/bin/ps", "-A", "-o", "comm=").splitlines()


def stop(proc):
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()


def smoke(app, home):
    profile = home / "profile"
    env = {"HOME": str(home), "PATH": PATH, "ORCA_USER_DATA_PATH": str(profile), "ORCA_BACKGROUND_LAUNCH": "1"}
    server = subprocess.Popen([app / "Contents/Resources/bin/orca", "serve", "--no-pairing"],
                              cwd=home, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              start_new_session=True)
    try:
        runtime = profile / "orca-runtime.json"
        deadline = time.monotonic() + 20
        while not runtime.exists():
            if server.poll() is not None:
                raise RuntimeError("Isolated runtime failed to start")
            if time.monotonic() > deadline:
                raise RuntimeError("Isolated runtime did not start")
            time.sleep(0.25)
        client = subprocess.Popen([app / "Contents/Resources/bin/orca", "agent", "installed", "--json"],
                                  cwd=home, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, start_new_session=True)
        try:
            output, error = client.communicate(timeout=30)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(client.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            client.communicate()
            raise RuntimeError("Agent listing timed out") from None
        if client.returncode != 0:
            raise RuntimeError("Agent listing failed: " + error.strip()[:200])
        if not any(agent["id"] == "abyss" for agent in json.loads(output)["result"]["agents"]):
            raise RuntimeError("Abyss missing from isolated profile")
    finally:
        stop(server)


def source_archive(commit, work):
    archive = CACHE / "sources" / (commit + ".tar.gz")
    if not archive.exists():
        archive.parent.mkdir(parents=True, exist_ok=True)
        partial = archive.with_suffix(".part")
        try:
            run("/usr/bin/curl", "-q", "--fail", "--silent", "--show-error", "--max-time", "900",
                "--max-filesize", "250000000", "-o", partial,
                "https://codeload.github.com/stablyai/orca/tar.gz/" + commit, timeout=930)
            partial.rename(archive)
        finally:
            partial.unlink(missing_ok=True)
    return archive


def build(app, work):
    verify(app, official=True)
    meta = json.loads((app / "Contents/Resources/app.asar.unpacked/out/package.json").read_text())
    commit = meta["commit"]
    if not re.fullmatch("[a-f0-9]{40}", commit):
        raise ValueError("Missing official commit")
    if not (CACHE / "node_modules").is_dir() or not (CACHE / "typescript").is_dir():
        raise RuntimeError("Missing build cache under " + str(CACHE))
    archive = source_archive(commit, work)
    with tarfile.open(archive) as source:
        if source.pax_headers.get("comment") != commit:
            raise ValueError("Unexpected source revision")
        source.extractall(work / "source", filter="data")
    tree, = (work / "source").iterdir()
    if json.loads((tree / "package.json").read_text())["version"] != meta["version"]:
        raise ValueError("Version mismatch")
    run("/usr/bin/git", "apply", BASE / "abyss.patch", cwd=tree)
    # The source archive lacks the Git metadata read by Orca's build identity helper.
    run("/usr/bin/git", "init", "-q", cwd=tree)
    (tree / ".git/HEAD").write_text(commit + "\n")
    (tree / "node_modules").symlink_to(CACHE / "node_modules")
    run("node", "node_modules/electron-vite/bin/electron-vite.js", "build", cwd=tree, timeout=600)
    staged = tree / "Orca.app"
    run("/bin/cp", "-cR", app, staged)
    verify(staged, official=True)
    run("node", BASE / "repackage.cjs", cwd=tree, extra={
        "NODE_PATH": str(CACHE / "node_modules"),
        "ABYSS_TYPESCRIPT": str(CACHE / "typescript"),
        "ABYSS_ORCA_CACHE": str(CACHE),
    })
    run("/usr/bin/codesign", "--force", "--sign", signing_identity(), "--preserve-metadata=identifier,entitlements",
        "--timestamp=none", staged)
    verify(staged)
    smoke(staged, work)
    return staged


def swap(first, second):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(first / "Contents"), os.fsencode(second / "Contents"), 2):
        raise OSError(ctypes.get_errno(), "Atomic bundle exchange failed")


def update(app, digest):
    prepared = CACHE / "prepared.noindex" / digest
    if not prepared.exists():
        prepared.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=CACHE) as directory:
            built = build(app, Path(directory))
            built.rename(prepared)
    if running():
        return None
    verify(prepared)
    patched = identity(prepared)
    backup = CACHE / "backups.noindex" / digest / "Orca.app"
    backup.parent.mkdir(parents=True, exist_ok=True)
    if not backup.exists():
        run("/bin/cp", "-cR", app, backup)
    verify(backup, official=True)
    verify(app, official=True)
    if identity(backup) != digest or identity(app) != digest or running():
        raise Deferred("Orca changed or reopened before install")
    swap(app, prepared)
    try:
        verify(app)
        if identity(app) != patched or identity(prepared) != digest:
            raise RuntimeError("Unexpected installed archive")
    except BaseException:
        swap(app, prepared)
        raise
    shutil.rmtree(prepared)
    return patched


def main():
    os.umask(0o077)
    CACHE.mkdir(parents=True, exist_ok=True)
    with (CACHE / "job.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if not APP.exists() or APP.is_symlink() or (APP / "Contents").is_symlink():
            return
        digest = identity(APP)
        state = CACHE / "installed"
        if state.exists() and state.read_text().strip() == digest:
            return
        prepared = CACHE / "prepared.noindex" / digest
        if prepared.exists() and running():
            return
        failed = CACHE / "last-attempt"
        if failed.exists() and failed.read_text().strip() == digest and time.time() - failed.stat().st_mtime < 3600:
            return
        failed.write_text(digest)
        print(time.ctime(), "Checking Orca", digest, flush=True)
        try:
            result = update(APP, digest)
        except Deferred as error:
            failed.unlink(missing_ok=True)
            print(time.ctime(), "Deferred:", error, flush=True)
            return
        failed.unlink(missing_ok=True)
        if result is None:
            print(time.ctime(), "Prepared. Waiting for Orca to quit.", flush=True)
            return
        state.write_text(result + "\n")
        print(time.ctime(), "Abyss installed", flush=True)


if __name__ == "__main__":
    main()
