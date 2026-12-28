//! What agents write, in the part of Markdown that Discord draws.

/// Discord takes no more than this in one message. A little is left for what closes a piece of code.
pub const ROOM: usize = 1900;

/// Tables become a block of plain text, small headings are bold, and links to files on this computer are only their names.
pub fn dress(t: &str) -> String {
    let (mut out, mut code, mut table) = (String::new(), None::<String>, vec![]);
    let flush = |out: &mut String, table: &mut Vec<Vec<String>>| {
        if table.is_empty() { return; }
        let rows: Vec<Vec<String>> = std::mem::take(table).into_iter().filter(|r| !r.iter().all(|c| !c.is_empty() && c.chars().all(|c| matches!(c, '-' | ':')))).collect();
        let wide: Vec<usize> = (0..rows.iter().map(Vec::len).max().unwrap_or(0)).map(|i| rows.iter().filter_map(|r| r.get(i)).map(|c| width(c)).max().unwrap_or(0)).collect();
        out.push_str("```\n");
        for r in rows { let l: Vec<String> = r.iter().enumerate().map(|(i, c)| format!("{c}{}", " ".repeat(wide[i] - width(c)))).collect(); out.push_str(l.join("  ").trim_end()); out.push('\n'); }
        out.push_str("```\n");
    };
    for l in t.lines() {
        let s = l.trim_start();
        if let Some(f) = &code { if s.starts_with(f.as_str()) && s.trim_end().chars().all(|c| c == '`' || c == '~') { code = None; } out.push_str(l); out.push('\n'); continue; }
        if s.starts_with("```") || s.starts_with("~~~") { flush(&mut out, &mut table); code = Some(s.chars().take_while(|c| *c == '`' || *c == '~').collect()); out.push_str(l); out.push('\n'); continue; }
        if s.starts_with('|') && s.trim_end().ends_with('|') && s.trim_end().len() > 1 { table.push(s.trim().trim_matches('|').split('|').map(|c| c.trim().replace('`', "").replace("**", "")).collect()); continue; }
        flush(&mut out, &mut table);
        let deep = s.chars().take_while(|c| *c == '#').count();
        if (4..=6).contains(&deep) && s[deep..].starts_with(' ') { out.push_str(&format!("**{}**\n", s[deep..].trim())); continue; }
        out.push_str(&links(l));
        out.push('\n');
    }
    flush(&mut out, &mut table);
    out.trim().to_string()
}
/// Thai vowels and tone marks stand above or below the letter before them.
fn width(s: &str) -> usize { s.chars().filter(|c| !matches!(*c, '\u{e31}' | '\u{e34}'..='\u{e3a}' | '\u{e47}'..='\u{e4e}' | '\u{300}'..='\u{36f}')).count() }
fn links(l: &str) -> String {
    let (mut out, mut rest) = (String::new(), l);
    while let Some(i) = rest.find("](") {
        let Some((from, end)) = rest[..i].rfind('[').zip(rest[i..].find(')').map(|e| i + e)) else { out.push_str(&rest[..i + 2]); rest = &rest[i + 2..]; continue };
        let (name, to) = (&rest[from + 1..i], &rest[i + 2..end]);
        let picture = rest[..from].ends_with('!');
        out.push_str(rest[..from].strip_suffix('!').filter(|_| picture).unwrap_or(&rest[..from]));
        if to.starts_with("https://") || to.starts_with("http://") { out.push_str(&rest[from..=end]); } else { out.push_str(&format!("`{}`", name.trim_matches('`'))); }
        rest = &rest[end + 1..];
    }
    out + rest
}

/// In pieces that Discord takes, between paragraphs or lines where possible. A block of code that is cut goes on as one.
pub fn cut(t: &str, room: usize) -> Vec<String> {
    let (mut all, mut now, mut fence) = (vec![], String::new(), None::<String>);
    let long = |s: &str| s.encode_utf16().count();
    for l in t.lines() {
        let mut l = l.to_string();
        loop {
            if long(&now) + long(&l) < room { break; }
            if !now.trim().is_empty() && fence.as_ref().is_none_or(|f| now.trim() != f.trim()) {
                if fence.is_some() { now.push_str("```"); }
                all.push(std::mem::take(&mut now).trim_end().to_string());
                if let Some(f) = &fence { now = format!("{f}\n"); }
                continue;
            }
            // One line alone is too long, so it is cut where it has to be.
            let most = room.saturating_sub(long(&now) + 1).max(1);
            let (mut n, mut at) = (0, l.len());
            for (i, c) in l.char_indices() { n += c.len_utf16(); if n > most { at = i; break; } }
            now.push_str(&l[..at]); now.push('\n');
            l = l[at..].to_string();
        }
        if l.trim_start().starts_with("```") { fence = if fence.is_some() { None } else { Some(l.trim_start().to_string()) }; }
        now.push_str(&l); now.push('\n');
    }
    if !now.trim().is_empty() { all.push(now.trim_end().to_string()); }
    all
}
/// As the words of someone.
pub fn quote(name: &str, t: &str) -> String { format!("**{}**\n{}", bare(name), t.lines().map(|l| format!("> {l}")).collect::<Vec<_>>().join("\n")) }
/// Nothing in it is taken for Markdown.
pub fn bare(s: &str) -> String { s.chars().flat_map(|c| if matches!(c, '*' | '_' | '`' | '~' | '|' | '\\' | '[' | ']' | '<' | '>' | '#') { vec!['\\', c] } else { vec![c] }).collect::<String>().replace('\n', " ") }
/// In a block of its own, out of which nothing in it leads.
pub fn block(kind: &str, t: &str) -> String { format!("```{kind}\n{}\n```", t.replace("```", "`\u{200b}``")) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn draws_what_discord_cannot() {
        assert_eq!(dress("#### ผล\n| งาน | เวลา |\n| --- | :-: |\n| `ก่อน` | 12 |\n| b | 3 |\nจบ"), "**ผล**\n```\nงาน  เวลา\nก่อน  12\nb    3\n```\nจบ");
        assert_eq!(dress("see [a.rs](src/a.rs:3) and [docs](https://x.y/z) ![p](/tmp/p.png)"), "see `a.rs` and [docs](https://x.y/z) `p`");
        assert_eq!(dress("```md\n| a |\n#### b [c](d)\n```"), "```md\n| a |\n#### b [c](d)\n```");
        assert_eq!(dress("a](b [c](d"), "a](b [c](d");
    }
    #[test]
    fn cuts_long_ones_and_keeps_code_as_code() {
        let t = format!("intro\n```rust\n{}```\nend", "let x = 1;\n".repeat(400));
        let all = cut(&t, ROOM);
        assert!(all.len() > 2 && all.iter().all(|p| p.encode_utf16().count() <= 2000), "{:?}", all.iter().map(String::len).collect::<Vec<_>>());
        assert!(all.iter().all(|p| p.matches("```").count() % 2 == 0)); assert!(all[1].starts_with("```rust\n"));
        assert_eq!(all.iter().map(|p| p.matches("let x").count()).sum::<usize>(), 400);
        let one = cut(&"ก".repeat(5000), 100); assert_eq!(one.iter().map(|p| p.chars().filter(|c| *c == 'ก').count()).sum::<usize>(), 5000); assert!(one.iter().all(|p| p.chars().count() <= 100));
        let code = cut(&format!("```\n{}\n```", "x".repeat(300)), 100); assert!(code.iter().all(|p| p.encode_utf16().count() <= 110 && p.matches("```").count() == 2), "{code:?}");
        assert!(cut("  \n", 100).is_empty());
    }
    #[test]
    fn nothing_leads_out_of_a_block() { assert_eq!(block("", "a ``` b").matches("```").count(), 2); assert_eq!(bare("*x* @everyone"), "\\*x\\* @everyone"); }
}
