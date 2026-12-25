#!/usr/bin/env python3
"""Build a compact full-site VNDB <-> Steam AppID static index for GitHub Pages.

Combines VNDB's official daily public database dump (ODbL / DbCL, zero API quota)
with a tiny incremental VNDB Kana API delta (id > max_rid) so even same-day Steam
releases are covered. Designed to run in GitHub Actions alongside refresh_live_overlay.py.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.request

try:
    import certifi
    SSL_CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:
    SSL_CTX = ssl.create_default_context()

CST = timezone(timedelta(hours=8))
BOT_UA = "GameArchiveVndbIndex/1.0 (+https://dtq1997.github.io/game-archive/)"
VNDB_DUMP_URL = "https://dl.vndb.org/dump/vndb-db-latest.tar.zst"
STEAM_URL_RE = re.compile(r"store\.steampowered\.com/app/(\d+)")

FORBIDDEN_PATTERNS = [
    re.compile(r"7656119\d{10}"),
    re.compile(r"gh[opsu]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"/Users/[A-Za-z0-9._-]+"),
] + [
    re.compile(re.escape(tok.strip()))
    for tok in os.environ.get("EXTRA_PRIVATE_TOKENS", "").split(",")
    if len(tok.strip()) >= 5
]


def now_iso() -> str:
    return datetime.now(CST).isoformat(timespec="seconds")


def hours_since(iso_str: str | None) -> float:
    if not iso_str:
        return 1e9
    try:
        dt = datetime.fromisoformat(iso_str)
        return (datetime.now(CST) - dt).total_seconds() / 3600.0
    except Exception:
        return 1e9


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def privacy_audit(text: str) -> None:
    for idx, pat in enumerate(FORBIDDEN_PATTERNS):
        if pat.search(text):
            raise RuntimeError(f"PRIVACY GUARD FAILED on vndb_steam_index (rule #{idx})")


def load_release_kind_hints(releases_path: Path | None, releases_url: str | None = None) -> dict[str, int]:
    """Extract non-game Steam AppID kind hints (1=dlc, 2=music, 3=demo) from releases.json."""
    hints: dict[str, int] = {}
    doc = None
    if releases_path and releases_path.is_file():
        try:
            doc = json.loads(releases_path.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"  [vndb_index] Warning loading local releases kind hints: {exc}", flush=True)
    elif releases_url:
        try:
            req = urllib.request.Request(releases_url, headers={"User-Agent": BOT_UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, context=SSL_CTX, timeout=30) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                    raw = gzip.decompress(raw)
                doc = json.loads(raw.decode("utf-8", errors="replace"))
        except Exception as exc:
            print(f"  [vndb_index] Warning fetching remote releases kind hints: {exc}", flush=True)
    if not isinstance(doc, dict):
        return hints
    try:
        kinds = doc.get("kinds") or []
        kind_code_map = {
            "dlc_substantive": 1,
            "dlc_minor": 1,
            "soundtrack": 2,
            "demo": 3,
        }
        for row in doc.get("items") or ():
            if row[0] == 0 and str(row[1]).isdigit():
                k_idx = int(row[2])
                k_name = kinds[k_idx] if 0 <= k_idx < len(kinds) else ""
                mapped = kind_code_map.get(k_name)
                if mapped:
                    hints[str(row[1])] = mapped
    except Exception as exc:
        print(f"  [vndb_index] Warning parsing releases kind hints: {exc}", flush=True)
    return hints


def extract_from_tar_zst(archive_path: Path) -> tuple[dict[str, list], set[int], int, int]:
    """Single-pass extraction of db/extlinks, db/releases_extlinks, db/releases_vn."""
    if not shutil.which("tar"):
        raise RuntimeError("tar not found")
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        cmd = [
            "tar", "--zstd", "-xf", str(archive_path),
            "-C", tmpdir,
            "db/extlinks", "db/releases_extlinks", "db/releases_vn",
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        steam_link_to_app: dict[str, int] = {}
        with (tmp / "db/extlinks").open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 3 and parts[1] == "steam" and parts[2].isdigit():
                    steam_link_to_app[parts[0]] = int(parts[2])

        rid_to_apps: dict[int, set[int]] = {}
        max_rid = 0
        with (tmp / "db/releases_extlinks").open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 2 and parts[0].startswith("r") and parts[0][1:].isdigit():
                    rn = int(parts[0][1:])
                    if rn > max_rid:
                        max_rid = rn
                    aid = steam_link_to_app.get(parts[1])
                    if aid is not None:
                        rid_to_apps.setdefault(rn, set()).add(aid)

        vn_rel_map: dict[int, dict[int, set[int]]] = {}
        trial_apps: set[int] = set()
        non_trial_apps: set[int] = set()
        max_vid = 0
        with (tmp / "db/releases_vn").open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 3:
                    continue
                r_s, v_s, rtype = parts[0], parts[1], parts[2]
                if v_s.startswith("v") and v_s[1:].isdigit():
                    vn = int(v_s[1:])
                    if vn > max_vid:
                        max_vid = vn
                    if r_s.startswith("r") and r_s[1:].isdigit():
                        rn = int(r_s[1:])
                        apps = rid_to_apps.get(rn)
                        if apps:
                            vn_rel_map.setdefault(vn, {}).setdefault(rn, set()).update(apps)
                            if rtype == "trial":
                                trial_apps.update(apps)
                            else:
                                non_trial_apps.update(apps)

    vn_out: dict[str, list] = {}
    for vn, rels in sorted(vn_rel_map.items()):
        vn_out[str(vn)] = [[rn, sorted(aids)] for rn, aids in sorted(rels.items())]
    pure_trial_apps = trial_apps - non_trial_apps
    return vn_out, pure_trial_apps, max_vid, max_rid


def download_vndb_dump(dest: Path) -> None:
    req = urllib.request.Request(VNDB_DUMP_URL, headers={"User-Agent": BOT_UA})
    with urllib.request.urlopen(req, context=SSL_CTX, timeout=120) as resp:
        with dest.open("wb") as out_fh:
            shutil.copyfileobj(resp, out_fh, length=1024 * 1024)


def apply_kana_incremental_delta(
    vn_out: dict[str, list],
    pure_trial_apps: set[int],
    max_vid: int,
    max_rid: int,
    max_pages: int = 15,
) -> tuple[int, int, int]:
    """Fetch any Steam releases added after max_rid via VNDB Kana API."""
    if max_rid <= 0:
        return max_vid, max_rid, 0

    added_releases = 0
    new_max_vid = max_vid
    new_max_rid = max_rid

    for page in range(1, max_pages + 1):
        body = json.dumps({
            "filters": ["and", ["extlink", "=", "steam"], ["id", ">", f"r{max_rid}"]],
            "fields": "id, vns{id, rtype}, extlinks{name,id,url}",
            "sort": "id",
            "results": 100,
            "page": page,
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://api.vndb.org/kana/release",
            data=body,
            headers={"User-Agent": BOT_UA, "Content-Type": "application/json", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, context=SSL_CTX, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
        except Exception as exc:
            print(f"  [vndb_index] Incremental Kana delta stopped at page {page}: {exc}", flush=True)
            break

        results = data.get("results") if isinstance(data, dict) else None
        if not isinstance(results, list) or not results:
            break

        for rel in results:
            r_s = str(rel.get("id") or "")
            if not (r_s.startswith("r") and r_s[1:].isdigit()):
                continue
            rn = int(r_s[1:])
            if rn > new_max_rid:
                new_max_rid = rn
            aids: set[int] = set()
            for el in rel.get("extlinks") or ():
                if el.get("name") == "steam" and str(el.get("id") or "").isdigit():
                    aids.add(int(el["id"]))
                elif isinstance(el.get("url"), str):
                    m = STEAM_URL_RE.search(el["url"])
                    if m:
                        aids.add(int(m.group(1)))
            if not aids:
                continue
            added_releases += 1
            aids_sorted = sorted(aids)
            for vobj in rel.get("vns") or ():
                v_s = str(vobj.get("id") or "")
                if not (v_s.startswith("v") and v_s[1:].isdigit()):
                    continue
                vn_num = int(v_s[1:])
                if vn_num > new_max_vid:
                    new_max_vid = vn_num
                v_key = str(vn_num)
                existing = vn_out.setdefault(v_key, [])
                merged = False
                for entry in existing:
                    if entry[0] == rn:
                        entry[1] = sorted(set(entry[1]) | aids)
                        merged = True
                        break
                if not merged:
                    existing.append([rn, aids_sorted])
                if vobj.get("rtype") == "trial":
                    pure_trial_apps.update(aids)
                else:
                    pure_trial_apps.difference_update(aids)

        if not data.get("more"):
            break
        time.sleep(0.55)

    return new_max_vid, new_max_rid, added_releases


def build_index(
    out_path: Path,
    prev_path: Path | None = None,
    releases_path: Path | None = None,
    releases_url: str | None = None,
    local_dump: Path | None = None,
    force_dump: bool = False,
) -> dict:
    prev_doc: dict | None = None
    for cand in (prev_path, out_path):
        if cand and cand.is_file():
            try:
                loaded = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(loaded, dict) and isinstance(loaded.get("vn"), dict) and len(loaded["vn"]) >= 5000:
                    prev_doc = loaded
                    break
            except Exception:
                pass

    vn_out: dict[str, list] | None = None
    pure_trial_apps: set[int] = set()
    max_vid = 0
    max_rid = 0
    dump_updated_at = None

    need_dump = (
        force_dump
        or prev_doc is None
        or (local_dump is not None and local_dump.is_file())
        or hours_since(prev_doc.get("dump_updated_at")) >= 20.0
    )

    if need_dump:
        t0 = time.monotonic()
        try:
            if local_dump and local_dump.is_file():
                print(f"[vndb_index] Parsing local VNDB dump {local_dump.name}...", flush=True)
                vn_out, pure_trial_apps, max_vid, max_rid = extract_from_tar_zst(local_dump)
            else:
                print(f"[vndb_index] Downloading daily VNDB dump {VNDB_DUMP_URL}...", flush=True)
                with tempfile.TemporaryDirectory() as dl_dir:
                    dump_file = Path(dl_dir) / "vndb-db-latest.tar.zst"
                    download_vndb_dump(dump_file)
                    vn_out, pure_trial_apps, max_vid, max_rid = extract_from_tar_zst(dump_file)
            dump_updated_at = now_iso()
            print(
                f"  [vndb_index] Dump parsed in {time.monotonic() - t0:.1f}s: "
                f"vns={len(vn_out)}, max_vid=v{max_vid}, max_rid=r{max_rid}",
                flush=True,
            )
        except Exception as exc:
            print(f"  [vndb_index] Warning: dump refresh failed ({exc}); falling back to prev index.", flush=True)
            vn_out = None

    if vn_out is None:
        if prev_doc is None:
            raise RuntimeError("No VNDB dump available and no valid previous vndb_steam_index.json")
        vn_out = {str(k): [list(x) for x in v] for k, v in prev_doc["vn"].items()}
        max_vid = int(prev_doc.get("max_vid") or 0)
        max_rid = int(prev_doc.get("max_rid") or 0)
        dump_updated_at = prev_doc.get("dump_updated_at") or prev_doc.get("updated_at")
        for aid_s, k_val in (prev_doc.get("k") or {}).items():
            if k_val == 3 and str(aid_s).isdigit():
                pure_trial_apps.add(int(aid_s))

    max_vid, max_rid, delta_cnt = apply_kana_incremental_delta(vn_out, pure_trial_apps, max_vid, max_rid)
    if delta_cnt:
        print(f"  [vndb_index] Applied +{delta_cnt} incremental Steam releases -> max_vid=v{max_vid}, max_rid=r{max_rid}", flush=True)

    # Collect unique Steam AppIDs & Release count
    all_apps: set[int] = set()
    all_rids: set[int] = set()
    for rels in vn_out.values():
        for rn, aids in rels:
            all_rids.add(int(rn))
            for a in aids:
                all_apps.add(int(a))

    # Build compact non-game kind map ("k"): 1=dlc, 2=music, 3=demo (only for Steam apps in this index)
    rel_hints = load_release_kind_hints(releases_path, releases_url=releases_url)
    kind_map: dict[str, int] = {}
    for aid in sorted(all_apps):
        aid_s = str(aid)
        if aid_s in rel_hints:
            kind_map[aid_s] = rel_hints[aid_s]
        elif aid in pure_trial_apps:
            kind_map[aid_s] = 3

    payload = {
        "v": 1,
        "updated_at": now_iso(),
        "dump_updated_at": dump_updated_at or now_iso(),
        "max_vid": max_vid,
        "max_rid": max_rid,
        "stats": {
            "vns": len(vn_out),
            "releases": len(all_rids),
            "apps": len(all_apps),
            "kind_hints": len(kind_map),
        },
        "vn": vn_out,
        "k": kind_map,
    }

    txt = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    privacy_audit(txt)
    atomic_write(out_path, txt)
    print("VNDB Steam index build COMPLETE:", json.dumps(payload["stats"], ensure_ascii=False), flush=True)
    return payload["stats"]


def main() -> int:
    ap = argparse.ArgumentParser(description="Build compact full-site VNDB <-> Steam AppID static index.")
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent.parent / "data/vndb_steam_index.json")
    ap.add_argument("--prev", type=Path, default=None)
    ap.add_argument("--releases", type=Path, default=None)
    ap.add_argument("--releases-url", type=str, default=None)
    ap.add_argument("--local-dump", type=Path, default=None)
    ap.add_argument("--force-dump", action="store_true")
    args = ap.parse_args()
    build_index(
        out_path=args.out,
        prev_path=args.prev,
        releases_path=args.releases,
        releases_url=args.releases_url,
        local_dump=args.local_dump,
        force_dump=args.force_dump,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
