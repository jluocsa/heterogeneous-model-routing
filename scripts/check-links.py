#!/usr/bin/env python3
"""Check local hyperlinks and HTML fragments in the rendered VitePress site."""

import argparse
import os
from html.parser import HTMLParser
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from urllib.parse import unquote, urljoin, urlsplit


class Page(HTMLParser):
    def __init__(self, text: str):
        super().__init__(convert_charrefs=True)
        self.anchors: set[str] = set()
        self.links: list[tuple[int, str]] = []
        self.feed(text)
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("id"):
            self.anchors.add(attrs["id"])
        if tag == "a":
            if attrs.get("name"):
                self.anchors.add(attrs["name"])
            if "href" in attrs:
                self.links.append((self.getpos()[0], attrs["href"] or ""))


def check_links(root: Path, base: str) -> tuple[list[str], int, int]:
    if not base.startswith("/") or not base.endswith("/") or urlsplit(base).path != base:
        raise ValueError("site base must be an absolute path ending in '/', without query or fragment")
    root = root.resolve()
    pages = {
        file.resolve(): Page(file.read_text(encoding="utf-8"))
        for file in sorted(root.rglob("*.html"))
    }
    if not pages:
        raise ValueError(f"no generated HTML pages found in {root}; run npm run docs:build first")

    errors = []
    checked = 0
    for source, page in pages.items():
        relative = source.relative_to(root).as_posix()
        route = relative.removesuffix("index.html") if source.name == "index.html" else relative.removesuffix(".html")
        source_url = f"https://local.invalid{base}{route}"
        for line, href in sorted(set(page.links)):
            try:
                parsed = urlsplit(href)
                if parsed.scheme or parsed.netloc:
                    continue
                checked += 1
                resolved = urlsplit(urljoin(source_url, href))
                pathname = unquote(resolved.path, errors="strict")
                if not pathname.startswith(base):
                    raise ValueError(f"local path is outside site base {base}")
                target = (root / pathname[len(base):]).resolve()
                if not target.is_relative_to(root):
                    raise ValueError("local path escapes the generated site")

                if pathname.endswith("/"):
                    candidates = [target / "index.html"]
                else:
                    candidates = [target, Path(f"{target}.html"), target / "index.html"]
                target = next((file for file in candidates if file.is_file()), None)
                if target is None:
                    raise ValueError("target file does not exist")
                target = target.resolve()
                if not target.is_relative_to(root):
                    raise ValueError("target file escapes the generated site")
                fragment = unquote(resolved.fragment, errors="strict")
                if fragment and target.suffix == ".html" and fragment not in pages[target].anchors:
                    raise ValueError(f"HTML anchor #{fragment} does not exist")
            except ValueError as error:
                errors.append(f"{relative}:{line}: {href!r}: {error}")
    return errors, len(pages), checked


class LinkGateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def write(self, path: str, text: str):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def test_rendered_routes_and_fragments(self):
        self.write("index.html", '<a href="/hmr/simulator/#sim">Sim</a><a href="/hmr/architecture/">Arch</a>')
        self.write("simulator/index.html", '<div id="sim"></div><a href="../">Home</a>')
        self.write("architecture/index.html", '<a href="../simulator/#sim">Sim</a>')
        errors, pages, checked = check_links(self.root, "/hmr/")
        self.assertEqual(errors, [])
        self.assertEqual((pages, checked), (3, 4))

    def test_missing_files_and_fragments_fail(self):
        self.write("index.html", '<a href="/hmr/missing">X</a><a href="/hmr/doc#nope">Y</a><a href="/outside">Z</a>')
        self.write("doc.html", '<h2 id="ok">OK</h2>')
        errors, _, checked = check_links(self.root, "/hmr/")
        self.assertEqual((len(errors), checked), (3, 3))

    def test_cli_failure_diagnostic(self):
        self.write("index.html", '<a href="/hmr/missing#absent">Broken</a>')
        result = subprocess.run(
            [sys.executable, str(Path(__file__).resolve()), str(self.root), "--base", "/hmr/"],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("index.html:1:", result.stderr)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", nargs="?", type=Path, default=Path(__file__).resolve().parents[1] / "docs/.vitepress/dist")
    parser.add_argument("--base", default=os.environ.get("VITEPRESS_BASE") or "/heterogeneous-model-routing/")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        result = unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(LinkGateTests))
        return 0 if result.wasSuccessful() else 1
    try:
        errors, pages, checked = check_links(args.site, args.base)
    except (OSError, ValueError) as error:
        print(f"Link integrity gate FAILED: {error}", file=sys.stderr)
        return 1
    if errors:
        print(f"Link integrity gate FAILED ({len(errors)} violation(s)):", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1
    print(f"Link integrity gate PASSED ({pages} HTML pages, {checked} local hyperlinks; external URLs not fetched).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
