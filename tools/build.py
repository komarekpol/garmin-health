"""Sestaví garmin-dashboard.html (jeden soubor, který Apps Script načítá z GitHubu) ze src/shell.html + src/inovace.js + src/jidlo.js + src/beh.js + src/zdravi.js + src/app.js.
Spuštění: python3 tools/build.py   (testy ověřují, že garmin-dashboard.html odpovídá zdrojům)"""
from pathlib import Path
import sys
ROOT = Path(__file__).resolve().parent.parent
shell = (ROOT / "src/shell.html").read_text(encoding="utf-8")
app = "\n\n".join((ROOT / f).read_text(encoding="utf-8").rstrip() for f in ("src/inovace.js", "src/jidlo.js", "src/beh.js", "src/zdravi.js", "src/app.js"))
if shell.count("/*__APP__*/") != 1:
    sys.exit("src/shell.html musí obsahovat právě jeden /*__APP__*/")
if "</script" in app.lower():
    sys.exit("src/app.js ani src/inovace.js nesmí obsahovat </script")
# kolize názvů (16.12.2026: dvě deklarace stejného jména v jednom <script> = SyntaxError = bílá stránka) — všechny src/*.js sdílejí jeden prostor
import re
_seen = {}
for _m in re.finditer(r"^(?:async\s+)?(?:const|let|class|function\*?)\s+([A-Za-z_$][\w$]*)", app, re.M):
    _seen[_m.group(1)] = _seen.get(_m.group(1), 0) + 1
_dup = sorted(k for k, v in _seen.items() if v > 1)
if _dup:
    sys.exit("kolize názvů na nejvyšší úrovni (bílá stránka): " + ", ".join(_dup))
out = shell.replace("/*__APP__*/", "/* sestaveno tools/build.py ze src/inovace.js + src/app.js — needitovat zde */\n" + app.rstrip() + "\n")
dst = ROOT / "garmin-dashboard.html"
if "--check" in sys.argv:
    sys.exit(0 if dst.exists() and dst.read_text(encoding="utf-8") == out else "garmin-dashboard.html neodpovídá src/ — spusť python3 tools/build.py")
dst.write_text(out, encoding="utf-8")
print(f"garmin-dashboard.html: {len(out):,} znaků")
