#!/usr/bin/python3
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path


USER_DATA = Path(__file__).resolve().parent
SNAPSHOT = USER_DATA / "gnome-shortcuts.json"
LOG = USER_DATA / "gnome-shortcut-recovery.log"


def log_failure(error):
    with LOG.open("a", encoding="utf-8") as log:
        log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {error}\n")
    os.chmod(LOG, 0o600)


def restore():
    try:
        with SNAPSHOT.open(encoding="utf-8") as snapshot_file:
            snapshot = json.load(snapshot_file)
    except FileNotFoundError:
        return

    if (
        not isinstance(snapshot, dict)
        or snapshot.get("version") != 1
        or not isinstance(snapshot.get("bindings"), list)
    ):
        raise ValueError("The saved GNOME shortcut state is invalid.")

    for binding in snapshot["bindings"]:
        if (
            not isinstance(binding, dict)
            or not isinstance(binding.get("schema"), str)
            or not re.fullmatch(r"org\.gnome(?:\.[a-z0-9-]+)+", binding["schema"])
            or not isinstance(binding.get("key"), str)
            or not re.fullmatch(r"[a-z0-9-]+", binding["key"])
            or not isinstance(binding.get("original"), str)
        ):
            raise ValueError("The saved GNOME shortcut state contains an invalid binding.")

    failures = []
    for binding in snapshot["bindings"]:
        try:
            subprocess.run(
                ["gsettings", "set", binding["schema"], binding["key"], binding["original"]],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
        except subprocess.CalledProcessError as error:
            message = error.stderr.strip() or str(error)
            failures.append(f"{binding['schema']}.{binding['key']}: {message}")

    if failures:
        raise RuntimeError(f"Failed to restore GNOME shortcuts: {'; '.join(failures)}")

    SNAPSHOT.unlink(missing_ok=True)


def process_start_time(pid):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    fields_after_command = stat[stat.rfind(")") + 2 :].split()
    if len(fields_after_command) <= 19:
        raise ValueError(f"Could not read the start time for process {pid}.")
    return fields_after_command[19]


def watch_process(pid, expected_start_time):
    while process_start_time(pid) == expected_start_time:
        time.sleep(0.5)
    restore()


def main():
    if len(sys.argv) == 1:
        restore()
        return
    if len(sys.argv) == 2 and sys.argv[1] == "--restore":
        restore()
        return
    if len(sys.argv) == 4 and sys.argv[1] == "--watch":
        watch_process(int(sys.argv[2]), sys.argv[3])
        return
    raise ValueError("Invalid GNOME shortcut recovery arguments.")


try:
    main()
except Exception as error:
    log_failure(error)
    raise
