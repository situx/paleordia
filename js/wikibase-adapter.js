/* One query language (Wikidata-style SPARQL), multiple Wikibase targets. */
(function (root) {
    "use strict";
    const profiles = root.PALEORDIA_WIKIBASES;
    const source = profiles.wikidata;
    const own = (o,k) => Object.prototype.hasOwnProperty.call(o || {}, k);
    const params = () => new URL(root.location.href).searchParams;
    const mode = () => {
        const name = params().get("wikibase") || "wikidata";
        if (!own(profiles,name)) throw new Error("Unknown Wikibase profile: " + name);
        return name;
    };
    const profile = () => profiles[mode()];
    const path = {
        wd:"entity/", wds:"entity/statement/", wdv:"value/", wdref:"reference/",
        wdt:"prop/direct/", wdtn:"prop/direct-normalized/", p:"prop/",
        ps:"prop/statement/", psv:"prop/statement/value/", psn:"prop/statement/value-normalized/",
        pq:"prop/qualifier/", pqv:"prop/qualifier/value/", pqn:"prop/qualifier/value-normalized/",
        pr:"prop/reference/", prv:"prop/reference/value/", prn:"prop/reference/value-normalized/",
        wdno:"prop/novalue/"
    };
    const shared = {
        rdf:"http://www.w3.org/1999/02/22-rdf-syntax-ns#", rdfs:"http://www.w3.org/2000/01/rdf-schema#",
        xsd:"http://www.w3.org/2001/XMLSchema#", skos:"http://www.w3.org/2004/02/skos/core#",
        ontolex:"http://www.w3.org/ns/lemon/ontolex#", wikibase:"http://wikiba.se/ontology#",
        dct:"http://purl.org/dc/terms/", prov:"http://www.w3.org/ns/prov#", schema:"http://schema.org/",
        bd:"http://www.bigdata.com/rdf#", hint:"http://www.bigdata.com/queryHints#",
        owl:"http://www.w3.org/2002/07/owl#", geo:"http://www.opengis.net/ont/geosparql#"
    };
    const mark = "__native__";
    const idPattern = /^(?:[PQ]\d+|L\d+(?:-[FS]\d+)?)$/;
    function nativeId(id) {
        id = String(id);
        if (!idPattern.test(id)) throw new Error("Invalid native Wikibase ID: " + id);
        return mark + id;
    }
    function endpoint(legacy) {
        const p = profile();
        return (legacy || params().has("noqlever")) && p.legacyEndpoint || p.endpoint;
    }
    // Select the engine associated with the actual endpoint, including noqlever.
    function engine(legacy = false) {
        const p = profile();
        if ((legacy || params().has("noqlever")) && p.legacyEndpoint) {
            return p.legacyEngine || p.engine;
        }
        return p.engine;
    }
    // Existing string queries are accepted unchanged. Variants are entirely optional.
    function selectQuery(queries, legacy = false) {
        if (typeof queries === "string") return queries;
        if (!queries || typeof queries !== "object") {
            throw new TypeError("Expected a SPARQL string or query variants object");
        }
        for (const key of [mode(), engine(legacy), "default"]) {
            if (key && own(queries, key) && queries[key] != null) {
                if (typeof queries[key] !== "string" || !queries[key].trim()) {
                    throw new TypeError("Invalid SPARQL query variant: " + key);
                }
                return queries[key];
            }
        }
        throw new Error("No SPARQL query variant for " + mode() +
            " (" + (engine(legacy) || "unknown engine") + "); provide a default query");
    }
    function queryUI(legacy) {
        const p = profile();
        return (legacy || params().has("noqlever")) && p.legacyQueryUI || p.queryUI;
    }
    function mapping(id, p, missing) {
        if (id.startsWith(mark)) return id.slice(mark.length);
        if (p === source || p.rdfBase === source.rdfBase) return id;
        const isProperty = id.startsWith("P");
        const overrides = isProperty ? p.propertyOverrides : p.itemOverrides;
        const map = isProperty ? p.propertyMap : p.itemMap;
        let result = own(overrides,id) ? overrides[id] : (own(map,id) ? map[id] : null);
        // Accept the original {label, replacement} mapping format, too.
        if (result && typeof result === "object") result = result.replacement;
        if (typeof result === "string" && idPattern.test(result) && result[0] === id[0]) return result;
        missing.add(id);
        // Valid but deliberately non-existent target IRI: never use the same number by accident.
        return "__unmapped_" + id;
    }
    function translate(query, target = profile()) {
        const missing = new Set();
        const declared = new Set();
        const used = new Set();
        const aliases = Object.assign({},path);
        // Discover custom aliases to a Wikidata namespace, e.g. PREFIX seed.
        const prefixRE = /\bPREFIX\s+([\w-]+):\s*<([^>]+)>/gi;
        for (const match of query.matchAll(prefixRE)) {
            declared.add(match[1]);
            for (const [prefix,suffix] of Object.entries(path)) {
                if (match[2] === source.rdfBase + suffix) aliases[match[1]] = suffix;
            }
        }
        const orderedPaths = [...new Set(Object.values(path))].sort((a,b)=>b.length-a.length);
        function uri(value) {
            if (!value.startsWith(source.rdfBase)) return value;
            const relative = value.slice(source.rdfBase.length);
            for (const suffix of orderedPaths) {
                if (!relative.startsWith(suffix)) continue;
                const tail = relative.slice(suffix.length);
                if (tail.startsWith(mark) && idPattern.test(tail.slice(mark.length))) {
                    return target.rdfBase + suffix + tail.slice(mark.length);
                }
                if (idPattern.test(tail) && !["entity/statement/","value/","reference/"].includes(suffix)) {
                    return target.rdfBase + suffix + mapping(tail,target,missing);
                }
                return target.rdfBase + relative;
            }
            return value;
        }
        // Namespace strings in STRAFTER, STRSTARTS, IRI(CONCAT(...)) and link builders
        // are intentional exceptions to preserving quoted SPARQL literals verbatim.
        function literal(token) {
            if (target === source) return token;
            let out = token;
            for (const suffix of orderedPaths) {
                const from = source.rdfBase + suffix;
                // Replace a namespace or a namespace followed by a class of IDs (Q/P/L).
                const raw = out.slice(1,-1);
                if (raw === from || /^[PQL]$/.test(raw.slice(from.length)) && raw.startsWith(from)) {
                    return out[0] + target.rdfBase + raw.slice(source.rdfBase.length) + out[out.length-1];
                }
            }
            out = out.replaceAll(source.siteBase + "wiki/",target.siteBase + "wiki/");
            // Hard-coded P IDs in generated local links (e.g. ?p=P31).
            out = out.replace(/([?&]p=)(P\d+)(?!\d)/g,(_,a,id)=>a+mapping(id,target,missing));
            return out;
        }
        // Tokenize comments, strings and IRIs before prefixed names. One pass prevents P31 -> P2 -> P...
        const tokens = /#[^\r\n]*|"""(?:\\[\s\S]|(?!""")[\s\S])*"""|'''(?:\\[\s\S]|(?!''')[\s\S])*'''|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|<[^<>\s"{}|^\x60\\]*>|\b([A-Za-z_][\w-]*):((?:__native__)?(?:[PQ]\d+|L\d+(?:-[FS]\d+)?))(?![\w-])|\b([A-Za-z_][\w-]*):(?=[A-Za-z_])/g;
        let result = query.replace(tokens,(token,prefix,id,generic)=>{
            if (token[0] === "#") return token;
            if (token[0] === '"' || token[0] === "'") return literal(token);
            if (token[0] === "<") return "<"+uri(token.slice(1,-1))+">";
            if (prefix) {
                used.add(prefix);
                if (own(aliases,prefix)) return prefix+":"+mapping(id,target,missing);
            }
            if (generic) used.add(generic);
            return token;
        });
        if (target !== source) {
            // Previous layouts assume the Wikidata entity namespace is exactly 31 chars.
            result = result.replace(/SUBSTR\s*\(\s*STR\s*\(\s*(\?\w+)\s*\)\s*,\s*32\s*\)/gi,
              (_,v)=>'STRAFTER(STR('+v+'), "'+target.rdfBase+'entity/")');
        }
        const prefixes = [];
        for (const key of used) {
            if (declared.has(key)) continue;
            const ns = own(aliases,key) ? target.rdfBase+aliases[key] : shared[key];
            if (ns) prefixes.push("PREFIX "+key+": <"+ns+">");
        }
        return {query:prefixes.concat(result).join("\n"),missing:[...missing].sort()};
    }
    function warn(missing, element) {
        if (!missing.length) return;
        const message = profile().label + ": no mapping for " + missing.join(", ") + ". Related fields may be incomplete.";
        console.warn(message);
        if (element && root.$) root.$(element).before(root.$("<div>",{class:"alert alert-warning small py-1",text:message}));
    }
    function prepare(query, element) {
        const result = translate(query);
        warn(result.missing,element);
        return result.query;
    }
    function stripEntity(value) {
        const base=profile().rdfBase;
        for (const suffix of ["entity/","prop/direct/"]) {
            if (String(value).startsWith(base+suffix)) return String(value).slice((base+suffix).length);
        }
        return value;
    }
    function post(query, legacy = false, element) {
        return root.$.ajax({url:endpoint(legacy),type:"POST",paleordiaPrepared:true,data:{query:prepare(query,element),format:"json"},
            headers:{Accept:"application/sparql-results+json"},dataType:"json"});
    }
    function withMode(href) {
        const url = new URL(href,root.location.href);
        if (url.origin !== root.location.origin || !/^https?:$/.test(url.protocol)) return href;
        if (url.hash && url.pathname === root.location.pathname && url.search === root.location.search) return href;
        if (!url.searchParams.has("wikibase") && mode() !== "wikidata") url.searchParams.set("wikibase",mode());
        return url.href;
    }
    function setup(baseurl) {
        const select = root.document.getElementById("wikibase-select");
        if (select) {
            for (const [id,p] of Object.entries(profiles)) select.add(new Option(p.label,id));
            select.value=mode();
            select.addEventListener("change",()=>{
                const url = new URL(baseurl+"/language_index/",root.location.origin);
                url.searchParams.set("wikibase",select.value);
                url.searchParams.set("displaylang",params().get("displaylang")||"en");
                root.location.href=url.href;
            });
        }
        const searchForm=root.document.getElementById("wikibase-search-mode");
        if (searchForm) searchForm.value=mode();
        const homePath = (baseurl || "") + "/";
        const isHome = [homePath,homePath+"index.html"].includes(root.location.pathname);
        function update(a) {
            const href=a.getAttribute("href");
            if (!href || href.startsWith("#")) return;
            let url; try { url=new URL(href,root.location.href); } catch {return;}
            if (mode() !== "wikidata" && url.origin === new URL(source.siteBase).origin && a.dataset.nativeWikibaseLink === "1") {
                a.href=profile().siteBase+url.pathname.replace(/^\//,"")+url.search+url.hash;
                for (const node of a.childNodes) if (node.nodeType===3) node.nodeValue=node.nodeValue.replace(/Wikidata/g,profile().label);
                a.title=a.title.replace(/Wikidata/g,profile().label);
            } else if (url.origin===root.location.origin && url.protocol.startsWith("http")) {
                if (isHome && !url.searchParams.has("wikibase") &&
                    ["l","q","p","s","tp"].some(k=>url.searchParams.has(k))) {
                    url.searchParams.set("wikibase","wikidata");
                    a.href=url.href;
                    return;
                }
                const next=withMode(href);
                if (a.href!==next) a.href=next;
            }
            if (mode()!=="wikidata" && /(?:reasonator|sqid|scholia|lexeme-forms|wembedder)\.toolforge\.org$/.test(url.hostname)) a.hidden=true;
        }
        function scan(node) {
            if (node.nodeType!==1) return;
            if (node.matches("a[href]")) update(node);
            node.querySelectorAll("a[href]").forEach(update);
        }
        scan(root.document.body);
        if (isHome && profiles.factgrid) {
            const heading = root.document.querySelector("h1");
            if (heading) {
                const note=root.document.createElement("p");
                note.append("The examples below use Wikidata. ");
                const example=root.document.createElement("a");
                example.href=baseurl+"/l/?l=L1&qLabel=literature&wikibase=factgrid";
                example.textContent="FactGrid example: literature (L1)";
                note.append(example);
                heading.after(note);
            }
        }
        new MutationObserver(records=>records.forEach(r=>r.addedNodes.forEach(scan))).observe(root.document.body,{childList:true,subtree:true});
        root.document.querySelectorAll("iframe[data-wikibase-query]").forEach(frame=>{
            const original=frame.dataset.wikibaseQuery;
            let query=decodeURIComponent(original);
            // Embedded static query placeholders originate from the current target's URL.
            query=query.replace(/\b(wd|wdt):\$\{\s*(\w+)\s*\}/g,
                (_,p,k)=>p+":"+mark+(params().get(k)||""));
            query=query.replace(/\/entity\/\$\{\s*(\w+)\s*\}/g,
                (_,k)=>"/entity/"+mark+(params().get(k)||""));
            query=query.replace(/\$\{\s*(\w+)\s*\}/g,(_,k)=>params().get(k)|| (k==="displaylang"?"en":""));
            const result=translate(query);
            if (result.missing.length) warn(result.missing,frame);
            const p=profile();
            const embed=p===source && frame.dataset.legacyEmbed==="1" ? p.legacyEmbedUI :
                (params().has("noqlever") && p.legacyEmbedUI || p.embedUI);
            if (embed) frame.src=embed+"#"+encodeURIComponent(result.query);
            else { frame.hidden=true; if (root.$) root.$(frame).before(root.$("<p>",{text:p.label+" does not have a configured embedded query viewer."})); }
        });
    }
    // The few older layouts use $.post directly, instead of sparqlToDataTable.
    // Intercept only the two known Wikidata SPARQL endpoints, not other AJAX calls.
    function adaptLegacyRequest(options) {
        if (options.paleordiaPrepared) return false;
        let url;
        try { url = new URL(options.url, root.location.href); } catch { return false; }
        if (![source.endpoint,source.legacyEndpoint].includes(url.origin+url.pathname)) return false;
        const data = typeof options.data === "string" ? new URLSearchParams(options.data) :
            new URLSearchParams(options.data || {});
        if (!data.has("query") && url.searchParams.has("query")) {
            for (const [k,v] of url.searchParams) data.set(k,v);
        }
        if (!data.has("query")) return false;
        data.set("query",prepare(data.get("query")));
        options.url = endpoint(url.origin+url.pathname===source.legacyEndpoint);
        options.data = data.toString();
        return true;
    }
    if (root.$ && root.$.ajaxPrefilter) root.$.ajaxPrefilter(adaptLegacyRequest);
    root.PaleWikibase={profiles,mode,profile,endpoint,engine,selectQuery,queryUI,translate,prepare,nativeId,stripEntity,post,setup,withMode,warn,adaptLegacyRequest};
})(typeof window==="undefined"?globalThis:window);
