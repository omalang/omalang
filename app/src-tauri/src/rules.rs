//! The host rules of the static export, read from the two files that the
//! Cloudflare Pages build writes into the export: `_redirects` and `_headers`.
//!
//! The desktop shell applies the same table that Cloudflare applies, from the
//! same files, so the two hosts cannot drift apart. Only the subset of the
//! Pages formats that the export uses is supported; anything else is a parse
//! error, and `stage-dist.mjs` runs the same check at build time.

/// One piece of a path pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    /// Literal text.
    Lit(String),
    /// `:name`: one or more characters inside one path segment.
    Placeholder,
    /// `*`: any text, also empty, also across segments.
    Splat,
}

/// A Pages path pattern: literal text, `:name` placeholders and one `*`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pattern {
    tokens: Vec<Token>,
}

impl Pattern {
    pub fn parse(text: &str) -> Result<Pattern, String> {
        if !text.starts_with('/') {
            return Err(format!("a pattern must start with '/': {text}"));
        }
        let mut tokens = Vec::new();
        let mut literal = String::new();
        let mut splats = 0;
        let mut previous = '\0';
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            let starts_name = chars.peek().is_some_and(|n| n.is_ascii_alphabetic());
            if c == '*' {
                splats += 1;
                if !literal.is_empty() {
                    tokens.push(Token::Lit(std::mem::take(&mut literal)));
                }
                tokens.push(Token::Splat);
            } else if c == ':' && previous == '/' && starts_name {
                while chars.peek().is_some_and(|n| n.is_ascii_alphanumeric() || *n == '_') {
                    chars.next();
                }
                if !literal.is_empty() {
                    tokens.push(Token::Lit(std::mem::take(&mut literal)));
                }
                tokens.push(Token::Placeholder);
            } else {
                literal.push(c);
            }
            previous = c;
        }
        if !literal.is_empty() {
            tokens.push(Token::Lit(literal));
        }
        if splats > 1 {
            return Err(format!("a pattern may hold one '*': {text}"));
        }
        Ok(Pattern { tokens })
    }

    pub fn matches(&self, path: &str) -> bool {
        matches(&self.tokens, path)
    }
}

fn matches(tokens: &[Token], path: &str) -> bool {
    let Some((first, rest)) = tokens.split_first() else {
        return path.is_empty();
    };
    match first {
        Token::Lit(literal) => path
            .strip_prefix(literal.as_str())
            .is_some_and(|tail| matches(rest, tail)),
        Token::Placeholder => {
            let segment = path.find('/').unwrap_or(path.len());
            (1..=segment)
                .rev()
                .filter(|at| path.is_char_boundary(*at))
                .any(|at| matches(rest, &path[at..]))
        }
        Token::Splat => (0..=path.len())
            .rev()
            .filter(|at| path.is_char_boundary(*at))
            .any(|at| matches(rest, &path[at..])),
    }
}

/// What the rules say about a request path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// Answer with a redirect to `to`.
    Redirect { to: String, status: u16 },
    /// Serve `to` instead, under the requested address.
    Rewrite { to: String },
    /// No rule: serve the path itself.
    Pass,
}

#[derive(Debug, Clone)]
struct RouteRule {
    from: Pattern,
    to: String,
    status: u16,
}

#[derive(Debug, Clone)]
struct HeaderRule {
    path: Pattern,
    headers: Vec<(String, String)>,
}

/// The parsed rule table.
#[derive(Debug, Clone, Default)]
pub struct Rules {
    routes: Vec<RouteRule>,
    headers: Vec<HeaderRule>,
}

const REDIRECT_STATUS: [u16; 5] = [301, 302, 303, 307, 308];

impl Rules {
    /// Parses the text of `_redirects` and of `_headers`. An absent file is an
    /// empty text.
    pub fn parse(redirects: &str, headers: &str) -> Result<Rules, String> {
        Ok(Rules {
            routes: parse_redirects(redirects)?,
            headers: parse_headers(headers)?,
        })
    }

    /// The first rule that matches wins, in file order, as on Pages.
    pub fn route(&self, path: &str) -> Route {
        for rule in &self.routes {
            if rule.from.matches(path) {
                return if rule.status == 200 {
                    Route::Rewrite { to: rule.to.clone() }
                } else {
                    Route::Redirect { to: rule.to.clone(), status: rule.status }
                };
            }
        }
        Route::Pass
    }

    /// Every matching block applies, in file order. A header named twice is
    /// joined with a comma, as on Pages.
    pub fn headers_for(&self, path: &str) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = Vec::new();
        for rule in self.headers.iter().filter(|rule| rule.path.matches(path)) {
            for (name, value) in &rule.headers {
                match out.iter_mut().find(|(seen, _)| seen.eq_ignore_ascii_case(name)) {
                    Some((_, joined)) => {
                        joined.push_str(", ");
                        joined.push_str(value);
                    }
                    None => out.push((name.clone(), value.clone())),
                }
            }
        }
        out
    }

    pub fn route_count(&self) -> usize {
        self.routes.len()
    }

    pub fn header_block_count(&self) -> usize {
        self.headers.len()
    }
}

fn parse_redirects(text: &str) -> Result<Vec<RouteRule>, String> {
    let mut rules = Vec::new();
    for (number, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split_whitespace().collect();
        let (from, to, status) = match fields.as_slice() {
            [from, to] => (*from, *to, 302),
            [from, to, status] => {
                let status: u16 = status
                    .parse()
                    .map_err(|_| format!("_redirects line {}: bad status {status}", number + 1))?;
                (*from, *to, status)
            }
            _ => return Err(format!("_redirects line {}: expected 'from to [status]'", number + 1)),
        };
        if status != 200 && !REDIRECT_STATUS.contains(&status) {
            return Err(format!("_redirects line {}: status {status} is not supported", number + 1));
        }
        if !to.starts_with('/') || to.starts_with("//") || to.contains('*') || to.contains(':') {
            return Err(format!(
                "_redirects line {}: only a fixed local destination is supported: {to}",
                number + 1
            ));
        }
        let from = Pattern::parse(from).map_err(|e| format!("_redirects line {}: {e}", number + 1))?;
        rules.push(RouteRule { from, to: to.to_string(), status });
    }
    Ok(rules)
}

fn header_name_ok(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn header_value_ok(value: &str) -> bool {
    value.bytes().all(|b| (0x20..0x7f).contains(&b))
}

fn parse_headers(text: &str) -> Result<Vec<HeaderRule>, String> {
    let mut rules: Vec<HeaderRule> = Vec::new();
    for (number, raw) in text.lines().enumerate() {
        let line = raw.trim_end();
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indented = line.starts_with(' ') || line.starts_with('\t');
        if !indented {
            let path = Pattern::parse(line).map_err(|e| format!("_headers line {}: {e}", number + 1))?;
            rules.push(HeaderRule { path, headers: Vec::new() });
            continue;
        }
        let Some(rule) = rules.last_mut() else {
            return Err(format!("_headers line {}: a header before any path", number + 1));
        };
        let Some((name, value)) = line.trim().split_once(':') else {
            return Err(format!("_headers line {}: expected 'Name: value'", number + 1));
        };
        let (name, value) = (name.trim(), value.trim());
        if !header_name_ok(name) || !header_value_ok(value) {
            return Err(format!("_headers line {}: unsupported header line", number + 1));
        }
        rule.headers.push((name.to_string(), value.to_string()));
    }
    Ok(rules)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The files as `scripts/cf/build-cloudflare.mjs` writes them from
    /// `hosting-rules.mjs`: _redirects with the page data lines,
    /// Headers for a site that search engines should leave out.
    const REDIRECTS: &str = "/reader /reader/library 302\n\
/pathways/browse /pathways 302\n\
/cloze/sentence-worker.mjs /sentence-worker.mjs 200\n\
/reader/doc_*/__next._tree.txt /reader/__shell/__next._tree.txt 200\n\
/reader/doc_*/__next._index.txt /reader/__shell/__next._index.txt 200\n\
/reader/doc_*/__next.reader.$d$documentId.__PAGE__.txt /reader/__shell/__next-page-segment.txt 200\n\
/reader/doc_*/__next._full.txt /reader/__shell/__next._full.txt 200\n\
/reader/doc_*.txt /reader/__shell.txt 200\n\
/reader/doc_* /reader/__shell 200\n\
/library/__next._tree.txt /library/__next._tree.txt 200\n\
/library/__next._index.txt /library/__next._index.txt 200\n\
/library/__next.library.__PAGE__.txt /library/__next.library.__PAGE__.txt 200\n\
/library/__next._full.txt /library/__next._full.txt 200\n\
/pathways/__next._tree.txt /pathways/__next._tree.txt 200\n\
/pathways/__next._index.txt /pathways/__next._index.txt 200\n\
/pathways/__next.pathways.__PAGE__.txt /pathways/__next.pathways.__PAGE__.txt 200\n\
/pathways/__next._full.txt /pathways/__next._full.txt 200\n\
/pathways/browse/__next._tree.txt /pathways/browse/__next._tree.txt 200\n\
/pathways/browse/__next._index.txt /pathways/browse/__next._index.txt 200\n\
/pathways/browse/__next.pathways.browse.__PAGE__.txt /pathways/browse/__next.pathways.browse.__PAGE__.txt 200\n\
/pathways/browse/__next._full.txt /pathways/browse/__next._full.txt 200\n\
/grammar/checks/__shell/__next-page-segment.txt /grammar/checks/__shell/__next-page-segment.txt 200\n\
/grammar/concepts/__shell/__next-page-segment.txt /grammar/concepts/__shell/__next-page-segment.txt 200\n\
/grammar/lessons/__shell/__next-page-segment.txt /grammar/lessons/__shell/__next-page-segment.txt 200\n\
/grammar/practice/__shell/__next-page-segment.txt /grammar/practice/__shell/__next-page-segment.txt 200\n\
/library/__shell/__next-page-segment.txt /library/__shell/__next-page-segment.txt 200\n\
/pathways/__shell/__next-page-segment.txt /pathways/__shell/__next-page-segment.txt 200\n\
/reader/document/__shell/__next-page-segment.txt /reader/document/__shell/__next-page-segment.txt 200\n\
/reader/section/__shell/__next-page-segment.txt /reader/section/__shell/__next-page-segment.txt 200\n\
/session/__shell/__next-page-segment.txt /session/__shell/__next-page-segment.txt 200\n\
/grammar/checks/*/__next._tree.txt /grammar/checks/__shell/__next._tree.txt 200\n\
/grammar/checks/*/__next._index.txt /grammar/checks/__shell/__next._index.txt 200\n\
/grammar/checks/*/__next.grammar.checks.$d$recordId.__PAGE__.txt /grammar/checks/__shell/__next-page-segment.txt 200\n\
/grammar/checks/*/__next._full.txt /grammar/checks/__shell/__next._full.txt 200\n\
/grammar/checks/*.txt /grammar/checks/__shell.txt 200\n\
/grammar/concepts/*/__next._tree.txt /grammar/concepts/__shell/__next._tree.txt 200\n\
/grammar/concepts/*/__next._index.txt /grammar/concepts/__shell/__next._index.txt 200\n\
/grammar/concepts/*/__next.grammar.concepts.$d$conceptId.__PAGE__.txt /grammar/concepts/__shell/__next-page-segment.txt 200\n\
/grammar/concepts/*/__next._full.txt /grammar/concepts/__shell/__next._full.txt 200\n\
/grammar/concepts/*.txt /grammar/concepts/__shell.txt 200\n\
/grammar/lessons/*/__next._tree.txt /grammar/lessons/__shell/__next._tree.txt 200\n\
/grammar/lessons/*/__next._index.txt /grammar/lessons/__shell/__next._index.txt 200\n\
/grammar/lessons/*/__next.grammar.lessons.$d$lessonId.__PAGE__.txt /grammar/lessons/__shell/__next-page-segment.txt 200\n\
/grammar/lessons/*/__next._full.txt /grammar/lessons/__shell/__next._full.txt 200\n\
/grammar/lessons/*.txt /grammar/lessons/__shell.txt 200\n\
/grammar/practice/*/__next._tree.txt /grammar/practice/__shell/__next._tree.txt 200\n\
/grammar/practice/*/__next._index.txt /grammar/practice/__shell/__next._index.txt 200\n\
/grammar/practice/*/__next.grammar.practice.$d$conceptId.__PAGE__.txt /grammar/practice/__shell/__next-page-segment.txt 200\n\
/grammar/practice/*/__next._full.txt /grammar/practice/__shell/__next._full.txt 200\n\
/grammar/practice/*.txt /grammar/practice/__shell.txt 200\n\
/library/*/__next._tree.txt /library/__shell/__next._tree.txt 200\n\
/library/*/__next._index.txt /library/__shell/__next._index.txt 200\n\
/library/*/__next.library.$d$lessonId.__PAGE__.txt /library/__shell/__next-page-segment.txt 200\n\
/library/*/__next._full.txt /library/__shell/__next._full.txt 200\n\
/library/*.txt /library/__shell.txt 200\n\
/pathways/*/__next._tree.txt /pathways/__shell/__next._tree.txt 200\n\
/pathways/*/__next._index.txt /pathways/__shell/__next._index.txt 200\n\
/pathways/*/__next.pathways.$d$pathwayId.__PAGE__.txt /pathways/__shell/__next-page-segment.txt 200\n\
/pathways/*/__next._full.txt /pathways/__shell/__next._full.txt 200\n\
/pathways/*.txt /pathways/__shell.txt 200\n\
/reader/document/*/__next._tree.txt /reader/document/__shell/__next._tree.txt 200\n\
/reader/document/*/__next._index.txt /reader/document/__shell/__next._index.txt 200\n\
/reader/document/*/__next.reader.document.$d$documentId.__PAGE__.txt /reader/document/__shell/__next-page-segment.txt 200\n\
/reader/document/*/__next._full.txt /reader/document/__shell/__next._full.txt 200\n\
/reader/document/*.txt /reader/document/__shell.txt 200\n\
/reader/section/*/__next._tree.txt /reader/section/__shell/__next._tree.txt 200\n\
/reader/section/*/__next._index.txt /reader/section/__shell/__next._index.txt 200\n\
/reader/section/*/__next.reader.section.$d$sectionId.__PAGE__.txt /reader/section/__shell/__next-page-segment.txt 200\n\
/reader/section/*/__next._full.txt /reader/section/__shell/__next._full.txt 200\n\
/reader/section/*.txt /reader/section/__shell.txt 200\n\
/session/*/__next._tree.txt /session/__shell/__next._tree.txt 200\n\
/session/*/__next._index.txt /session/__shell/__next._index.txt 200\n\
/session/*/__next.session.$d$lessonId.__PAGE__.txt /session/__shell/__next-page-segment.txt 200\n\
/session/*/__next._full.txt /session/__shell/__next._full.txt 200\n\
/session/*.txt /session/__shell.txt 200\n\
/grammar/checks/* /grammar/checks/__shell 200\n\
/grammar/concepts/* /grammar/concepts/__shell 200\n\
/grammar/lessons/* /grammar/lessons/__shell 200\n\
/grammar/practice/* /grammar/practice/__shell 200\n\
/library/* /library/__shell 200\n\
/pathways/* /pathways/__shell 200\n\
/reader/document/* /reader/document/__shell 200\n\
/reader/section/* /reader/section/__shell 200\n\
/session/* /session/__shell 200\n";

    const HEADERS: &str = "/content/:lang/sentences/manifest.json\n  Cache-Control: no-store\n\n\
/content/:lang/sentences/objects/*\n  Cache-Control: public, max-age=31536000, immutable\n\n\
/content/:lang/manifest.json\n  Cache-Control: no-store\n\n\
/content/:lang/pathways.v0.json\n  Cache-Control: no-cache\n\n\
/content/:lang/pathways.v1.json\n  Cache-Control: no-cache\n\n\
/content/:lang/chunks/*\n  Cache-Control: public, max-age=31536000, immutable\n\n\
/content/:lang/search/*\n  Cache-Control: public, max-age=31536000, immutable\n\n\
/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: DENY\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n  X-Robots-Tag: noindex, nofollow\n";

    fn rules() -> Rules {
        Rules::parse(REDIRECTS, HEADERS).expect("the export's rule files parse")
    }

    fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
        headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    #[test]
    fn every_rule_of_the_export_is_read() {
        let rules = rules();
        assert_eq!(rules.route_count(), 84);
        assert_eq!(rules.header_block_count(), 8);
    }

    #[test]
    fn the_reader_redirect_is_exact() {
        let rules = rules();
        assert_eq!(
            rules.route("/reader"),
            Route::Redirect { to: "/reader/library".into(), status: 302 }
        );
        assert_eq!(rules.route("/reader/library"), Route::Pass);
        assert_eq!(rules.route("/reader/abc"), Route::Pass);
        assert_eq!(rules.route("/readers"), Route::Pass);
    }

    #[test]
    fn the_worker_rewrite_keeps_the_address() {
        assert_eq!(
            rules().route("/cloze/sentence-worker.mjs"),
            Route::Rewrite { to: "/sentence-worker.mjs".into() }
        );
    }

    #[test]
    fn each_dynamic_family_goes_to_its_shell_page() {
        let rules = rules();
        for family in [
            "/grammar/checks",
            "/grammar/concepts",
            "/grammar/lessons",
            "/grammar/practice",
            "/library",
            "/pathways",
            "/reader/document",
            "/reader/section",
            "/session",
        ] {
            let shell = format!("{family}/__shell");
            assert_eq!(rules.route(&format!("{family}/abc-123")), Route::Rewrite { to: shell.clone() });
            assert_eq!(rules.route(&format!("{family}/a/b")), Route::Rewrite { to: shell.clone() });
            assert_eq!(rules.route(&format!("{family}/")), Route::Rewrite { to: shell });
            assert_eq!(rules.route(family), Route::Pass, "the list page {family} is not a member page");
            assert_eq!(rules.route(&format!("{family}x/abc")), Route::Pass);
        }
    }

    #[test]
    fn a_member_s_page_data_goes_to_the_shell_s_files() {
        let rules = rules();
        let to = |path: &str| match rules.route(path) {
            Route::Rewrite { to } => to,
            other => panic!("{path}: {other:?}"),
        };
        for name in ["__next._tree.txt", "__next._index.txt", "__next._full.txt"] {
            assert_eq!(to(&format!("/session/ABC:fi/{name}")), format!("/session/__shell/{name}"));
            assert_eq!(to(&format!("/pathways/{name}")), format!("/pathways/{name}"), "the list page keeps its own");
        }
        assert_eq!(to("/session/p\u{e4}iv\u{e4}/__next.session.$d$lessonId.__PAGE__.txt"), "/session/__shell/__next-page-segment.txt");
        assert_eq!(to("/session/ABC:fi.txt"), "/session/__shell.txt");
        assert_eq!(to("/library/__next.library.__PAGE__.txt"), "/library/__next.library.__PAGE__.txt");
    }

    #[test]
    fn other_paths_pass() {
        let rules = rules();
        for path in ["/", "/index.html", "/_next/static/chunks/a.js", "/content/fi/manifest.json", "/settings"] {
            assert_eq!(rules.route(path), Route::Pass, "{path}");
        }
    }

    #[test]
    fn the_first_matching_rule_wins() {
        let rules = Rules::parse("/a/* /first 200\n/a/b /second 200\n", "").unwrap();
        assert_eq!(rules.route("/a/b"), Route::Rewrite { to: "/first".into() });
    }

    #[test]
    fn every_response_gets_the_common_headers() {
        let rules = rules();
        for path in ["/", "/library/abc", "/content/fi/manifest.json", "/_next/static/x.css"] {
            let headers = rules.headers_for(path);
            assert_eq!(header(&headers, "X-Content-Type-Options"), Some("nosniff"), "{path}");
            assert_eq!(header(&headers, "X-Frame-Options"), Some("DENY"), "{path}");
            assert_eq!(header(&headers, "Referrer-Policy"), Some("strict-origin-when-cross-origin"));
            assert_eq!(header(&headers, "Permissions-Policy"), Some("camera=(), microphone=(), geolocation=()"));
            assert_eq!(header(&headers, "X-Robots-Tag"), Some("noindex, nofollow"));
        }
    }

    #[test]
    fn content_cache_rules_follow_the_table() {
        let rules = rules();
        let cache = |path: &str| header(&rules.headers_for(path), "Cache-Control").map(str::to_string);
        let forever = Some("public, max-age=31536000, immutable".to_string());
        assert_eq!(cache("/content/fi/manifest.json"), Some("no-store".into()));
        assert_eq!(cache("/content/sv/sentences/manifest.json"), Some("no-store".into()));
        assert_eq!(cache("/content/fi/sentences/objects/0a1b.json"), forever);
        assert_eq!(cache("/content/fi/pathways.v0.json"), Some("no-cache".into()));
        assert_eq!(cache("/content/fi/pathways.v1.json"), Some("no-cache".into()));
        assert_eq!(cache("/content/fi/pathways.v2.json"), None);
        assert_eq!(cache("/content/fi/chunks/abc12345/a.json"), forever);
        assert_eq!(cache("/content/fi/search/abc12345/sw.json"), forever);
        assert_eq!(cache("/content/fi/index.abc12345.json"), None);
        assert_eq!(cache("/content/fi/deep/manifest.json"), None, "a placeholder is one segment");
        assert_eq!(cache("/content//manifest.json"), None, "a placeholder is not empty");
        assert_eq!(cache("/"), None);
    }

    #[test]
    fn a_header_named_twice_is_joined() {
        let rules = Rules::parse("", "/*\n  Vary: A\n/x\n  Vary: B\n").unwrap();
        assert_eq!(rules.headers_for("/x"), vec![("Vary".to_string(), "A, B".to_string())]);
    }

    #[test]
    fn comments_blank_lines_and_a_default_status_are_read() {
        let rules = Rules::parse("# note\n\n/old /new\n", "# note\n/*\n  # inner note\n  X-A: 1\n").unwrap();
        assert_eq!(rules.route("/old"), Route::Redirect { to: "/new".into(), status: 302 });
        assert_eq!(rules.headers_for("/q"), vec![("X-A".to_string(), "1".to_string())]);
    }

    #[test]
    fn unsupported_rule_lines_are_errors() {
        for bad in [
            "/a https://example.org/ 302",
            "/a //example.org/ 302",
            "/a /b/:splat 200",
            "/a /b/* 200",
            "/a /b 404",
            "/a /b 200 extra",
            "/a",
            "a /b 200",
            "/a/*/b/* /c 200",
            "/a /b abc",
        ] {
            assert!(Rules::parse(bad, "").is_err(), "{bad}");
        }
        for bad in [
            "  X-A: 1\n",
            "/*\n  no colon here\n",
            "/*\n  Bad Name: 1\n",
            "/*\n  X-A: caf\u{e9}\n",
            "https://example.org/*\n  X-A: 1\n",
            "/*\n  ! X-A\n",
        ] {
            assert!(Rules::parse("", bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn patterns_match_whole_paths_only() {
        let pattern = Pattern::parse("/content/:lang/pathways.v0.json").unwrap();
        assert!(pattern.matches("/content/fi/pathways.v0.json"));
        assert!(!pattern.matches("/content/fi/pathways.v0.json.bak"));
        assert!(!pattern.matches("/x/content/fi/pathways.v0.json"));
        let literal_colon = Pattern::parse("/a:b/c").unwrap();
        assert!(literal_colon.matches("/a:b/c"));
        assert!(!literal_colon.matches("/axb/c"));
        let unicode = Pattern::parse("/s/*").unwrap();
        assert!(unicode.matches("/s/p\u{e4}iv\u{e4}\u{e4}"));
    }
}
