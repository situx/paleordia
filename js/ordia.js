namespaces = [
    "http://www.wikidata.org/entity/",
    "http://www.wikidata.org/prop/direct/"
];

var fuzzySearch = false;
var expandedGroups = {};

// ------------------------------------------------------------------
// Default reference query
// ------------------------------------------------------------------

var DEFAULT_REFERENCES_QUERY = `
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX prov: <http://www.w3.org/ns/prov#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/>
PREFIX pq: <http://www.wikidata.org/prop/qualifier/>
PREFIX pr: <http://www.wikidata.org/prop/reference/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

SELECT DISTINCT ?stmt ?source ?sourceUrl ?sourceLink
WHERE {

  # 1. Retrieve references and aggregate external identifiers
  {
    SELECT
      ?stmt
      ?deriv
      (GROUP_CONCAT(
        DISTINCT ?identifierText;
        separator="; "
      ) AS ?identifiers)

    WHERE {

      VALUES ?stmt { {{STMTS}} }

      ?stmt prov:wasDerivedFrom ?deriv .

      ?deriv ?predicate ?value .

      FILTER(
        STRSTARTS(
          STR(?predicate),
          "http://www.wikidata.org/prop/reference/"
        )
      )

      BIND(
        IRI(
          CONCAT(
            "http://www.wikidata.org/entity/",
            STRAFTER(
              STR(?predicate),
              "http://www.wikidata.org/prop/reference/"
            )
          )
        )
        AS ?property
      )

      ?property wikibase:propertyType ?propertyType .

      OPTIONAL {
        ?property rdfs:label ?propertyLabel .
        FILTER(LANG(?propertyLabel) = "en")
      }

      BIND(
        IF(
          ?propertyType = wikibase:ExternalId,
          CONCAT(
            COALESCE(
              STR(?propertyLabel),
              STRAFTER(
                STR(?property),
                "http://www.wikidata.org/entity/"
              )
            ),
            ": ",
            STR(?value)
          ),
          ""
        )
        AS ?identifierText
      )
    }

    GROUP BY ?stmt ?deriv
  }

  BIND(
    REPLACE(
      COALESCE(?identifiers, ""),
      "^; |; $",
      ""
    )
    AS ?identifierLabel
  )

  # 2. Source and source label
  OPTIONAL {
    ?deriv pr:P248 ?source_ .

    OPTIONAL {
      ?source_ rdfs:label ?titlee .
      FILTER(LANG(?titlee) = "en")
    }
  }

  # 3. Bibliographic information
  OPTIONAL { ?deriv pr:P478 ?refvol . }
  OPTIONAL { ?deriv pr:P1810 ?valuenum . }
  OPTIONAL { ?deriv pr:P7421 ?refline . }
  OPTIONAL { ?deriv pr:P304 ?refpage . }
  OPTIONAL { ?deriv pr:P3903 ?refcol . }

  FILTER(
    BOUND(?source_) ||
    STRLEN(?identifierLabel) > 0
  )

  # 4. Internet Archive lookup
  BIND(
    COALESCE(?source_, <urn:no-reference-source>)
    AS ?archiveSource
  )

  BIND(
    COALESCE(STR(?refvol), "")
    AS ?volumeKey
  )

  OPTIONAL {

    ?archiveSource p:P724 ?inetarchive_stat .

    ?inetarchive_stat ps:P724 ?inetarchive .

    OPTIONAL {
      ?inetarchive_stat pq:P8330 ?offset .
    }

    OPTIONAL {
      ?inetarchive_stat pq:P478 ?inettvol .
    }

    FILTER(
      COALESCE(STR(?inettvol), "") = ?volumeKey
    )
  }

  # 5. Format bibliographic information
  BIND(
    COALESCE(STR(?valuenum), "")
    AS ?thenum
  )

  BIND(
    COALESCE(CONCAT("v. ", STR(?refvol), " "), "")
    AS ?thevol
  )

  BIND(
    COALESCE(CONCAT("p. ", STR(?refpage)), "")
    AS ?thepage
  )

  BIND(
    COALESCE(CONCAT(" c. ", STR(?refcol)), "")
    AS ?thecol
  )

  BIND(
    COALESCE(CONCAT(" l. ", STR(?refline)), "")
    AS ?theline
  )

  BIND(
    CONCAT(?thevol, ?thepage, ?thecol, ?theline)
    AS ?refnumber
  )

  # 6. Calculate Internet Archive page offset
  BIND(
    IF(
      BOUND(?offset),
      COALESCE(
        xsd:integer(?refpage) + xsd:integer(?offset),
        ?refpage
      ),
      ?refpage
    )
    AS ?realpage
  )

  # 7. Generate Internet Archive link
  BIND(
    COALESCE(
      CONCAT(
        "https://archive.org/details/",
        STR(?inetarchive),
        COALESCE(
          CONCAT(
            "/page/n",
            STR(?realpage),
            "/mode/1up?view=theater"
          ),
          ""
        )
      ),
      ""
    )
    AS ?sourceLink
  )

  # 8. Generate complete reference label
  BIND(
    CONCAT(
      COALESCE(STR(?titlee), "Ref."),

      IF(
        STRLEN(?refnumber) > 0,
        CONCAT(" [", ?refnumber, "]"),
        ""
      ),

      IF(
        STRLEN(?thenum) > 0,
        CONCAT(' "', ?thenum, '"'),
        ""
      ),

      IF(
        STRLEN(?identifierLabel) > 0,
        CONCAT(" [", ?identifierLabel, "]"),
        ""
      )
    )
    AS ?source
  )

  # 9. Generate PaleOrdia reference list URL
  BIND(
    IF(
      BOUND(?source_),
      CONCAT(
        "../reflistlang?l=",
        "&qLabel=",
        ENCODE_FOR_URI(COALESCE(STR(?titlee), "")),
        "&highlight=",
        ENCODE_FOR_URI(STR(?refnumber)),
        "&displaylang=en&q=",
        STRAFTER(
          STR(?source_),
          "http://www.wikidata.org/entity/"
        )
      ),
      ""
    )
    AS ?sourceUrl
  )
}
`;

function toggleFuzzySearch() {
    if (fuzzySearch) {
        $('#fuzzyButton').text("Default Search");
    } else {
        $('#fuzzyButton').text("Fuzzy Search");
    }
    fuzzySearch = !fuzzySearch;
}

function removeNameSpaces(str) {
    for (ns in nemaspaces) {
        str = str.replaceAll(ns, "");
    }
    return str;
}

// http://stackoverflow.com/questions/1026069/
function capitalizeFirstLetter(string) {
    return string.charAt(0).toUpperCase() + string.slice(1);
}

function applyPropertyMapping(thequery, propertyMapping) {
    for (key in propertyMapping) {
        thequery = thequery.replace(
            key,
            propertyMapping[key]["replacement"]
        );
    }
    return thequery;
}

function detectCorrectParameter(url) {

    if (url.startsWith("Q") && url.includes("signlist")) {
        return "?tp=" + url.replaceAll("/", "");
    } else if (url.startsWith("Q")) {
        return "?q=" + url.replaceAll("/", "");
    }

    if (url.startsWith("L") && url.includes("-F")) {
        newurl = url.replaceAll("/", "");
        return "?l=" +
            newurl.substring(0, newurl.lastIndexOf('-')) +
            "&f=" +
            newurl.substring(newurl.lastIndexOf('-') + 1);
    }

    if (url.startsWith("L") && url.includes("-S")) {
        newurl = url.replaceAll("/", "");
        return "?l=" +
            newurl.substring(0, newurl.lastIndexOf('-')) +
            "&s=" +
            newurl.substring(newurl.lastIndexOf('-') + 1);
    }

    if (url.startsWith("L")) {
        return "?l=" + url.replaceAll("/", "");
    }

    if (url.startsWith("P")) {
        return "?p=" + url.replaceAll("/", "");
    }

    return url;
}

function addParamsToLink(url, key, linkParams, label = "") {

    if (key in linkParams) {
        url += linkParams[key];
    }

    url += "&qLabel=" + label;

    return url;
}

function extendColumnsFromCombinedCols(data, columns, sepchar) {

    newcols = [];

    for (col of columns) {

        if (!col.includes("cols")) {
            newcols.push(col);
        } else {

            aggcols = {};

            for (var i = 0; i < data.length; i++) {

                if (col in data[i]) {

                    splitted = data[i][col].split(sepchar);

                    for (var j = 0; j < splitted.length; j += 2) {

                        if (
                            splitted[j] != "" &&
                            !(isNumeric(splitted[j])) &&
                            !(
                                splitted[j].length != 3 &&
                                splitted[j].includes("LAK")
                            )
                        ) {
                            aggcols[splitted[j]] = true;
                        }
                    }
                }
            }

            for (agcol of Object.keys(aggcols).sort()) {
                newcols.push(agcol);
            }
        }
    }

    return newcols;
}

function isNumeric(value) {
    return /^-?\d+$/.test(value);
}

function convertDataTableData(
    data,
    columns,
    linkPrefixes = {},
    linkParams = {}
) {

    // Handle 'Label' columns.
    sepchar = "###";

    columns = extendColumnsFromCombinedCols(
        data,
        columns,
        sepchar
    );

    var convertedData = [];
    var convertedColumns = [];

    for (var i = 0; i < columns.length; i++) {

        column = columns[i];

        if (column.substr(-11) == 'Description') {
            convertedColumns.push('description');
        } else if (column.substr(-5) == 'Label') {
            // pass
        } else if (column.substr(-6) == 'Label2') {
            // pass
        } else if (column.substr(-10) == 'image_link') {
            // pass
        } else if (column.substr(-3) == 'Url') {
            // pass
        } else {
            convertedColumns.push(column);
        }
    }

    for (var i = 0; i < data.length; i++) {

        var convertedRow = {};

        for (var key in data[i]) {

            if (key.includes("_cols")) {

                splitted = data[i][key].split("###");

                for (var j = 0; j < splitted.length; j += 2) {

                    if (splitted[j] in convertedRow) {

                        convertedRow[splitted[j]] =
                            convertedRow[splitted[j]] +
                            " / " +
                            splitted[j + 1];

                    } else {

                        convertedRow[splitted[j]] =
                            splitted[j + 1];
                    }
                }
            }

            if (key.substr(-11) == 'Description') {

                convertedRow['description'] = data[i][key];

            } else if (key.substr(-5) == 'image') {

                linkarray = [];

                if (key + "_link" in data[i]) {

                    linkarray = [data[i][key + "_link"]];

                    if (data[i][key + "_link"].includes(" ")) {

                        linkarray =
                            data[i][key + "_link"].split(" ");
                    }
                }

                if (data[i][key].includes(" ")) {

                    colval = "";
                    counter = 0;

                    for (item of data[i][key].split(" ")) {

                        if (counter < linkarray.length) {

                            colval += '<a target="_blank"';

                            if (
                                typeof(h) !== "undefined" &&
                                linkarray[counter].includes(h)
                            ) {
                                colval += ' style="color:red"';
                            }

                            colval +=
                                ' href="' +
                                linkarray[counter] +
                                '"><img loading="lazy" src="' +
                                item.replace("http:", "https:") +
                                '" height="50"></a>&nbsp;';

                        } else {

                            colval +=
                                '<img loading="lazy" src="' +
                                item.replace("http:", "https:") +
                                '" height="50">&nbsp;';
                        }

                        counter += 1;
                    }

                    convertedRow[key] = colval;

                } else {

                    if (linkarray.length == 1) {

                        colval = '<a target="_blank"';

                        if (
                            typeof(h) !== "undefined" &&
                            linkarray[0].includes(h)
                        ) {
                            colval += ' style="color:red"';
                        }

                        convertedRow[key] =
                            colval +
                            ' href="' +
                            linkarray[0] +
                            '"><img loading="lazy" src="' +
                            data[i][key].replace("http:", "https:") +
                            '" height="50"></a>';

                    } else {

                        convertedRow[key] =
                            '<img loading="lazy" src="' +
                            data[i][key].replace("http:", "https:") +
                            '" height="50">';
                    }
                }

            } else if (key + 'Label' in data[i]) {

                var linkcount =
                    (data[i][key].match(/http|\.\.\//g) || [])
                        .length;

                sepchar = " // ";

                if (linkcount == 0) {

                    convertedRow[key] =
                        '<span>' +
                        data[i][key + 'Label']
                            .replaceAll("<", "&lt;")
                            .replaceAll(">", "&gt;") +
                        (
                            (key + 'Label2' in data[i])
                                ? " " + data[i][key + 'Label2']
                                : ""
                        ) +
                        '</span>';

                } else if (linkcount == 1) {

                    thelink =
                        (linkPrefixes[key] || "") +
                        addParamsToLink(
                            detectCorrectParameter(
                                data[i][key]
                                    .replace(
                                        "http://www.wikidata.org/entity/",
                                        ""
                                    )
                                    .replace(
                                        "http://www.wikidata.org/prop/direct/",
                                        ""
                                    )
                            ),
                            key,
                            linkParams,
                            data[i][key + 'Label']
                        );

                    temp = '<a target="_blank" href="';

                    if (thelink.includes("<a ")) {

                        temp += thelink.substring(
                            0,
                            thelink.indexOf("<a ")
                        );

                    } else {
                        temp += thelink;
                    }

                    temp += '" ';

                    if (
                        typeof(h) !== "undefined" &&
                        data[i][key].includes(h)
                    ) {
                        temp += ' style="color:red"';
                    }

                    temp += '>';

                    if (
                        typeof(data[i][key + 'Label']) !==
                        'undefined'
                    ) {

                        if (
                            data[i][key + 'Label'].includes("<a ") &&
                            data[i][key + 'Label'].includes("</a>")
                        ) {

                            temp += data[i][key + 'Label']
                                .substring(
                                    0,
                                    data[i][key + 'Label']
                                        .indexOf("<a ")
                                )
                                .replaceAll("<", "&lt;")
                                .replaceAll(">", "&gt;");

                            temp += data[i][key + 'Label']
                                .substring(
                                    data[i][key + 'Label']
                                        .indexOf("<a "),
                                    data[i][key + 'Label']
                                        .indexOf("</a>")
                                ) + "</a>";

                            if (
                                data[i][key + 'Label']
                                    .substring(
                                        data[i][key + 'Label']
                                            .indexOf("</a>") + 4
                                    ).includes("<a ") &&
                                data[i][key + 'Label']
                                    .substring(
                                        data[i][key + 'Label']
                                            .indexOf("</a>") + 4
                                    ).includes("</a>")
                            ) {

                                temp += data[i][key + 'Label']
                                    .substring(
                                        data[i][key + 'Label']
                                            .indexOf("</a>") + 4
                                    );

                            } else {

                                temp += data[i][key + 'Label']
                                    .substring(
                                        data[i][key + 'Label']
                                            .indexOf("</a>") + 4
                                    )
                                    .replaceAll("<", "&lt;")
                                    .replaceAll(">", "&gt;");
                            }

                        } else {

                            temp += data[i][key + 'Label']
                                .replaceAll("<", "&lt;")
                                .replaceAll(">", "&gt;");
                        }
                    }

                    temp += '</a>' +
                        (
                            (key + 'Label2' in data[i])
                                ? " " + data[i][key + 'Label2']
                                : ""
                        );

                    convertedRow[key] = temp;

                } else if (linkcount > 1) {

                    sepchar = determineSepchar(data[i][key]);

                    urls = data[i][key].split(sepchar);
                    labs = data[i][key + 'Label'].split(sepchar);

                    res = "";

                    for (let i = 0; i < urls.length; i++) {

                        if (urls[i] != "#") {

                            res += '<a target="_blank"';

                            if (
                                typeof(h) !== "undefined" &&
                                urls[i].includes(h)
                            ) {
                                res += ' style="color:red"';
                            }

                            res += ' href="';

                            if (urls[i].includes("<a ")) {

                                res += urls[i].substring(
                                    0,
                                    urls[i].indexOf("<a ")
                                );

                            } else {
                                res += urls[i];
                            }

                            res += '">';
                        }

                        if (typeof(labs[i]) !== 'undefined') {

                            if (
                                labs[i].includes("<a ") &&
                                labs[i].includes("</a>")
                            ) {

                                res += labs[i]
                                    .substring(
                                        0,
                                        labs[i].indexOf("<a ")
                                    )
                                    .replaceAll("<", "&lt;")
                                    .replaceAll(">", "&gt;");

                                res += labs[i]
                                    .substring(
                                        labs[i].indexOf("<a "),
                                        labs[i].indexOf("</a>")
                                    ) + "</a>";

                                res += labs[i]
                                    .substring(
                                        labs[i].indexOf("</a>") + 4
                                    )
                                    .replaceAll("<", "&lt;")
                                    .replaceAll(">", "&gt;");

                            } else {

                                res += labs[i]
                                    .replaceAll("<", "&lt;")
                                    .replaceAll(">", "&gt;");
                            }
                        }

                        if (urls[i] != "#") {
                            res += "</a> ";
                        }

                        res += sepchar + " ";
                    }

                    res = res.substring(
                        0,
                        res.length - sepchar.length - 2
                    );

                    convertedRow[key] = res;
                }

            } else if (key.substr(-5) == 'Label') {
                // pass

            } else if (key.substr(-6) == 'image_link') {
                // pass

            } else if (key == 'sourceLink') {
                // pass

            } else if (key.substr(-6) == 'Label2') {
                // pass

            } else if (key + 'Url' in data[i]) {

                if (data[i][key + 'Url']) {

                    var linkcount =
                        (
                            data[i][key + 'Url']
                                .match(/http|\.\.\//g) || []
                        ).length;

                    sepchar = " // ";

                    if (linkcount == 1) {

                        if (
                            key.toLowerCase().includes("source") &&
                            "description" in data[i] &&
                            data[i]["description"]
                                .includes("Described")
                        ) {

                            // FIX: Check for a non-empty sourceLink.
                            if (data[i]["sourceLink"]) {

                                temp =
                                    " <button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                    data[i]["sourceLink"] +
                                    "';document.getElementById('iframenewtab').href='" +
                                    data[i]["sourceLink"] +
                                    "';";

                                temp +=
                                    "document.getElementById('iframeheader').innerHTML='" +
                                    data[i][key] +
                                    "';";

                                temp +=
                                    "document.getElementById('iframedialog').showModal()\">&#8599;</button>";

                            } else {

                                temp =
                                    " <button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                    (
                                        (linkPrefixes[key] || "") +
                                        data[i][key + 'Url']
                                    ) +
                                    "';document.getElementById('iframenewtab').href='" +
                                    (
                                        (linkPrefixes[key] || "") +
                                        data[i][key + 'Url']
                                    ) +
                                    "';";

                                if ("value_" in data[i]) {

                                    temp +=
                                        "document.getElementById('iframeheader').innerHTML='" +
                                        data[i]["value_"] +
                                        "';";
                                }

                                temp +=
                                    "document.getElementById('iframedialog').showModal()\">&#8599;</button>";
                            }

                        } else if (
                            key.toLowerCase().includes("source") &&
                            "description" in data[i] &&
                            !(data[i]["description"]
                                .includes("Described"))
                        ) {

                            temp = '<a target="_blank"';

                            if (
                                typeof(h) !== "undefined" &&
                                data[i][key + 'Url'].includes(h)
                            ) {
                                temp += ' style="color:red"';
                            }

                            temp +=
                                ' href="' +
                                (linkPrefixes[key] || "") +
                                data[i][key + 'Url'] +
                                '">' +
                                data[i][key] +
                                '</a>';

                            if (
                                "sourceLink" in data[i] &&
                                data[i]["sourceLink"]
                                    .startsWith("http")
                            ) {

                                temp +=
                                    " <button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                    data[i]["sourceLink"] +
                                    "';document.getElementById('iframenewtab').href='" +
                                    data[i]["sourceLink"] +
                                    "';";

                                temp +=
                                    "document.getElementById('iframeheader').innerHTML='" +
                                    data[i][key] +
                                    "';";

                                temp +=
                                    "document.getElementById('iframedialog').showModal()\">&#8599;</button>";
                            }

                        } else {

                            temp = '<a target="_blank"';

                            if (
                                typeof(h) !== "undefined" &&
                                data[i][key + 'Url'].includes(h)
                            ) {
                                temp += ' style="color:red"';
                            }

                            temp +=
                                ' href="' +
                                (linkPrefixes[key] || "") +
                                data[i][key + 'Url'] +
                                '">' +
                                data[i][key] +
                                '</a>';
                        }

                        convertedRow[key] = temp;

                    } else if (linkcount > 1) {

                        sepchar = determineSepchar(
                            data[i][key + 'Url']
                        );

                        console.log("SEPCHAR: " + sepchar);

                        urls =
                            data[i][key + 'Url'].split(sepchar);

                        labs =
                            data[i][key].split(sepchar);

                        res = "";

                        // FIX: Use j to avoid shadowing the row index i.
                        for (let j = 0; j < urls.length; j++) {

                            if (
                                key.toLowerCase()
                                    .includes("source") &&
                                "description" in data[i] &&
                                data[i]["description"]
                                    .includes("Described")
                            ) {

                                // FIX: Check the actual link value.
                                if (data[i]["sourceLink"]) {

                                    temp =
                                        " <button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                        data[i]["sourceLink"] +
                                        "';document.getElementById('iframenewtab').href='" +
                                        data[i]["sourceLink"] +
                                        "';";

                                    temp +=
                                        "document.getElementById('iframeheader').innerHTML='" +
                                        data[i][key] +
                                        "';";

                                    temp +=
                                        "document.getElementById('iframedialog').showModal()\">&#8599;</button>";

                                    // FIX: Append the generated button.
                                    res += temp;

                                } else {

                                    res +=
                                        "<button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                        urls[j] +
                                        "';document.getElementById('iframenewtab').href='" +
                                        urls[j] +
                                        "';";

                                    if ("value_" in data[i]) {

                                        res +=
                                            "document.getElementById('iframeheader').innerHTML='" +
                                            data[i]["value_"] +
                                            "';";
                                    }

                                    res +=
                                        "document.getElementById('iframedialog').showModal()\">&#8599;</button>";
                                }

                            } else if (
                                key.toLowerCase()
                                    .includes("source") &&
                                "description" in data[i] &&
                                !(data[i]["description"]
                                    .includes("Described"))
                            ) {

                                res += '<a target="_blank"';

                                if (
                                    typeof(h) !== "undefined" &&
                                    urls[j].includes(h)
                                ) {
                                    res += ' style="color:red"';
                                }

                                res +=
                                    ' href="' +
                                    urls[j] +
                                    '">' +
                                    labs[j] +
                                    '</a> ';

                                if (
                                    "sourceLink" in data[i] &&
                                    data[i]["sourceLink"]
                                        .startsWith("http")
                                ) {

                                    res +=
                                        " <button class=\"btn btn-outline-dark btn-sm\" onclick=\"document.getElementById('theiframe').src='" +
                                        urls[j] +
                                        "';document.getElementById('iframenewtab').href='" +
                                        data[i]["sourceLink"] +
                                        "';";

                                    res +=
                                        "document.getElementById('iframeheader').innerHTML='" +
                                        labs[j] +
                                        "';";

                                    res +=
                                        "document.getElementById('iframedialog').showModal()\">&#8599;</button>";
                                }

                            } else {

                                res += '<a target="_blank"';

                                if (
                                    typeof(h) !== "undefined" &&
                                    urls[j].includes(h)
                                ) {
                                    res += ' style="color:red"';
                                }

                                res +=
                                    ' href="' +
                                    urls[j] +
                                    '">' +
                                    labs[j] +
                                    '</a> ';
                            }

                            res += sepchar + " ";
                        }

                        res = res.substring(
                            0,
                            res.length - sepchar.length - 2
                        );

                        convertedRow[key] = res;
                    }

                } else {

                    // If the URL is empty we do not create a link.
                    convertedRow[key] = data[i][key];
                }

            } else if (key.substr(-3) == 'Url') {
                // pass

            } else if (key.substr(-3) == 'url') {

                convertedRow[key] =
                    "<a href='" +
                    data[i][key] +
                    "'>" +
                    $("<div>").text(data[i][key]).html() +
                    '</a>';

            } else {

                convertedRow[key] = data[i][key];
            }
        }

        convertedData.push(convertedRow);
    }

    return {
        data: convertedData,
        columns: convertedColumns
    };
}

function determineSepchar(thekey) {

    sepchar = " // ";

    try {

        if (thekey.includes("http")) {

            secondocc = thekey.indexOf("http", 7);

            if (thekey.includes(" # ")) {

                secondocccomp =
                    thekey.indexOf(" # ") + 1;

                if (secondocccomp < secondocc) {
                    secondocc = secondocccomp;
                }
            }

        } else if (thekey.includes("../")) {

            secondocc = thekey.indexOf("../", 3);

        } else {

            secondocc = thekey.indexOf(" ");
        }

        firsturl = thekey.substring(0, secondocc);

        var onlyNumbers = firsturl.replace(/\D/g, '');

        var lastNumber =
            onlyNumbers.substring(onlyNumbers.length - 1);

        var lastNumberIndex =
            firsturl.lastIndexOf(lastNumber);

        sepchar = thekey.substring(
            lastNumberIndex + 1,
            secondocc
        );

    } catch (err) {

        console.log("ERROR: " + err);
    }

    return sepchar;
}

function toggleFullScreen(elementid) {

    if (!document.fullscreenElement) {

        document.getElementById(elementid).requestFullscreen();

    } else if (document.exitFullscreen) {

        document.exitFullscreen();
    }
}

function entityToLabel(entity, language = 'en') {

    if (language in entity['labels']) {
        return entity['labels'][language].value;
    }

    // Fallback
    languages = [
        'en', 'da', 'de', 'es', 'fr', 'jp',
        'nl', 'no', 'ru', 'sv', 'zh'
    ];

    for (lang in languages) {

        if (lang in entity['labels']) {
            return entity['labels'][lang].value;
        }
    }

    return entity['id'];
}

function postAjax(url, data) {

    return $.ajax({
        url: url,
        type: 'POST',
        data: data,
        headers: {
            'Accept':
                'application/sparql-results+json;charset=utf-8'
        },
        beforeSend: function(xhr) {
            xhr.overrideMimeType(
                'application/sparql-results+json;charset=utf-8'
            );
        },
        dataType: 'json'
    });
}

function sparqlDataToSimpleData(response) {

    let data = response.results.bindings;
    let columns = response.head.vars;

    var convertedData = [];

    for (var i = 0; i < data.length; i++) {

        var convertedRow = {};

        for (var key in data[i]) {
            convertedRow[key] = data[i][key]['value'];
        }

        convertedData.push(convertedRow);
    }

    return {
        data: convertedData,
        columns: columns
    };
}

function applySearch(dtApi, rawVal) {

    var mode = getSearchMode();

    if (!rawVal) {

        dtApi.search('', false, true, true).draw();

        return;
    }

    if (mode === 'fuzzy') {

        dtApi.search(
            neutralizeAccent(rawVal),
            false,
            true,
            true
        ).draw();

    } else if (mode === 'strict') {

        dtApi.search(
            rawVal,
            false,
            false,
            true
        ).draw();

    } else if (mode === 'exact') {

        dtApi.search(
            '^' + escapeRegex(rawVal) + '$',
            true,
            false,
            true
        ).draw();
    }
}

function sparqlToDataTable(
    sparql,
    element,
    options = {},
    referencesQueryParam = null
) {

    var referencesQueryTemplate = null;

    if (referencesQueryParam === true) {

        referencesQueryTemplate = DEFAULT_REFERENCES_QUERY;

    } else if (
        typeof referencesQueryParam === "string" &&
        referencesQueryParam.length > 0
    ) {

        referencesQueryTemplate = referencesQueryParam;
    }

    var divElem =
        (typeof options.divElem === 'undefined')
            ? ""
            : options.divElem;

    var desc =
        (typeof options.desc === 'undefined')
            ? ""
            : options.desc;

    var iframedialog =
        (typeof options.iframedialog === 'undefined')
            ? ""
            : options.iframedialog;

    var linkPrefixes =
        (typeof options.linkPrefixes === 'undefined')
            ? {}
            : options.linkPrefixes;

    var linkParams =
        (typeof options.linkParams === 'undefined')
            ? {}
            : options.linkParams;

    var paging =
        (typeof options.paging === 'undefined')
            ? true
            : options.paging;

    var grouping =
        (typeof options.grouping === 'undefined')
            ? false
            : options.grouping;

    var sDom =
        (typeof options.sDom === 'undefined')
            ? 'lfrtip'
            : options.sDom;

    var pBar =
        (typeof options.pBar === 'undefined')
            ? ''
            : options.pBar;

    var highlight =
        (typeof options.highlight === 'undefined')
            ? ''
            : options.highlight;

    var highlightcol =
        (typeof options.highlightcol === 'undefined')
            ? 0
            : options.highlightcol;

    var pBarLabel =
        (typeof options.pBarLabel === 'undefined')
            ? ''
            : options.pBarLabel;

    var sepcharmap =
        (typeof options.sepcharmap === 'undefined')
            ? {}
            : options.sepcharmap;

    if (pBar != "" && pBarLabel != "") {

        $("#" + pBarLabel).html(
            "Loading... (Execute Query)"
        );
    }

    if (pBar != "") {

        $('#' + pBar).progressbar({
            value: false
        });
    }

    var usepropertyMapping = false;

    if (usepropertyMapping) {

        propertyMapping = {

            "wdt:": {
                "label": "Namespace",
                "replacement": ""
            },
            "P2348": {
                "label": "timeperiod",
                "replacement": ""
            },
            "P11957": {
                "label": "Gottstein code",
                "replacement": ""
            },
            "P31": {
                "label": "instance of",
                "replacement": ""
            },
            "P18": {
                "label": "image",
                "replacement": ""
            },
            "P282": {
                "label": "writing system",
                "replacement": ""
            },
            "P180": {
                "label": "depicts",
                "replacement": ""
            },
            "P1343": {
                "label": "described by source",
                "replacement": ""
            },
            "P5323": {
                "label": "attested in",
                "replacement": ""
            },
            "P12436": {
                "label": "phonetic value",
                "replacement": ""
            },
            "P527": {
                "label": "has parts",
                "replacement": ""
            },
            "P7421": {
                "label": "line",
                "replacement": ""
            },
            "P304": {
                "label": "page",
                "replacement": ""
            },
            "P1810": {
                "label": "subject named as",
                "replacement": ""
            },
            "P854": {
                "label": "reference URL",
                "replacement": ""
            },
            "P478": {
                "label": "volume",
                "replacement": ""
            },
            "P5920": {
                "label": "root",
                "replacement": ""
            },
            "P5137": {
                "label": "item for this sense",
                "replacement": ""
            },
            "P9970": {
                "label": "predicate for",
                "replacement": ""
            },
            "P5972": {
                "label": "translation",
                "replacement": ""
            }
        };

        sparql = applyPropertyMapping(
            sparql,
            propertyMapping
        );
    }

    url = new URL(window.location.href);

    var post_url =
        "https://query-next.wikidata.org/sparql";

    if (url.searchParams.has('noqlever')) {

        var post_url =
            "https://query.wikidata.org/sparql";
    }

    var post_data = {
        query: sparql,
        format: 'json'
    };

    if (desc != "") {

        $(element).append(
            '<caption><a href="https://query-next.wikidata.org/#' +
            encodeURIComponent(sparql) +
            '" target="_blank">Edit on query.Wikidata.org</a>' +
            '<span style="float:right">' +
            '<button disabled class="btn btn-outline-dark btn-sm" id="infoButton" title="' +
            desc +
            '">&#9432;</button></span></caption>'
        );

    } else {

        $(element).append(
            '<caption><a href="https://query.wikidata.org/#' +
            encodeURIComponent(sparql) +
            '" target="_blank">Edit on query.Wikidata.org</a></caption>'
        );
    }

    // ------------------------------------------------------------------
    // Rendering logic
    // ------------------------------------------------------------------

    function processAndRender(response) {

        if (pBar != "" && pBarLabel != "") {

            $("#" + pBarLabel).html(
                "Loading... (Processing response)"
            );
        }

        console.log(response);

        var simpleData = sparqlDataToSimpleData(response);

        convertedData = convertDataTableData(
            simpleData.data,
            simpleData.columns,
            linkPrefixes = linkPrefixes,
            linkParams = linkParams
        );

        console.log(convertedData);

        if (
            convertedData.data.length == 0 &&
            divElem != ""
        ) {

            $(divElem).hide();

            return;
        }

        var desc = false;
        var val = false;

        columns = [];

        for (
            i = 0;
            i < convertedData.columns.length;
            i++
        ) {

            thetitle = capitalizeFirstLetter(
                convertedData.columns[i]
            ).replace(/_/g, "&nbsp;");

            if (thetitle == "Description") {
                desc = true;
            }

            if (
                thetitle.replace("&nbsp;", "") == "Value"
            ) {
                val = true;
            }

            var column = {
                data: convertedData.columns[i],
                title: thetitle,
                defaultContent: ""
            };

            columns.push(column);
        }

        var table = $(element)

            .off('draw.dt init.dt')

            .on('init.dt', function() {

                $("#MessageContainer").html(
                    "Loading completed!"
                );

                if (pBar != "") {

                    $('#' + pBar).progressbar("destroy");
                    $('#' + pBarLabel).html("");
                }

                var dtApi = $(element).DataTable();

                var wrapper = dtApi.table().container();

                var $filterInput = $(wrapper).find(
                    ".dataTables_filter input, .dt-search input"
                );

                if (dtApi.buttons().count() > 0) {

                    dtApi.button().add(null, {

                        text: getButtonLabel(),

                        action: function(e, dt, node) {

                            currentModeIndex =
                                (currentModeIndex + 1) %
                                searchModes.length;

                            node.text(getButtonLabel());

                            var currentInput =
                                $filterInput.val() || '';

                            dt.settings()[0].aoData
                                .forEach(function(row) {
                                    row._aFilterData = null;
                                });

                            dt.rows().invalidate('data');

                            applySearch(dt, currentInput);

                            $filterInput.val(currentInput);
                        }
                    });
                }

                $filterInput

                    .off('.DT')

                    .on(
                        'keyup.DT cut.DT paste.DT input.DT search.DT',

                        function() {

                            var rawVal = this.value;

                            applySearch(dtApi, rawVal);

                            if (this.value !== rawVal) {
                                this.value = rawVal;
                            }
                        }
                    );
            })

            .DataTable({

                data: convertedData.data,

                columns: columns,

                columnDefs: [{
                    type: 'natural-nohtml',
                    targets: '_all'
                }],

                dom: 'lBfrtip',

                destroy: true,

                hideEmptyCols: true,

                drawCallback: function(settings) {

                    var api = this.api();

                    var rows = api.rows({
                        page: 'current'
                    }).nodes();

                    var data = api.rows({
                        page: 'current'
                    }).data();

                    // Reset rows and cells on every draw.
                    $(rows)
                        .show()
                        .removeClass('merged-child-row');

                    $(rows).find('td:first-child').css({
                        'border-top': '',
                        'cursor': ''
                    });

                    if (!grouping || rows.length === 0) {
                        return;
                    }

                    function getCol0Text(rowIdx) {

                        var raw =
                            Array.isArray(data[rowIdx])
                                ? data[rowIdx][0]
                                : Object.values(data[rowIdx])[0];

                        return $('<div>')
                            .html(raw)
                            .text()
                            .trim();
                    }

                    // Count occurrences across all filtered pages.
                    var globalCounts = {};

                    api.rows({
                        search: 'applied'
                    }).data().each(function(rowData) {

                        var raw =
                            Array.isArray(rowData)
                                ? rowData[0]
                                : Object.values(rowData)[0];

                        var txt = $('<div>')
                            .html(raw)
                            .text()
                            .trim();

                        if (txt !== '') {

                            globalCounts[txt] =
                                (globalCounts[txt] || 0) + 1;
                        }
                    });

                    var isSearching =
                        api.search().trim() !== '';

                    var lastVal = null;

                    var groupLeaderCell = null;

                    for (var i = 0; i < rows.length; i++) {

                        var currentVal = getCol0Text(i);

                        var $row = $(rows[i]);

                        var $firstCell =
                            $row.find('td:first-child');

                        if (
                            currentVal === '' ||
                            globalCounts[currentVal] <= 1
                        ) {

                            $firstCell.text(currentVal);

                            lastVal = null;

                            continue;
                        }

                        var isExpanded =
                            isSearching
                                ? true
                                : !!expandedGroups[currentVal];

                        if (currentVal !== lastVal) {

                            lastVal = currentVal;

                            groupLeaderCell = $firstCell;

                            var icon =
                                isExpanded
                                    ? '&#9660;'
                                    : '&#9654;';

                            $firstCell

                                .html(
                                    '<span class="group-toggle" ' +
                                    'style="cursor:pointer; font-weight:bold; user-select:none;">' +
                                    icon +
                                    ' ' +
                                    currentVal +
                                    ' <small>(' +
                                    globalCounts[currentVal] +
                                    ')</small></span>'
                                )

                                .attr(
                                    'data-group',
                                    currentVal
                                );

                        } else {

                            $firstCell
                                .html('')
                                .css('border-top', 'none');

                            $row.addClass('merged-child-row');

                            if (!isExpanded) {
                                $row.hide();
                            }
                        }
                    }
                },

                layout: {

                    top1Start: 'pageLength',

                    top1: {

                        buttons: [

                            {
                                extend: 'spacer',
                                style: 'bar',
                                text: ''
                            },

                            'copyHtml5',

                            'csvHtml5',

                            {
                                extend: 'pdfHtml5',
                                orientation: 'landscape',
                                download: 'open'
                            }
                        ]
                    }
                },

                lengthMenu: [
                    [10, 25, 100, 250, 500, 1000, -1],
                    [10, 25, 100, 250, 500, 1000, "All"]
                ],

                ordering: true,

                order: [],

                paging: paging,

                pagingType: "input"
            });

        $(element).find('tbody').on(
            'click',
            'td:first-child[data-group]',

            function() {

                if (!grouping) return;

                var groupName =
                    $(this).attr('data-group');

                expandedGroups[groupName] =
                    !expandedGroups[groupName];

                table.draw(false);
            }
        );

        if (highlight != "") {

            res = table.page.jumpToData(
                highlight,
                highlightcol
            );

            console.log(res);
        }
    }

    // ------------------------------------------------------------------
    // Main execution path
    // ------------------------------------------------------------------

    postAjax(post_url, post_data).done(function(response) {

        // Classic single-query path.
        if (!referencesQueryTemplate) {

            processAndRender(response);

            return;
        }

        // Two-step path.
        var simple1 = sparqlDataToSimpleData(response);

        var statements = simple1.data;

        var stmtIris = [];

        statements.forEach(function(row) {

            if (
                row.stmt &&
                String(row.stmt).indexOf(
                    "http://www.wikidata.org/entity/statement/"
                ) === 0
            ) {

                stmtIris.push(row.stmt);
            }
        });

        // Nothing to enrich.
        if (stmtIris.length === 0) {

            processAndRender(response);

            return;
        }

        if (pBar != "" && pBarLabel != "") {

            $("#" + pBarLabel).html(
                "Loading... (references)"
            );
        }

        var valuesClause = stmtIris.map(function(iri) {

            return "<" + iri + ">";

        }).join(" ");

        var referencesQuery =
            referencesQueryTemplate.replace(
                "{{STMTS}}",
                valuesClause
            );

        postAjax(post_url, {
            query: referencesQuery,
            format: 'json'
        }).done(function(response2) {

            var simple2 =
                sparqlDataToSimpleData(response2);

            // stmt -> { source, sourceUrl, sourceLink }
            var refMap = {};

            simple2.data.forEach(function(row) {

                if (!row.stmt) return;

                if (!refMap[row.stmt]) {

                    refMap[row.stmt] = {
                        source: [],
                        sourceUrl: [],
                        sourceLink: []
                    };
                }

                if (row.source) {
                    refMap[row.stmt].source.push(row.source);
                }

                if (row.sourceUrl) {

                    refMap[row.stmt].sourceUrl.push(
                        row.sourceUrl
                    );
                }

                if (row.sourceLink) {

                    refMap[row.stmt].sourceLink.push(
                        row.sourceLink
                    );
                }
            });

            // Merge head.vars from both responses.
            var vars1 =
                (response.head && response.head.vars) || [];

            var vars2 =
                (response2.head && response2.head.vars) || [];

            var mergedVars = [];

            vars1.concat(vars2).forEach(function(v) {

                if (
                    v !== "stmt" &&
                    mergedVars.indexOf(v) === -1
                ) {

                    mergedVars.push(v);
                }
            });

            // Join rows while preserving original source variables.
            var combined = statements.map(function(row) {

                var refs = refMap[row.stmt] || {
                    source: [],
                    sourceUrl: [],
                    sourceLink: []
                };

                // FIX: Do not overwrite primary source information.
                var merged = Object.assign({}, row);

                if (
                    !row.source &&
                    !row.sourceUrl &&
                    !row.sourceLink
                ) {

                    Object.assign(merged, {
                        source: refs.source.join("<br>"),
                        sourceUrl: refs.sourceUrl.join("<br>"),
                        sourceLink: refs.sourceLink.join("<br>")
                    });
                }

                delete merged.stmt;

                return merged;
            });

            // Build synthetic SPARQL JSON response.
            var fakeResponse = {

                head: {
                    vars: mergedVars
                },

                results: {

                    bindings: combined.map(function(row) {

                        var b = {};

                        mergedVars.forEach(function(k) {

                            b[k] = {
                                type: "literal",
                                value: row[k] == null
                                    ? ""
                                    : String(row[k])
                            };
                        });

                        return b;
                    })
                }
            };

            processAndRender(fakeResponse);

        }).fail(function(xhr) {

            console.warn(
                "References query failed – falling back to statements only",
                xhr
            );

            processAndRender(response);
        });

    }).fail(function(xhr, textStatus, errorThrown) {

        console.log(errorThrown);

        if (pBar != "" && pBarLabel != "") {

            $('#' + pBar).progressbar("destroy");

            $("#" + pBarLabel).html(
                "<span style=\"color:red\">" +
                "An error occurred while querying<br/>" +
                "If this error is temporary you may try to reload the page!<br/>" +
                "Error message:<br/><pre>" +
                xhr.responseText +
                "</pre>"
            );
        }
    });
}

function qToWembedderToDataTable(
    q,
    sparql,
    element,
    options = {}
) {

    var wembedderUrl =
        "https://wembedder.toolforge.org/api/most-similar/" +
        q;

    $.ajax({

        url: wembedderUrl,

        error: function(xhr, status, error) {

            $(element).append(error);
        },

        success: function(data) {

            var values = "";

            data.most_similar.forEach(
                function(entry, idx, array) {

                    values +=
                        "(wd:" +
                        entry.item +
                        " " +
                        entry.similarity +
                        ") ";
                }
            );

            var interpolated_sparql =
                sparql.replace(/#VALUES/g, values);

            sparqlToDataTable(
                interpolated_sparql,
                element,
                options = {}
            );
        }
    });
}
