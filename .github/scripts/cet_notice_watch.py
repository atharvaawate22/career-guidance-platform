"""Find new official State CET Cell notices that matter to MHT-CET PCM students.

Reads the notices page HTML (path in argv[1]) and the notice keys already
reported (one per line, path in argv[2]), then prints a Markdown list of the
new notices to stdout and their keys to the file in argv[3]. Prints nothing
when there is nothing new. Exits 1 if the page does not look like the notices
table, so a blocked or redesigned page fails the workflow (and emails you)
instead of passing silently.

Used by .github/workflows/cet-notice-watch.yml. The workflow only reports;
adding a notice to cethub.in /updates is still done by hand in the admin panel.
"""

import hashlib
import html
import os
import re
import sys
from datetime import datetime
from urllib.parse import urljoin

PAGE_URL = "https://cetcell.mahacet.org/notices/"

# Notices published before this date were already handled when the watcher
# was set up. Override with NOTICE_SINCE=dd/mm/yyyy.
SINCE = datetime.strptime(os.environ.get("NOTICE_SINCE") or "19/11/2026", "%d/%m/%Y")

# Other CETs and office notices. Everything else, including Marathi notices
# that cannot be classified by keyword, is reported.
EXCLUDE = re.compile(
    r"\bPG[PO]\b|M\.\s?Sc|Quotation|Tender|\bMBA\b|\bMMS\b|\bMCA\b|LL\.?\s?B|"
    r"B\.\s?Ed|M\.\s?Ed|B\.?P\.?Ed|M\.?P\.?Ed|Nursing|BHMCT|B\.\s?Design|"
    r"M\.\s?Arch|M\.\s?E\b|M\.\s?Tech|M\.\s?Pharm|\bBBA\b|\bBCA\b|Fine Art|"
    r"B\.\s?A\.?\s?-?\s?B\.\s?Ed|Subject Matter Expert|Higher Education|"
    # Staff hiring: recruitment, interviews, contract posts (also in Marathi).
    r"Recruitment|Interview|Walk-?in|भरती|मुलाखत|कंत्राटी",
    re.I,
)


def cell_text(cell: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<.*?>", " ", cell, flags=re.S))).strip()


def parse(page: str):
    rows = []
    for row in re.findall(r"<tr.*?</tr>", page, flags=re.S | re.I):
        cells = re.findall(r"<td.*?</td>", row, flags=re.S | re.I)
        if len(cells) < 4:
            continue
        course, subject, date_s = (cell_text(c) for c in cells[1:4])
        m = re.search(r"\d{2}/\d{2}/\d{4}", date_s)
        if not m:
            continue
        link = re.search(r'href="([^"]+)"', row, flags=re.I)
        rows.append(
            {
                "course": course,
                "subject": subject,
                "date": datetime.strptime(m.group(0), "%d/%m/%Y"),
                "link": urljoin(PAGE_URL, html.unescape(link.group(1))) if link else PAGE_URL,
            }
        )
    return rows


def key_of(n) -> str:
    raw = f"{n['date']:%Y-%m-%d}|{n['subject']}".encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:12]


def main() -> int:
    page_path, seen_path, keys_out = sys.argv[1:4]
    with open(page_path, encoding="utf-8", errors="replace") as f:
        rows = parse(f.read())
    if len(rows) < 5:
        print(f"Only {len(rows)} notice rows found: the page was blocked or changed.", file=sys.stderr)
        return 1

    seen = set()
    if os.path.exists(seen_path):
        with open(seen_path, encoding="utf-8") as f:
            seen = {line.strip() for line in f if line.strip()}

    new, picked = [], set()
    for n in rows:
        k = key_of(n)
        # The page repeats each row several times.
        if k in seen or k in picked or n["date"] < SINCE:
            continue
        if EXCLUDE.search(f"{n['course']} {n['subject']}"):
            continue
        picked.add(k)
        new.append(n)
    new.sort(key=lambda n: n["date"])

    with open(keys_out, "w", encoding="utf-8") as f:
        f.write("".join(key_of(n) + "\n" for n in new))

    sys.stdout.reconfigure(encoding="utf-8")
    for n in new:
        print(f"- **{n['date']:%d %b %Y}** · {n['course']}: [{n['subject']}]({n['link']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
