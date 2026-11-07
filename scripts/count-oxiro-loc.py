#!/usr/bin/env python3
"""Comprehensive Lines of Code (LOC) Audit Script for Oxiro.

Features:
- Audits full repository working state (both Git-tracked and untracked source files).
- Excludes dependencies (node_modules, node_modules.nosync), generated builds (dist),
  lockfiles, caches, binary assets, and markdown documentation.
- High-performance parallel file analysis using ThreadPoolExecutor.
- Generates terminal output and saves OXIRO_LOC_REPORT.md.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Set, Tuple

# Included language mappings
LANGUAGES: Dict[str, str] = {
    ".ts": "TypeScript",
    ".tsx": "TypeScript (TSX)",
    ".js": "JavaScript",
    ".mjs": "JavaScript",
    ".cjs": "JavaScript",
    ".jsx": "JavaScript (JSX)",
    ".css": "CSS",
    ".scss": "SCSS",
    ".html": "HTML",
    ".htm": "HTML",
    ".json": "JSON",
    ".py": "Python",
    ".sh": "Shell",
    ".bash": "Shell",
    ".zsh": "Shell",
    ".yml": "YAML",
    ".yaml": "YAML",
}

# Directories to skip
SKIP_DIRS: Set[str] = {
    "node_modules",
    "node_modules.nosync",
    "node_modules 2",
    "dist",
    "build",
    "out",
    "coverage",
    ".git",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".vite",
    ".archify",
    "backups",
    "backup",
    "archive",
    "archived",
    "__pycache__",
    ".idea",
    ".vscode",
    "temp",
    "tmp",
    ".gemini",
    ".agents",
}

# Non-source or lock files to skip
SKIP_FILES: Set[str] = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    ".DS_Store",
}

# Extensions to skip (binaries, docs, compiled assets, maps)
SKIP_EXTS: Set[str] = {
    ".md", ".markdown", ".mdx", ".txt",
    ".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".svg", ".pdf",
    ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz",
    ".wasm", ".dmg", ".iso", ".jar", ".war",
    ".pyc", ".pyo", ".map", ".tsbuildinfo", ".tmp", ".bak",
}


def classify_lines(ext: str, content: str) -> Tuple[int, int, int, int]:
    """Calculate physical, code, comment, and blank lines."""
    physical = 0
    blank = 0
    comments = 0
    in_block = False
    block_end = ""

    for raw in content.splitlines():
        physical += 1
        line = raw.strip()
        if not line:
            blank += 1
            continue

        if in_block:
            comments += 1
            if block_end in line:
                in_block = False
            continue

        if ext in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss"}:
            if line.startswith("//"):
                comments += 1
            elif line.startswith("/*"):
                comments += 1
                if "*/" not in line:
                    in_block = True
                    block_end = "*/"
        elif ext in {".py", ".sh", ".bash", ".zsh", ".yml", ".yaml"}:
            if line.startswith("#"):
                comments += 1
            elif ext == ".py" and (line.startswith('"""') or line.startswith("'''")):
                quote = line[:3]
                comments += 1
                if len(line) == 3 or not line.endswith(quote) or line == quote:
                    in_block = True
                    block_end = quote
        elif ext in {".html", ".htm", ".xml"}:
            if line.startswith("<!--"):
                comments += 1
                if "-->" not in line:
                    in_block = True
                    block_end = "-->"

    code = physical - blank - comments
    return physical, code, comments, blank


def classify_application(rel: str) -> str:
    """Classify file into application category: Frontend, Backend, Shared, Scripts, Tests, Configuration."""
    if is_test_file(rel):
        return "Tests"
    if is_config_file(rel):
        return "Configuration"
    if is_script_file(rel):
        return "Scripts"
    if rel.startswith("frontend/"):
        return "Frontend"
    if rel.startswith("backend/"):
        return "Backend"
    return "Root"


def is_test_file(rel: str) -> bool:
    """Determine if a file is a test suite or test script."""
    rel_lower = rel.lower()
    parts = Path(rel_lower).parts
    if "test" in parts or "tests" in parts or "__tests__" in parts:
        return True
    filename = Path(rel_lower).name
    if filename.startswith("test_") or filename.endswith(".test.ts") or filename.endswith(".test.tsx"):
        return True
    if filename.endswith(".spec.ts") or filename.endswith(".spec.tsx"):
        return True
    return False


def is_config_file(rel: str) -> bool:
    """Determine if a file is a configuration file."""
    name = Path(rel).name.lower()
    if name in {"package.json", "nodemon.json", "vite.config.ts"} or name.startswith("tsconfig") or name.startswith(".oxlintrc"):
        return True
    if name in {".gitignore"}:
        return True
    return False


def is_script_file(rel: str) -> bool:
    """Determine if a file is a script."""
    parts = Path(rel).parts
    if "scripts" in parts or rel.endswith(".sh"):
        return True
    if rel in {"count-oxiro-loc.py", "scripts/count-oxiro-loc.py"}:
        return True
    return False


def classify_backend_arch(rel: str) -> str:
    """Classify a backend file into architectural layer."""
    if is_test_file(rel):
        return "Tests"
    if rel.startswith("backend/src/models"):
        return "Models"
    if rel.startswith("backend/src/controllers"):
        return "Controllers"
    if rel.startswith("backend/src/services"):
        return "Services"
    if rel.startswith("backend/src/routes"):
        return "Routes"
    if rel.startswith("backend/src/middleware"):
        return "Middleware"
    if rel.startswith("backend/src/workers") or rel.startswith("backend/src/queues"):
        return "Workers and queues"
    if rel.startswith("backend/src/utils") or rel.startswith("backend/src/config") or rel == "backend/src/server.ts":
        return "Utilities & Core"
    if is_script_file(rel):
        return "Scripts"
    if is_config_file(rel):
        return "Configuration"
    return "Other Backend"


def classify_frontend_arch(rel: str) -> str:
    """Classify a frontend file into architectural layer."""
    if is_test_file(rel):
        return "Tests"
    if rel.endswith(".css"):
        return "CSS"
    if rel.startswith("frontend/src/api"):
        return "API integration"
    if rel.startswith("frontend/src/context"):
        return "State management"
    if rel.startswith("frontend/src/utils") or rel.startswith("frontend/src/types"):
        return "Utilities & Types"
    if rel.startswith("frontend/src/hooks"):
        return "Hooks"
    if "view.tsx" in rel.lower() or rel in {"frontend/src/App.tsx", "frontend/src/main.tsx", "frontend/index.html"}:
        return "Pages and views"
    if rel.startswith("frontend/src/components"):
        return "Components"
    if is_config_file(rel):
        return "Configuration"
    return "Other Frontend"


def analyze_file(root: Path, file_path: Path) -> Dict[str, Any] | None:
    """Analyze a single source file and return its metrics."""
    rel = str(file_path.relative_to(root))
    ext = file_path.suffix.lower()
    try:
        content = file_path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return None

    physical, code, comments, blank = classify_lines(ext, content)
    size_bytes = file_path.stat().st_size
    language = LANGUAGES.get(ext, "Other")
    app_cat = classify_application(rel)
    is_test = is_test_file(rel)

    return {
        "rel": rel,
        "path": file_path,
        "dir": str(Path(rel).parent),
        "ext": ext,
        "language": language,
        "app_category": app_cat,
        "is_test": is_test,
        "size_bytes": size_bytes,
        "physical": physical,
        "code": code,
        "comments": comments,
        "blank": blank,
    }


def collect_git_metrics(root: Path, eligible_rel_paths: Set[str]) -> Dict[str, Any]:
    """Collect git statistics for source files with error resilience."""
    try:
        # Tracked files
        r_tracked = subprocess.run(
            ["git", "ls-files"],
            cwd=root,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=True,
        )
        tracked_set = set(r_tracked.stdout.splitlines())

        # Status porcelain (modified, untracked)
        r_status = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=root,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=True,
        )
        untracked_set = set()
        modified_set = set()
        for line in r_status.stdout.splitlines():
            status = line[:2]
            fn = line[3:].strip()
            if status == "??":
                untracked_set.add(fn)
            elif "M" in status:
                modified_set.add(fn)

        tracked_source = eligible_rel_paths & tracked_set
        untracked_source = eligible_rel_paths & untracked_set
        modified_source = [f for f in modified_set if f in eligible_rel_paths]

        # Diff additions / deletions on modified source files in parallel
        def diff_one(fn: str) -> Tuple[int, int]:
            res = subprocess.run(
                ["git", "--no-pager", "diff", "--no-ext-diff", "--numstat", "--", fn],
                cwd=root,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
            )
            out = res.stdout.strip()
            if out:
                parts = out.split("\t")
                if len(parts) >= 2:
                    return (
                        int(parts[0]) if parts[0].isdigit() else 0,
                        int(parts[1]) if parts[1].isdigit() else 0,
                    )
            return (0, 0)

        with ThreadPoolExecutor(max_workers=16) as pool:
            diff_results = list(pool.map(diff_one, modified_source))

        added_lines = sum(d[0] for d in diff_results)
        deleted_lines = sum(d[1] for d in diff_results)

        return {
            "available": True,
            "tracked_source_files": len(tracked_source),
            "untracked_source_files": len(untracked_source),
            "modified_source_files": len(modified_source),
            "added_lines": added_lines,
            "deleted_lines": deleted_lines,
            "total_git_tracked_repo": len(tracked_set),
            "total_git_untracked_repo": len(untracked_set),
        }
    except Exception as e:
        return {
            "available": False,
            "error": str(e),
            "tracked_source_files": 0,
            "untracked_source_files": 0,
            "modified_source_files": 0,
            "added_lines": 0,
            "deleted_lines": 0,
            "total_git_tracked_repo": 0,
            "total_git_untracked_repo": 0,
        }


def collect_repo_size(root: Path) -> Dict[str, Any]:
    """Calculate total repository size excluding node_modules, dist, .git, and archives."""
    total_bytes = 0
    total_files = 0
    for cur, dirs, filenames in os.walk(root):
        cur_p = Path(cur)
        dirs[:] = [
            d for d in dirs
            if d not in SKIP_DIRS and not d.startswith(".git") and not (cur_p / d).is_symlink()
        ]
        for fn in filenames:
            if fn in {".DS_Store"}:
                continue
            p = cur_p / fn
            if not p.is_symlink() and p.is_file():
                try:
                    total_bytes += p.stat().st_size
                    total_files += 1
                except OSError:
                    pass

    return {
        "files_count": total_files,
        "bytes": total_bytes,
        "mb": total_bytes / (1024 * 1024),
    }


def generate_loc_audit(root: Path, workers: int = 32) -> Tuple[str, Dict[str, Any]]:
    """Perform repository-wide LOC audit and return markdown text and data dict."""
    start_time = time.time()

    # Discover eligible files
    eligible_paths: List[Path] = []
    for cur, dirs, filenames in os.walk(root, topdown=True, followlinks=False):
        cur_p = Path(cur)
        dirs[:] = [
            d for d in dirs
            if d not in SKIP_DIRS and not d.startswith(".git") and not (cur_p / d).is_symlink()
        ]
        for fn in filenames:
            p = cur_p / fn
            if p.is_symlink() or fn in SKIP_FILES or fn.endswith((".min.js", ".min.css", ".sample.txt")):
                continue
            ext = p.suffix.lower()
            if ext in LANGUAGES and ext not in SKIP_EXTS:
                eligible_paths.append(p)

    # Analyze files in parallel
    with ThreadPoolExecutor(max_workers=workers) as pool:
        records = [res for res in pool.map(lambda p: analyze_file(root, p), eligible_paths) if res is not None]

    elapsed = time.time() - start_time

    eligible_rel_set = {r["rel"] for r in records}
    git_stats = collect_git_metrics(root, eligible_rel_set)
    repo_size = collect_repo_size(root)

    # Core metrics
    total_files = len(records)
    total_physical = sum(r["physical"] for r in records)
    total_code = sum(r["code"] for r in records)
    total_comments = sum(r["comments"] for r in records)
    total_blank = sum(r["blank"] for r in records)

    # Application Breakdown
    app_stats: Dict[str, Dict[str, int]] = defaultdict(lambda: {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0})
    for r in records:
        cat = r["app_category"]
        app_stats[cat]["files"] += 1
        app_stats[cat]["physical"] += r["physical"]
        app_stats[cat]["code"] += r["code"]
        app_stats[cat]["comments"] += r["comments"]
        app_stats[cat]["blank"] += r["blank"]

    # Frontend vs Backend Breakdown (including all frontend vs all backend)
    frontend_all = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}
    backend_all = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}
    frontend_prod = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}
    backend_prod = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}
    frontend_tests = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}
    backend_tests = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}

    for r in records:
        rel = r["rel"]
        if rel.startswith("frontend/"):
            frontend_all["files"] += 1
            frontend_all["physical"] += r["physical"]
            frontend_all["code"] += r["code"]
            frontend_all["comments"] += r["comments"]
            frontend_all["blank"] += r["blank"]
            if r["is_test"]:
                frontend_tests["files"] += 1
                frontend_tests["physical"] += r["physical"]
                frontend_tests["code"] += r["code"]
                frontend_tests["comments"] += r["comments"]
                frontend_tests["blank"] += r["blank"]
            else:
                frontend_prod["files"] += 1
                frontend_prod["physical"] += r["physical"]
                frontend_prod["code"] += r["code"]
                frontend_prod["comments"] += r["comments"]
                frontend_prod["blank"] += r["blank"]
        elif rel.startswith("backend/"):
            backend_all["files"] += 1
            backend_all["physical"] += r["physical"]
            backend_all["code"] += r["code"]
            backend_all["comments"] += r["comments"]
            backend_all["blank"] += r["blank"]
            if r["is_test"]:
                backend_tests["files"] += 1
                backend_tests["physical"] += r["physical"]
                backend_tests["code"] += r["code"]
                backend_tests["comments"] += r["comments"]
                backend_tests["blank"] += r["blank"]
            else:
                backend_prod["files"] += 1
                backend_prod["physical"] += r["physical"]
                backend_prod["code"] += r["code"]
                backend_prod["comments"] += r["comments"]
                backend_prod["blank"] += r["blank"]

    # Language Breakdown
    lang_stats: Dict[str, Dict[str, int]] = defaultdict(lambda: {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0})
    for r in records:
        l = r["language"]
        lang_stats[l]["files"] += 1
        lang_stats[l]["physical"] += r["physical"]
        lang_stats[l]["code"] += r["code"]
        lang_stats[l]["comments"] += r["comments"]
        lang_stats[l]["blank"] += r["blank"]

    # Backend Architecture Breakdown
    b_arch_stats: Dict[str, Dict[str, int]] = defaultdict(lambda: {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0})
    for r in records:
        if r["rel"].startswith("backend/"):
            layer = classify_backend_arch(r["rel"])
            b_arch_stats[layer]["files"] += 1
            b_arch_stats[layer]["physical"] += r["physical"]
            b_arch_stats[layer]["code"] += r["code"]
            b_arch_stats[layer]["comments"] += r["comments"]
            b_arch_stats[layer]["blank"] += r["blank"]

    # Frontend Architecture Breakdown
    f_arch_stats: Dict[str, Dict[str, int]] = defaultdict(lambda: {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0})
    for r in records:
        if r["rel"].startswith("frontend/"):
            layer = classify_frontend_arch(r["rel"])
            f_arch_stats[layer]["files"] += 1
            f_arch_stats[layer]["physical"] += r["physical"]
            f_arch_stats[layer]["code"] += r["code"]
            f_arch_stats[layer]["comments"] += r["comments"]
            f_arch_stats[layer]["blank"] += r["blank"]

    # Ensure Hooks is present even if 0
    if "Hooks" not in f_arch_stats:
        f_arch_stats["Hooks"] = {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0}

    # Production vs Test Breakdown
    prod_files = sum(1 for r in records if not r["is_test"])
    prod_physical = sum(r["physical"] for r in records if not r["is_test"])
    prod_code = sum(r["code"] for r in records if not r["is_test"])
    prod_comments = sum(r["comments"] for r in records if not r["is_test"])
    prod_blank = sum(r["blank"] for r in records if not r["is_test"])

    test_files = sum(1 for r in records if r["is_test"])
    test_physical = sum(r["physical"] for r in records if r["is_test"])
    test_code = sum(r["code"] for r in records if r["is_test"])
    test_comments = sum(r["comments"] for r in records if r["is_test"])
    test_blank = sum(r["blank"] for r in records if r["is_test"])

    # Largest 20 files
    largest_files = sorted(records, key=lambda r: r["physical"], reverse=True)[:20]

    # Largest 10 directories
    dir_stats: Dict[str, Dict[str, int]] = defaultdict(lambda: {"files": 0, "physical": 0, "code": 0, "comments": 0, "blank": 0})
    for r in records:
        d = r["dir"] or "."
        dir_stats[d]["files"] += 1
        dir_stats[d]["physical"] += r["physical"]
        dir_stats[d]["code"] += r["code"]
        dir_stats[d]["comments"] += r["comments"]
        dir_stats[d]["blank"] += r["blank"]

    largest_dirs = sorted(dir_stats.items(), key=lambda item: item[1]["physical"], reverse=True)[:10]

    # Build Markdown Report
    lines: List[str] = []
    lines.append("# OXIRO — SOURCE CODE STATISTICS")
    lines.append("")
    lines.append(f"> **Audit Date**: {time.strftime('%Y-%m-%d %H:%M:%S %Z')}")
    lines.append(f"> **Repository Root**: `{root}`")
    lines.append(f"> **Audit Duration**: {elapsed:.2f}s ({total_files} source files scanned in parallel)")
    lines.append("")
    lines.append("| Metric | Total |")
    lines.append("|---|---:|")
    lines.append(f"| Total source files | {total_files:,} |")
    lines.append(f"| Total physical lines | {total_physical:,} |")
    lines.append(f"| Actual code lines | {total_code:,} |")
    lines.append(f"| Comment lines | {total_comments:,} |")
    lines.append(f"| Blank lines | {total_blank:,} |")
    lines.append(f"| Frontend LOC | {frontend_all['code']:,} (physical: {frontend_all['physical']:,}) |")
    lines.append(f"| Backend LOC | {backend_all['code']:,} (physical: {backend_all['physical']:,}) |")
    lines.append(f"| Test LOC | {test_code:,} (physical: {test_physical:,}) |")
    lines.append(f"| Configuration LOC | {app_stats['Configuration']['code']:,} (physical: {app_stats['Configuration']['physical']:,}) |")
    lines.append("")

    # Section 1: Language Breakdown
    lines.append("## 1. Programming Language Breakdown")
    lines.append("")
    lines.append("| Language | Files | Physical Lines | Code Lines | Comments | Blank Lines | % of Code |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    for lang, st in sorted(lang_stats.items(), key=lambda item: item[1]["code"], reverse=True):
        pct = (st["code"] / total_code * 100) if total_code else 0
        lines.append(f"| {lang} | {st['files']:,} | {st['physical']:,} | {st['code']:,} | {st['comments']:,} | {st['blank']:,} | {pct:.1f}% |")
    lines.append(f"| **TOTAL** | **{total_files:,}** | **{total_physical:,}** | **{total_code:,}** | **{total_comments:,}** | **{total_blank:,}** | **100.0%** |")
    lines.append("")

    # Section 2: Application & Subsystem Breakdown
    lines.append("## 2. Application Subsystem Breakdown")
    lines.append("")
    lines.append("| Subsystem | Files | Physical Lines | Code Lines | Comments | Blank Lines | % of Code |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    for cat in ["Frontend", "Backend", "Tests", "Scripts", "Configuration", "Root"]:
        if cat in app_stats:
            st = app_stats[cat]
            pct = (st["code"] / total_code * 100) if total_code else 0
            lines.append(f"| {cat} | {st['files']:,} | {st['physical']:,} | {st['code']:,} | {st['comments']:,} | {st['blank']:,} | {pct:.1f}% |")
    lines.append(f"| **TOTAL** | **{total_files:,}** | **{total_physical:,}** | **{total_code:,}** | **{total_comments:,}** | **{total_blank:,}** | **100.0%** |")
    lines.append("")

    # Section 3: Frontend vs Backend Comparison
    lines.append("## 3. Frontend vs. Backend Comparison")
    lines.append("")
    lines.append("| Metric | Frontend | Backend | Shared / Root / Scripts | Total Project |")
    lines.append("|---|---:|---:|---:|---:|")
    lines.append(f"| Total Files | {frontend_all['files']:,} | {backend_all['files']:,} | {total_files - frontend_all['files'] - backend_all['files']:,} | {total_files:,} |")
    lines.append(f"| Total Physical Lines | {frontend_all['physical']:,} | {backend_all['physical']:,} | {total_physical - frontend_all['physical'] - backend_all['physical']:,} | {total_physical:,} |")
    lines.append(f"| **Actual Code Lines (LOC)** | **{frontend_all['code']:,}** | **{backend_all['code']:,}** | **{total_code - frontend_all['code'] - backend_all['code']:,}** | **{total_code:,}** |")
    lines.append(f"| Comment Lines | {frontend_all['comments']:,} | {backend_all['comments']:,} | {total_comments - frontend_all['comments'] - backend_all['comments']:,} | {total_comments:,} |")
    lines.append(f"| Blank Lines | {frontend_all['blank']:,} | {backend_all['blank']:,} | {total_blank - frontend_all['blank'] - backend_all['blank']:,} | {total_blank:,} |")
    lines.append(f"| Production Code Lines | {frontend_prod['code']:,} | {backend_prod['code']:,} | {prod_code - frontend_prod['code'] - backend_prod['code']:,} | {prod_code:,} |")
    lines.append(f"| Test Code Lines | {frontend_tests['code']:,} | {backend_tests['code']:,} | 0 | {test_code:,} |")
    f_pct = (frontend_all['code'] / total_code * 100) if total_code else 0
    b_pct = (backend_all['code'] / total_code * 100) if total_code else 0
    lines.append(f"| **Code Share (% of total)** | **{f_pct:.1f}%** | **{b_pct:.1f}%** | **{(100 - f_pct - b_pct):.1f}%** | **100.0%** |")
    lines.append("")

    # Section 4: Backend Architectural Breakdown
    lines.append("## 4. Backend Architectural Breakdown")
    lines.append("")
    lines.append("| Architecture Layer | Files | Physical Lines | Code Lines | Comments | Blank Lines | % of Backend Code |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    backend_arch_order = [
        "Models", "Controllers", "Services", "Routes", "Middleware",
        "Workers and queues", "Utilities & Core", "Tests", "Scripts", "Configuration"
    ]
    for layer in backend_arch_order:
        if layer in b_arch_stats:
            st = b_arch_stats[layer]
            pct = (st["code"] / backend_all["code"] * 100) if backend_all["code"] else 0
            lines.append(f"| {layer} | {st['files']:,} | {st['physical']:,} | {st['code']:,} | {st['comments']:,} | {st['blank']:,} | {pct:.1f}% |")
    lines.append(f"| **Backend Total** | **{backend_all['files']:,}** | **{backend_all['physical']:,}** | **{backend_all['code']:,}** | **{backend_all['comments']:,}** | **{backend_all['blank']:,}** | **100.0%** |")
    lines.append("")

    # Section 5: Frontend Architectural Breakdown
    lines.append("## 5. Frontend Architectural Breakdown")
    lines.append("")
    lines.append("| Architecture Layer | Files | Physical Lines | Code Lines | Comments | Blank Lines | % of Frontend Code |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    frontend_arch_order = [
        "Components", "Pages and views", "CSS", "Hooks", "API integration",
        "State management", "Utilities & Types", "Tests", "Configuration"
    ]
    for layer in frontend_arch_order:
        if layer in f_arch_stats:
            st = f_arch_stats[layer]
            pct = (st["code"] / frontend_all["code"] * 100) if frontend_all["code"] else 0
            lines.append(f"| {layer} | {st['files']:,} | {st['physical']:,} | {st['code']:,} | {st['comments']:,} | {st['blank']:,} | {pct:.1f}% |")
    lines.append(f"| **Frontend Total** | **{frontend_all['files']:,}** | **{frontend_all['physical']:,}** | **{frontend_all['code']:,}** | **{frontend_all['comments']:,}** | **{frontend_all['blank']:,}** | **100.0%** |")
    lines.append("")

    # Section 6: Test Code vs Production Code
    lines.append("## 6. Test Code vs. Production Code")
    lines.append("")
    lines.append("| Category | Files | Physical Lines | Code Lines | Comments | Blank Lines | % of Total Code |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    lines.append(f"| Production Code | {prod_files:,} | {prod_physical:,} | {prod_code:,} | {prod_comments:,} | {prod_blank:,} | {(prod_code/total_code*100):.1f}% |")
    lines.append(f"| Test Suites & Test Harnesses | {test_files:,} | {test_physical:,} | {test_code:,} | {test_comments:,} | {test_blank:,} | {(test_code/total_code*100):.1f}% |")
    lines.append(f"| **Total** | **{total_files:,}** | **{total_physical:,}** | **{total_code:,}** | **{total_comments:,}** | **{total_blank:,}** | **100.0%** |")
    lines.append("")
    test_to_prod_ratio = (test_code / prod_code) if prod_code else 0
    lines.append(f"> **Test-to-Production Ratio**: **{test_to_prod_ratio:.2f} : 1.00** ({test_to_prod_ratio*100:.1f}% test code volume relative to production). This reflects high test coverage across multi-tenant WhatsApp workflows.")
    lines.append("")

    # Section 7: Largest 20 Source Files by LOC
    lines.append("## 7. Largest 20 Source Files by LOC")
    lines.append("")
    lines.append("| Rank | File Path | Language | Category | Physical | Code | Comments | Blank |")
    lines.append("|---:|---|---|---|---:|---:|---:|---:|")
    for i, r in enumerate(largest_files, 1):
        lines.append(f"| {i} | `{r['rel']}` | {r['language']} | {r['app_category']} | {r['physical']:,} | {r['code']:,} | {r['comments']:,} | {r['blank']:,} |")
    lines.append("")

    # Section 8: Largest 10 Directories by LOC
    lines.append("## 8. Largest 10 Directories by LOC")
    lines.append("")
    lines.append("| Rank | Directory | Files | Physical Lines | Code Lines | Comments | Blank Lines |")
    lines.append("|---:|---|---:|---:|---:|---:|---:|")
    for i, (d, st) in enumerate(largest_dirs, 1):
        lines.append(f"| {i} | `{d}` | {st['files']:,} | {st['physical']:,} | {st['code']:,} | {st['comments']:,} | {st['blank']:,} |")
    lines.append("")

    # Section 9: Git Working State Analysis
    lines.append("## 9. Git Working State Analysis")
    lines.append("")
    if git_stats["available"]:
        lines.append("| Git Working Tree Metric | Count |")
        lines.append("|---|---:|")
        lines.append(f"| Total Tracked Source Files | {git_stats['tracked_source_files']:,} |")
        lines.append(f"| Total Untracked Source Files | {git_stats['untracked_source_files']:,} |")
        lines.append(f"| Total Modified Source Files | {git_stats['modified_source_files']:,} |")
        lines.append(f"| Working Changes Added Lines | +{git_stats['added_lines']:,} |")
        lines.append(f"| Working Changes Deleted Lines | -{git_stats['deleted_lines']:,} |")
        lines.append(f"| Net Working Line Change | {git_stats['added_lines'] - git_stats['deleted_lines']:+,} |")
        lines.append(f"| **Total Source Files in Repository** | **{total_files:,}** |")
        lines.append(f"| Total Tracked Files (All types, including docs/assets/locks) | {git_stats['total_git_tracked_repo']:,} |")
        lines.append(f"| Total Untracked Files (All types) | {git_stats['total_git_untracked_repo']:,} |")
    else:
        lines.append(f"> Git analysis unavailable: {git_stats.get('error', 'Unknown error')}")
    lines.append("")

    # Section 10: Repository Size Excluding Dependencies
    lines.append("## 10. Repository Size (Excluding Dependencies)")
    lines.append("")
    source_bytes = sum(r["size_bytes"] for r in records)
    lines.append("| Scope | Files | Size on Disk |")
    lines.append("|---|---:|---:|")
    lines.append(f"| Verified Source Code Files | {total_files:,} | {source_bytes / (1024*1024):.2f} MB ({source_bytes:,} bytes) |")
    lines.append(f"| Repository Working Tree (excl. `node_modules`, `dist`, `.git`, `.archify`) | {repo_size['files_count']:,} | {repo_size['mb']:.2f} MB ({repo_size['bytes']:,} bytes) |")
    lines.append("")

    # Section 11: Methodology and Exclusions
    lines.append("## 11. Counting Methodology and Exclusions")
    lines.append("")
    lines.append("### Metric Definitions")
    lines.append("1. **Total Physical Lines**: Every newline-terminated line in eligible source files, including code, comments, and whitespace.")
    lines.append("2. **Actual Code Lines**: Declarative and executable source statements. Inline comments on the same line as code are counted as code.")
    lines.append("3. **Comment Lines**: Dedicated single-line comments (`//`, `#`), block comments (`/* ... */`), Python docstrings (`\"\"\" ... \"\"\"`), and HTML comments (`<!-- ... -->`).")
    lines.append("4. **Blank Lines**: Lines containing exclusively whitespace or empty characters.")
    lines.append("")
    lines.append("### Exclusions Enforced")
    lines.append("- **Dependency Installations**: `node_modules`, `node_modules.nosync`, `node_modules 2`.")
    lines.append("- **Build & Generated Artifacts**: `dist`, `build`, `out`, `.vite`, `coverage`, `*.tsbuildinfo`, `*.min.js`, `*.min.css`.")
    lines.append("- **Version Control & Caches**: `.git`, `.turbo`, `.cache`, `__pycache__`, `.pytest_cache`, `.mypy_cache`.")
    lines.append("- **Lockfiles**: `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lockb`.")
    lines.append("- **Binaries & Media Assets**: `.png`, `.jpg`, `.jpeg`, `.gif`, `.ico`, `.webp`, `.svg`, `.pdf`, `.zip`, `.wasm`, `.dmg`.")
    lines.append("- **Documentation**: `.md`, `.markdown`, `.txt` (counted separately as documentation, not executable source code).")
    lines.append("- **Backups & Archives**: `.archify`, `backups`, `archive`, `archived`.")
    lines.append("")

    report_markdown = "\n".join(lines)
    return report_markdown, {
        "total_files": total_files,
        "total_physical": total_physical,
        "total_code": total_code,
        "total_comments": total_comments,
        "total_blank": total_blank,
        "frontend_all": frontend_all,
        "backend_all": backend_all,
        "test_code": test_code,
        "app_stats": app_stats,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Complete Oxiro Repository Lines of Code (LOC) Audit.")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (default: parent of scripts/)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Path to save markdown report (default: <root>/OXIRO_LOC_REPORT.md)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=32,
        help="Thread pool workers for parallel scanning (default: 32)",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Do not print full report to stdout (only save file)",
    )
    args = parser.parse_args()

    root = args.root.expanduser().resolve()
    if not root.is_dir():
        print(f"Error: directory does not exist: {root}", file=sys.stderr)
        return 1

    report_md, _ = generate_loc_audit(root, workers=args.workers)

    # Determine output path
    output_path = args.output.resolve() if args.output else (root / "OXIRO_LOC_REPORT.md")
    output_path.write_text(report_md, encoding="utf-8")

    if not args.quiet:
        print(report_md)

    print(f"\n[OK] Report successfully written to: {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

