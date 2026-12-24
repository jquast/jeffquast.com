#!/usr/bin/env python3
"""Publish the best and worst classic cities into this article.

Runs ``just classic-bestscore``, ``just classic-bigpop``,
``just classic-badscore`` and ``just classic-badpop`` in the Micropolis
Perfect City repository, copies the six cities the article shows into
``cities/``, measures them on one twelve-seed, twenty-year run, and
rewrites the two tables, the figure caption, the city links and the
embed's city list.  The minified embed is rebuilt with esbuild and Hugo
is run last.

    ./update-cities.py
    ./update-cities.py --skip-solve      reuse the current solver outputs
    ./update-cities.py --no-build        leave the site unbuilt
    ./update-cities.py --watch           republish when a solver writes

``--watch`` is what ``tox -e develop`` runs: it polls the files the
solvers write and republishes when one changes, so a ``just
classic-bigpop`` or ``just classic-bestscore`` in another terminal lands
in the page without further steps.

The project is found at ``$MICROPOLIS_PERFECT_CITY`` or beside the site.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SITE = HERE.parents[2]
PROJECT = next(
    (path for path in (
        Path(os.environ["MICROPOLIS_PERFECT_CITY"])
        if os.environ.get("MICROPOLIS_PERFECT_CITY") else None,
        SITE.parent / "micropolis-perfect-city",
        Path.home() / "Code/micropolis-perfect-city",
    ) if path is not None and (path / "justfile").is_file()),
    None,
)
if PROJECT is None:
    sys.exit("update-cities: set MICROPOLIS_PERFECT_CITY to the project root")

VENV = PROJECT / "runs/venv/bin/python"
BASELINE = PROJECT / "experiments/baseline.py"
BESTSCORE = PROJECT / "runs/bestscore/shipped"
BIGPOP = PROJECT / "runs/bigpop-classic/top"
BADSCORE = PROJECT / "runs/classic-badscore/badscore.cty"
BADPOP = PROJECT / "runs/classic-badpop/top"
VERIFY = Path(tempfile.gettempdir()) / "jeffquast-classic-verify.csv"

NAMES = ("bigpop1", "bigpop2", "badpop3", "badpop4",
         "bigscore5", "badscore6")
ROLES = {
    "bigpop1": ("pop", 1, "just classic-bigpop"),
    "bigpop2": ("pop", 2, "just classic-bigpop"),
    "badpop3": ("pop", 3, "just classic-badpop"),
    "badpop4": ("pop", 4, "just classic-badpop"),
    "bigscore5": ("score", 1, "just classic-bestscore"),
    "badscore6": ("minscore", 1, "just classic-badscore"),
}

POP_WIDTHS = (10, 10, 5, 3, 5, 9, 11)
POP_ALIGNS = ("l", "r", "r", "r", "r", "r", "r")
SCORE_WIDTHS = (12, 5, 10, 5, 10, 12)
SCORE_ALIGNS = ("l", "r", "r", "r", "r", "r")

FIGCAPTION = """<figcaption>Figure 1. Six algorithmically generated cities: four
   population cities, the two highest (bigpop1, bigpop2) and the two lowest
   (badpop3, badpop4), then the two score cities, the best (bigscore5) and
   the parks and fountains solved for the score's floor (badscore6).</figcaption>"""


def run(command, cwd=None, quiet=False):
    if not quiet:
        print("+ " + " ".join(str(part) for part in command), flush=True)
    kwargs = {"cwd": cwd, "text": True}
    if quiet:
        kwargs.update(capture_output=True)
    done = subprocess.run([str(part) for part in command], check=True,
                          **kwargs)
    return done.stdout or ""


def run_just(name, args):
    command = ["just", name]
    if args.effort is not None and name != "classic-badscore":
        command += ["--effort", str(args.effort)]
    run(command, cwd=PROJECT)


def read_rows(path):
    with open(path) as handle:
        return list(csv.DictReader(handle))


def best_score_city():
    verify = BESTSCORE / "verify.csv"
    if not verify.is_file():
        return None
    by_map = {}
    for row in read_rows(verify):
        by_map.setdefault(row["map"], []).append(int(row["score"]))
    if not by_map:
        return None
    name = max(by_map, key=lambda key: statistics.median(by_map[key]))
    city = BESTSCORE / (name + ".cty")
    return city if city.is_file() else None


def top_pair(directory):
    if not directory.is_dir():
        return []
    return sorted(directory.glob("poptop*.cty"))[:2]


def choose(name, primary, skip_solve):
    if primary is not None and Path(primary).is_file():
        return Path(primary)
    fallback = HERE / "cities" / (name + ".cty")
    if skip_solve and fallback.is_file():
        return fallback
    raise SystemExit(
        "update-cities: no source for %s; run its just target or pass "
        "--skip-solve to keep the current city" % name)


def sources(args):
    best = best_score_city()
    pop = top_pair(BIGPOP)
    badpop = top_pair(BADPOP)
    return {
        "bigpop1": choose("bigpop1", pop[0] if len(pop) > 0 else None,
                          args.skip_solve),
        "bigpop2": choose("bigpop2", pop[1] if len(pop) > 1 else None,
                          args.skip_solve),
        "badpop3": choose("badpop3", badpop[0] if len(badpop) > 0 else None,
                          args.skip_solve),
        "badpop4": choose("badpop4", badpop[1] if len(badpop) > 1 else None,
                          args.skip_solve),
        "bigscore5": choose("bigscore5", best, args.skip_solve),
        "badscore6": choose("badscore6", BADSCORE, args.skip_solve),
    }


def measure(cities, jobs):
    if VERIFY.is_file():
        VERIFY.unlink()
    command = [VENV, BASELINE,
               "--seeds", "12", "--years", "20", "--window", "5",
               "--rules", "classic", "--metric", "score",
               "--jobs", str(jobs), "--out", str(VERIFY)]
    command += [cities[name] for name in NAMES]
    run(command, cwd=PROJECT, quiet=True)
    rows = read_rows(VERIFY)
    by_map = {}
    for row in rows:
        by_map.setdefault(row["map"], []).append(row)
    stats = {}
    for name in NAMES:
        group = by_map.get(name)
        if not group:
            raise SystemExit("update-cities: %s is missing from %s"
                             % (name, VERIFY))
        def median(key, kind=int):
            return kind(statistics.median(int(row[key]) for row in group))
        stats[name] = {
            "score": median("score", float),
            "citypop": median("citypop"),
            "tax": median("tax"),
            "crime": median("crime"),
            "pollution": median("pollution"),
            "landValue": median("landValue"),
            "unemployment": median("unemployment"),
            "cashflow": median("cashflow"),
            "traffic": median("traffic"),
            "solvent": sum(1 for row in group if int(row["cashflow"]) >= 0),
            "seeds": len(group),
        }
    return stats


def grid(headers, rows, widths, aligns):
    def line(values):
        return "  ".join(
            (str(value).ljust(width) if align == "l"
             else str(value).rjust(width))
            for value, width, align in zip(values, widths, aligns))
    rule = "  ".join("-" * width for width in widths)
    heavy = "  ".join("=" * width for width in widths)
    return "\n".join([heavy, line(headers), heavy]
                     + [line(row) for row in rows] + [heavy])


def rewrite_block(text, begin, end, body):
    pattern = re.compile(re.escape(begin) + r".*?" + re.escape(end), re.S)
    if not pattern.search(text):
        raise SystemExit("update-cities: no %s block" % begin)
    return pattern.sub(begin + "\n\n" + body + "\n\n" + end, text)


def table_blocks(stats):
    pop_rows = []
    for name in NAMES[:4]:
        value = stats[name]
        pop_rows.append([
            name + "_", f"{value['citypop']:,}", f"{value['score']:.1f}",
            "%d%%" % value["tax"], value["crime"], value["pollution"],
            f"{value['cashflow']:+,}"])
    pop = grid(("city", "population", "score", "tax", "crime", "pollution",
                "cash / year"), pop_rows, POP_WIDTHS, POP_ALIGNS)
    score_rows = []
    for name in NAMES[4:]:
        value = stats[name]
        score_rows.append([
            name + "_", f"{value['score']:.1f}", f"{value['citypop']:,}",
            value["crime"], value["landValue"], value["unemployment"]])
    score = grid(("city", "score", "population", "crime", "land value",
                  "unemployment"), score_rows, SCORE_WIDTHS, SCORE_ALIGNS)
    return pop, score


def rewrite_page(stats):
    page = HERE / "index.rst"
    text = page.read_text()
    pop, score = table_blocks(stats)
    text = rewrite_block(text, ".. BEGIN POP TABLE", ".. END POP TABLE", pop)
    text = rewrite_block(text, ".. BEGIN SCORE TABLE", ".. END SCORE TABLE",
                         score)
    text = re.sub(r"<figcaption>.*?</figcaption>", FIGCAPTION, text, flags=re.S)
    links = "\n".join(".. _%s: cities/%s.cty" % (name, name)
                      for name in sorted(NAMES))
    text = rewrite_block(text, ".. BEGIN CITY LINKS", ".. END CITY LINKS",
                         links)
    page.write_text(text)


def rewrite_embed():
    source = SITE / "src/simcity-embed.js"
    text = source.read_text()
    body = "const CITIES = [\n" + "".join(
        '  "%s.cty",\n' % name for name in NAMES) + "];"
    pattern = re.compile(r"const CITIES = \[.*?\];", re.S)
    if not pattern.search(text):
        raise SystemExit("update-cities: no CITIES list in %s" % source)
    source.write_text(pattern.sub(body, text, count=1))
    run(["npx", "--yes", "esbuild", source, "--minify",
         "--target=es2022",
         "--outfile=" + str(HERE / "simcity-embed.js")],
        cwd=SITE)
    digest = hashlib.sha256(
        (HERE / "simcity-embed.js").read_bytes()).hexdigest()[:8]
    page = HERE / "index.rst"
    text = page.read_text()
    text = re.sub(r"(simcity-embed\.js\?v=)[0-9a-f]+",
                  lambda found: found.group(1) + digest, text)
    page.write_text(text)


def write_manifest(stats):
    rows = []
    for name in NAMES:
        objective, rank, source = ROLES[name]
        value = stats[name]
        rows.append({
            "file": name + ".cty",
            "source": source,
            "objective": objective,
            "rank_in_objective": rank,
            "score": value["score"],
            "citypop": value["citypop"],
            "tax": value["tax"],
            "crime": value["crime"],
            "pollution": value["pollution"],
            "landvalue": value["landValue"],
            "traffic": value["traffic"],
            "unemployment": value["unemployment"],
            "cashflow": value["cashflow"],
            "seeds": value["seeds"],
            "solvent": value["solvent"],
            "window": 5,
        })
    (HERE / "cities" / "manifest.json").write_text(
        json.dumps(rows, indent=1) + "\n")


def publish(args):
    if not args.skip_solve:
        for target in ("classic-bestscore", "classic-bigpop",
                       "classic-badscore", "classic-badpop"):
            run_just(target, args)
    cities = sources(args)
    out = HERE / "cities"
    out.mkdir(exist_ok=True)
    for stale in out.glob("*.cty"):
        if stale.stem not in NAMES:
            stale.unlink()
    for name in NAMES:
        source = cities[name]
        dest = out / (name + ".cty")
        if source.resolve() != dest.resolve():
            shutil.copyfile(source, dest)
    published = {name: out / (name + ".cty") for name in NAMES}
    stats = measure(published, args.jobs)
    write_manifest(stats)
    rewrite_page(stats)
    rewrite_embed()
    if not args.no_build:
        run(["hugo", "--theme=hugo-hikari-theme", "-d", "upload", "-F"],
            cwd=SITE, quiet=True)
    for name in NAMES:
        value = stats[name]
        print("%-10s %10s  score %6.1f  crime %3d  pollution %3d  "
              "land %3d  unemp %4d"
              % (name, f"{value['citypop']:,}", value["score"],
                 value["crime"], value["pollution"], value["landValue"],
                 value["unemployment"]))
    return NAMES


def fingerprint():
    files = []
    for root in (BESTSCORE, BIGPOP, BADSCORE.parent, BADPOP):
        if root.is_dir():
            files += [path for path in root.rglob("*")
                      if path.suffix in (".cty", ".csv", ".json")]
        elif root.is_file():
            files.append(root)
    return tuple((str(path), path.stat().st_mtime_ns, path.stat().st_size)
                 for path in sorted(files) if path.exists())


def watch(args, seconds):
    last = None
    print("watching classic solver outputs every %gs" % seconds, flush=True)
    while True:
        stamp = fingerprint()
        if stamp != last:
            last = stamp
            try:
                publish(args)
            except (SystemExit, subprocess.CalledProcessError) as err:
                print("update-cities: %s" % err, file=sys.stderr, flush=True)
        time.sleep(seconds)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--skip-solve", action="store_true",
                    help="use the solver outputs already on disk")
    ap.add_argument("--no-build", action="store_true",
                    help="do not run hugo")
    ap.add_argument("--watch", action="store_true",
                    help="republish whenever a solver refreshes its output")
    ap.add_argument("--interval", type=float, default=5.0,
                    help="seconds between polls under --watch")
    ap.add_argument("--effort", type=int, default=None,
                    help="effort passed to classic-bestscore and classic-bigpop")
    ap.add_argument("--jobs", type=int, default=6,
                    help="measurement jobs")
    args = ap.parse_args()
    if not args.watch:
        publish(args)
    else:
        watch(args, args.interval)


if __name__ == "__main__":
    main()
