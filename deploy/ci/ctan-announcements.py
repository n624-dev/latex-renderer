"""Extract only CTAN announcement keys and UTC timestamps from bounded Atom."""
import json
import re
import resource
import sys
from xml.parsers import expat
from xml.etree.ElementTree import TreeBuilder

ATOM = "http://www.w3.org/2005/Atom "
REFERENCE = re.compile(
    r"https://ctan\.org/ctan-ann/id/([A-Za-z0-9][A-Za-z0-9_+.-]{0,127})"
    r"(?:@|%40)([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,3})"
)


def reject(*args):
    raise ValueError()


def parse(data):
    tree = TreeBuilder()
    depth = count = 0

    def start(name, attrs):
        nonlocal depth, count
        depth += 1
        count += 1
        if depth > 3 or count > 1024 or len(attrs) > 8 or not name.startswith(ATOM):
            reject()
        tree.start(name[len(ATOM):], attrs)

    def end(name):
        nonlocal depth
        tree.end(name[len(ATOM):])
        depth -= 1

    parser = expat.ParserCreate("UTF-8", " ")
    parser.StartDoctypeDeclHandler = reject
    parser.EntityDeclHandler = reject
    parser.ExternalEntityRefHandler = reject
    parser.SkippedEntityHandler = reject
    parser.ProcessingInstructionHandler = reject
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = tree.data
    parser.Parse(data, True)
    return tree.close()


def updated(node):
    field, = node.findall("updated")
    date = field.text or ""
    if len(field) or not re.fullmatch(
        r"[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z", date
    ):
        reject()
    return date


def main():
    resource.setrlimit(resource.RLIMIT_AS, (96 << 20, 96 << 20))
    resource.setrlimit(resource.RLIMIT_CPU, (2, 2))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    data = sys.stdin.buffer.read(512 * 1024 + 1)
    if len(data) > 512 * 1024 or b"\x00" in data:
        reject()
    feed = parse(data)
    title, = feed.findall("title")
    entries = feed.findall("entry")
    if feed.tag != "feed" or title.text != "ctan-ann" or len(title) or not 1 <= len(entries) <= 64:
        reject()
    if any(len(child) for child in feed if child.tag != "entry"):
        reject()
    rows = []
    for entry in entries:
        link, = entry.findall("link")
        if link.get("rel", "alternate") != "alternate" or entry.findall("id") or entry.findall("entry"):
            reject()
        match = REFERENCE.fullmatch(link.get("href", ""))
        if not match or match[1].endswith(".") or ".." in match[1]:
            reject()
        if any(part.startswith("-") or part.endswith("-") for part in match[2].split(".")):
            reject()
        rows.append((match[1] + "@" + match[2], updated(entry)))
    print(json.dumps([updated(feed), rows]))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
