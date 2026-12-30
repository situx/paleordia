#!/usr/bin/env python3
"""Refresh only the generated FactGrid crosswalk; preserve profile overrides."""
import collections
import json
from pathlib import Path
import re
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "js" / "wikibase-profiles.js"
HEADER = FILE.read_text().split("window.PALEORDIA_WIKIBASES =", 1)[0]
profiles = json.loads(FILE.read_text().split("window.PALEORDIA_WIKIBASES =", 1)[1].strip().rstrip(";"))
profile = profiles["factgrid"]

def sparql(query):
    req = urllib.request.Request(profile["endpoint"], data=urllib.parse.urlencode({"query":query}).encode(),
          headers={"Accept":"application/sparql-results+json","User-Agent":"PaleOrdia crosswalk refresh/1.0"})
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response)["results"]["bindings"]

def collect(rows, key, target, type_letter):
    found = collections.defaultdict(set)
    for row in rows:
        a, b = key(row), target(row)
        if re.fullmatch(type_letter+r"\d+", a) and re.fullmatch(type_letter+r"\d+", b):
            found[a].add(b)
    unique = {k:next(iter(v)) for k,v in sorted(found.items(),key=lambda x:int(x[0][1:])) if len(v)==1}
    ambiguous = {k:sorted(v) for k,v in found.items() if len(v)>1}
    return unique, ambiguous

P = sparql("PREFIX wdt: <"+profile["rdfBase"]+"prop/direct/> SELECT ?p ?wd WHERE { ?p wdt:P343 ?wd }")
pmap, ambiguous = collect(P,lambda r:r["wd"]["value"],lambda r:r["p"]["value"].split("/")[-1],"P")

texts = [urllib.parse.unquote(f.read_text()) for f in (ROOT/"_layouts").glob("*.html")]
qids = sorted(set(re.findall(r"(?:\bwd:|www\.wikidata\.org/entity/)(Q\d+)", "\n".join(texts))))
values = " ".join("<https://www.wikidata.org/wiki/"+q+">" for q in qids)
Q = sparql("PREFIX schema: <http://schema.org/> SELECT ?item ?link WHERE { VALUES ?link { "+values+" } ?link schema:about ?item }")
qmap, ambiguous_q = collect(Q,lambda r:r["link"]["value"].split("/")[-1],lambda r:r["item"]["value"].split("/")[-1],"Q")
if not pmap or not qmap:
    raise RuntimeError("Empty crosswalk response; leaving existing configuration untouched")
profile.update(propertyMap=pmap,itemMap=qmap,ambiguousProperties=ambiguous,ambiguousItems=ambiguous_q)
tmp = FILE.with_suffix(".tmp")
tmp.write_text(HEADER+"window.PALEORDIA_WIKIBASES = "+json.dumps(profiles,indent=2,ensure_ascii=False)+";\n")
tmp.replace(FILE)
print(f"Refreshed {len(pmap)} property mappings, {len(qmap)} item mappings. Ambiguous: {ambiguous}, {ambiguous_q}")
