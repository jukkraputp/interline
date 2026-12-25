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
pub fn user_home() -> PathBuf { env::home_dir().unwrap_or_else(|| PathBuf::from("/")) }
pub fn at(rel: &str) -> PathBuf { HOME.join(rel) }

fn private_dir(p: &Path) -> Result<()> {
    fs::create_dir_all(p).with_context(|| format!("สร้างโฟลเดอร์ {} ไม่ได้", p.display()))?;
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
    // A default that has changed since reaches those who left theirs as it came.
    for old in DEFAULTS.get_dir("old").into_iter().flat_map(|d| d.files()) {
        let Some(name) = old.path().file_name() else { continue };
        let name = if name.to_string_lossy().starts_with("instructions") { std::ffi::OsStr::new("instructions.md") } else { name };
        let dir = Path::new(if name == "instructions.md" { "" } else { "pipelines" });
        let (mine, new) = (HOME.join(dir).join(name), DEFAULTS.get_file(dir.join(name)));
        if let Some(new) = new && fs::read(&mine).is_ok_and(|t| t == old.contents()) { fs::write(&mine, new.contents())?; }
    }
    let put = |name: &str, text: &[u8]| -> Result<()> { let p = at(name); if !p.exists() { fs::write(p, text)?; } Ok(()) };
    put("rules.md", DEFAULTS.get_file("rules.md").map_or(b"" as &[u8], |f| f.contents()))?;
    put("instructions.md", DEFAULTS.get_file("instructions.md").map_or(b"" as &[u8], |f| f.contents()))?;
    put("accounts.yaml", "# บัญชีที่ Interline ใช้ได้ dir: null คือล็อกอินที่เครื่องนี้ใช้อยู่แล้ว
- { id: claude, agent: claude, label: Claude ในเครื่อง, billing: subscription, dir: null }
- { id: codex, agent: codex, label: Codex ในเครื่อง, billing: subscription, dir: null }
".as_bytes())
}
