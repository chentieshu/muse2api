#!/usr/bin/env python3
"""Bundle modular web/ sources into standalone admin.html and workspace.html.

Supported directives in both entry files (on their own lines):
  <!-- @include relative/path.html -->   Inline an HTML partial
  <!-- @style relative/path.css -->      Inline CSS (adjacent directives merge into one <style>)
  <!-- @script relative/path.js -->      Inline JS  (adjacent directives merge into one <script>)

{{brand_icon}} embeds the same SVG as the tab icon and the product mark.
{{print0}} through {{print2}} embed the three locally illustrated starter frames.

Usage:
  python3 tools/build_admin.py           # Build both pages
  python3 tools/build_admin.py --check   # Exit non-zero if either page is out of date
"""
from __future__ import annotations

import argparse
import base64
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = ROOT / "web"
ENTRY = WEB_DIR / "index.html"
OUTPUT = ROOT / "admin.html"

DIRECTIVE_RE = re.compile(r"^\s*<!--\s*@(include|style|script)\s+([^\s]+)\s*-->\s*$")


def _read_part(rel_path: str) -> str:
    path = (WEB_DIR / rel_path).resolve()
    if not path.is_relative_to(WEB_DIR.resolve()):
        raise ValueError(f"Path escapes web/: {rel_path}")
    return path.read_text(encoding="utf-8").rstrip("\n")


def build_html(entry=ENTRY) -> str:
    lines = entry.read_text(encoding="utf-8").splitlines()
    out: list[str] = []
    i = 0
    n = len(lines)

    while i < n:
        m = DIRECTIVE_RE.match(lines[i])
        if not m:
            out.append(lines[i])
            i += 1
            continue

        kind = m.group(1)
        if kind == "include":
            out.append(_read_part(m.group(2)))
            i += 1
            continue

        # Merge consecutive @style or @script directives into a single tag
        tag = "style" if kind == "style" else "script"
        parts: list[str] = []
        while i < n:
            m2 = DIRECTIVE_RE.match(lines[i])
            if not m2 or m2.group(1) != kind:
                break
            parts.append(_read_part(m2.group(2)))
            i += 1
        out.append(f"<{tag}>")
        out.append("\n\n".join(parts))
        out.append(f"</{tag}>")

    icon = base64.b64encode((WEB_DIR / "lvovl.svg").read_bytes()).decode("ascii")
    page = "\n".join(out).replace("{{brand_icon}}", "data:image/svg+xml;base64," + icon) + "\n"
    if entry.name == "workspace.html":
        for i in range(3):
            image = WEB_DIR / "canvas" / "prints" / f"print{i}.webp"
            encoded = base64.b64encode(image.read_bytes()).decode("ascii")
            page = page.replace("{{print" + str(i) + "}}", "data:image/webp;base64," + encoded)
    return page


def main() -> int:
    parser = argparse.ArgumentParser(description="Build both single-file pages from web/")
    parser.add_argument("--check", action="store_true", help="Verify both pages match web/ without writing")
    args = parser.parse_args()

    for entry, output in [(ENTRY, OUTPUT), (WEB_DIR / "workspace.html", ROOT / "workspace.html")]:
        rendered = build_html(entry)
        if args.check:
            if not output.exists() or output.read_text(encoding="utf-8") != rendered:
                print(f"{output.name} is out of date. Run: python3 tools/build_admin.py", file=sys.stderr)
                return 1
            print(f"OK: {output.name} is up to date.")
        else:
            output.write_text(rendered, encoding="utf-8")
            print(f"Built {output.name} ({len(rendered.encode('utf-8'))} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
