use crate::say;
use anyhow::{Context, Result};
use include_dir::{Dir, include_dir};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::{env, fs};

static DEFAULTS: Dir = include_dir!("$CARGO_MANIFEST_DIR/defaults");

pub static HOME: LazyLock<PathBuf> = LazyLock::new(|| match env::var_os("INTERLINE_HOME") {
    Some(p) => PathBuf::from(p),
    None => user_home().join(".interline"),
});
/// The whole path of what is there, without links and in the spelling that other programs take.
pub trait Real { fn real(&self) -> std::io::Result<PathBuf>; }
impl Real for Path { fn real(&self) -> std::io::Result<PathBuf> { self.canonicalize().map(crate::windows::plain) } }
/// A path the way this system writes it. Git has slashes everywhere.
pub fn native(p: &str) -> String { if cfg!(windows) { p.replace('/', "\\") } else { p.into() } }
pub fn user_home() -> PathBuf { env::home_dir().unwrap_or_else(|| PathBuf::from("/")) }
pub fn at(rel: &str) -> PathBuf { HOME.join(rel) }

pub fn private_dir(p: &Path) -> Result<()> {
    fs::create_dir_all(p).with_context(|| say!("Could not make the folder {}", "สร้างโฟลเดอร์ {} ไม่ได้", p.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(p, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
pub fn write_atomic(file: &Path, text: &str) -> Result<()> {
    let tmp = file.with_extension("tmp");
    fs::write(&tmp, "")?;
    // A settings file that only its owner may read stays that way, from before there is anything in it.
    if let Ok(m) = fs::metadata(file) { fs::set_permissions(&tmp, m.permissions())?; }
    fs::write(&tmp, text)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

/// Creates ~/.interline on first use. Files that the person has changed are never overwritten.
pub fn ensure_home() -> Result<()> {
    for d in ["", "accounts", "runs", "helpers", "backups", "attached"] { private_dir(&at(d))?; }
    for kind in ["roles", "pipelines"] {
        let dir = at(kind);
        if dir.read_dir().is_ok_and(|mut d| d.next().is_some()) { continue; }
        fs::create_dir_all(&dir)?;
        for f in DEFAULTS.get_dir(kind).into_iter().flat_map(|d| d.files()) { fs::write(HOME.join(f.path()), f.contents())?; }
    }
    // A default that has changed since reaches those who left theirs as it came. Several old ones of a file are told apart by a number.
    fn files(d: &'static Dir) -> Vec<&'static include_dir::File<'static>> { d.files().chain(d.dirs().flat_map(files)).collect() }
    for old in DEFAULTS.get_dir("old").map(files).unwrap_or_default() {
        let Ok(p) = old.path().strip_prefix("old") else { continue };
        let (stem, kind) = (p.file_stem().unwrap_or_default().to_string_lossy(), p.extension().unwrap_or_default().to_string_lossy());
        let name = p.with_file_name(format!("{}.{kind}", stem.rsplit_once('-').filter(|(_, n)| n.parse::<u32>().is_ok()).map_or(&*stem, |(s, _)| s)));
        if let Some(new) = DEFAULTS.get_file(&name) && fs::read(HOME.join(&name)).is_ok_and(|t| t == old.contents()) { fs::write(HOME.join(&name), new.contents())?; }
    }
    let put = |name: &str, text: &[u8]| -> Result<()> { let p = at(name); if !p.exists() { fs::write(p, text)?; } Ok(()) };
    put("rules.md", DEFAULTS.get_file("rules.md").map_or(b"" as &[u8], |f| f.contents()))?;
    put("instructions.md", DEFAULTS.get_file("instructions.md").map_or(b"" as &[u8], |f| f.contents()))?;
    put("accounts.yaml", "# The accounts Interline can use. dir: null is the sign-in this computer has already
- { id: claude, agent: claude, label: Claude (default), billing: subscription, dir: null }
- { id: codex, agent: codex, label: Codex (default), billing: subscription, dir: null }
".as_bytes())
}
