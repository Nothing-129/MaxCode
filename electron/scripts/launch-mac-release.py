"""Start one isolated Mac build independently of the invoking terminal."""
import fcntl
import os
from pathlib import Path
import subprocess
import sys


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Expected JOB_ID or --probe")
    job = sys.argv[1]
    if job != "--probe" and not (job.isascii() and job.isdecimal() and int(job) > 0):
        raise SystemExit("Expected a positive GitHub job ID or --probe")

    root = Path(__file__).resolve().parents[2]
    os.chdir(root)
    os.umask(0o077)
    folder = root / ".git" / "maxcode-vm"
    controller = folder / "lifecycle.py"
    if not controller.is_file():
        raise SystemExit("Missing isolated VM controller")
    if job != "--probe" and subprocess.check_output(["git", "status", "--porcelain"]):
        raise SystemExit("Clean checkout required")

    # Hold a separate launch lock across exec. The controller also checks its
    # shared lifecycle lock and validates the job again before registration.
    log = folder / f"release-{job.lstrip('-')}.log"
    args = ["--probe"] if job == "--probe" else ["--job", job]
    with (folder / "release.lock").open("a") as lock, log.open("ab") as output:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Mac release already running")
        proc = subprocess.Popen(
            ["/usr/bin/caffeinate", "-i", sys.executable, "-Bu", controller, *args],
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            pass_fds=(lock.fileno(),),
        )
        print(f"Started controller PID {proc.pid}. Check {log} and GitHub for status.")


if __name__ == "__main__":
    main()
