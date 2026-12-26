package com.omalang.app;

import java.io.BufferedReader;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Ordered Cloudflare Pages rules from the bundled static export. */
final class StaticRoutes {
    private static final Pattern SPECIAL = Pattern.compile("\\*|(?<=/):[a-zA-Z][a-zA-Z0-9_]*");

    static final class Rule {
        private final Pattern source;
        final String destination;
        final int status;

        Rule(Pattern source, String destination, int status) {
            this.source = source;
            this.destination = destination;
            this.status = status;
        }

        boolean isRedirect() {
            return status != 200;
        }
    }

    private final List<Rule> rules;

    private StaticRoutes(List<Rule> rules) {
        this.rules = rules;
    }

    static StaticRoutes parse(BufferedReader reader) throws IOException {
        List<Rule> rules = new ArrayList<>();
        int lineNumber = 0;
        for (String line; (line = reader.readLine()) != null;) {
            lineNumber++;
            line = line.trim();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }

            String[] fields = line.split("\\s+");
            if (fields.length < 2 || fields.length > 3 || !fields[0].startsWith("/")
                    || fields[0].indexOf('*') != fields[0].lastIndexOf('*')
                    || !isLocalPath(fields[1]) || fields[1].matches(".*[*:%?#].*")) {
                throw new IOException("Invalid _redirects rule at line " + lineNumber);
            }
            String status = fields.length == 3 ? fields[2] : "302";
            if (!status.matches("200|301|302|303|307|308")) {
                throw new IOException("Unsupported _redirects status at line " + lineNumber);
            }
            rules.add(new Rule(compile(fields[0]), fields[1], Integer.parseInt(status)));
        }
        return new StaticRoutes(rules);
    }

    private static Pattern compile(String source) {
        Matcher tokens = SPECIAL.matcher(source);
        StringBuilder pattern = new StringBuilder();
        int end = 0;
        while (tokens.find()) {
            pattern.append(Pattern.quote(source.substring(end, tokens.start())));
            pattern.append(tokens.group().equals("*") ? ".*" : "[^/]+");
            end = tokens.end();
        }
        pattern.append(Pattern.quote(source.substring(end)));
        return Pattern.compile(pattern.toString());
    }

    Rule match(String path) {
        for (Rule rule : rules) {
            if (rule.source.matcher(path).matches()) {
                return rule;
            }
        }
        return null;
    }

    static boolean isLocalPath(String path) {
        if (path == null || !path.startsWith("/") || path.contains("//") || path.contains("\\")
                || path.indexOf('\uFFFD') >= 0) {
            return false;
        }
        for (int i = 0; i < path.length(); i++) {
            if (Character.isISOControl(path.charAt(i))) {
                return false;
            }
        }
        for (String segment : path.split("/")) {
            if (segment.equals(".") || segment.equals("..")) {
                return false;
            }
        }
        return true;
    }

    interface AssetLookup {
        boolean exists(String path);
    }

    static String resolveAsset(String path, Rule rule, AssetLookup assets) {
        String asset = findAsset(path, assets);
        if (asset == null && rule != null && !rule.isRedirect()) {
            return findAsset(rule.destination, assets);
        }
        return asset;
    }

    private static String findAsset(String path, AssetLookup assets) {
        String[] candidates;
        if (path.equals("/")) {
            candidates = new String[] {"/index.html"};
        } else if (path.endsWith("/")) {
            candidates = new String[] {path + "index.html", path.substring(0, path.length() - 1) + ".html"};
        } else {
            candidates = new String[] {path, path + ".html", path + "/index.html"};
        }
        for (String candidate : candidates) {
            if (assets.exists(candidate)) {
                return candidate;
            }
        }
        return null;
    }
}
