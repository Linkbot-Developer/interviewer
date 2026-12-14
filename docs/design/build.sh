#!/bin/sh
# Builds Interviewer-System-Design.pdf from system-design.md.
# Needs pandoc, python3 and Google Chrome. Diagrams in diagrams/*.html are inlined where the
# markdown has a <!--FIG:name--> marker. No network access is used.
set -eu
cd "$(dirname "$0")"
OUT="Interviewer-System-Design.pdf"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

pandoc system-design.md -f markdown+pipe_tables+fenced_divs+bracketed_spans-implicit_figures \
  -t html5 --toc --toc-depth=1 --wrap=none --template=template.html \
  --metadata "date=$(date '+%-d %B %Y')" -o "$TMP/body.html"

python3 - "$TMP/body.html" "$TMP/doc.html" <<'PY'
import re, sys, pathlib
src, dst = sys.argv[1], sys.argv[2]
html = pathlib.Path(src).read_text()
assets = "file://" + str(pathlib.Path(".").resolve())
html = html.replace("/*STYLE*/", pathlib.Path("style.css").read_text())
html = html.replace("ASSETS", assets)
def figure(m):
    page = pathlib.Path(f"diagrams/{m.group(1)}.html").read_text()
    return re.search(r"<svg.*?</svg>", page, re.S).group(0)
html = re.sub(r"<!--\s*FIG:([a-z0-9-]+)\s*-->", figure, html)
html = re.sub(r"<colgroup>.*?</colgroup>", "", html, flags=re.S)
html = re.sub(r"<h1 ", "<h1 class=\"chapter\" ", html)
html = html.replace('<h1 class="chapter" class="', '<h1 class="')
pathlib.Path(dst).write_text(html)
PY

"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer --user-data-dir="$TMP/profile" \
  --print-to-pdf="$OUT" "file://$TMP/doc.html" >/dev/null 2>&1
echo "built $OUT"
