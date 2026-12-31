//! Keys that the person types in on the page. They lie where the system keeps its passwords: the Keychain, the Credential
//! Manager, or the keyring of a Linux desktop. Never in a file of Interline's, and nothing here gives one to the page.
use crate::error::user;
use crate::lang::tr;
use anyhow::Result;

const SERVICE: &str = "Interline";
/// Two Interlines with folders of their own do not share keys.
fn name(id: &str) -> String { std::env::var("INTERLINE_HOME").map_or_else(|_| id.into(), |h| format!("{id} {}", h.chars().filter(|c| !"\"'\\".contains(*c) && !c.is_control()).collect::<String>())) }
/// What a key can look like. Anything else is a slip of the hand, and could be read as a command by the program that it is handed to.
pub fn checked(key: &str) -> Result<&str> {
    let k = key.trim();
    let k = k.strip_prefix("Bearer ").unwrap_or(k);
    if (8..=1000).contains(&k.len()) && k.chars().all(|c| c.is_ascii_graphic() && !"\"'\\`".contains(c)) { Ok(k) } else { Err(user(tr("This does not look like an API key. Copy it again, whole and without spaces", "ข้อความนี้ไม่เหมือน API key คัดลอกใหม่ให้ครบและไม่มีช่องว่าง"))) }
}
/// Keeps a key, and makes sure that it can be read again.
pub async fn put(id: &str, key: &str) -> Result<()> {
    let key = checked(key)?;
    let no = || user(tr("The system did not keep the key. On Linux this needs secret-tool (libsecret) and a keyring that is open. You can also set the key as a shell variable and give its name here", "ระบบไม่ยอมเก็บ key บน Linux ต้องมี secret-tool (libsecret) และ keyring ที่ปลดล็อกอยู่ หรือตั้ง key เป็นตัวแปรใน shell แล้วใส่ชื่อตัวแปรที่นี่แทน"));
    system::put(&name(id), key).await.map_err(|e| { eprintln!("keys: {e:#}"); no() })?;
    if get(id).await.as_deref() == Some(key) { Ok(()) } else { Err(no()) }
}
pub async fn get(id: &str) -> Option<String> { system::get(&name(id)).await.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) }
pub async fn forget(id: &str) { system::forget(&name(id)).await; }

/// The system may ask the person to unlock it. Nobody waits for that for ever.
#[cfg(unix)]
async fn run(program: &str, args: &[&str], say: Option<&str>) -> Result<String> {
    use crate::{paths::HOME, proc};
    use tokio::io::AsyncWriteExt;
    let mut c = proc::command(program, &HOME, &vec![]);
    c.args(args).stderr(std::process::Stdio::null());
    let mut child = c.spawn()?;
    let mut i = child.stdin.take().expect("piped");
    if let Some(s) = say { i.write_all(s.as_bytes()).await?; }
    drop(i);
    let out = tokio::time::timeout(std::time::Duration::from_secs(60), child.wait_with_output()).await??;
    if out.status.success() { Ok(String::from_utf8_lossy(&out.stdout).into_owned()) } else { anyhow::bail!("{program}: {}", out.status) }
}

#[cfg(target_os = "macos")]
mod system {
    use super::{Result, SERVICE, run};
    const SECURITY: &str = "/usr/bin/security";
    /// Through its input, since everyone on the computer can see what a program is started with.
    pub async fn put(name: &str, key: &str) -> Result<()> { run(SECURITY, &["-i"], Some(&format!("add-generic-password -U -s \"{SERVICE}\" -a \"{name}\" -w \"{key}\"\n"))).await.map(|_| ()) }
    pub async fn get(name: &str) -> Option<String> { run(SECURITY, &["find-generic-password", "-s", SERVICE, "-a", name, "-w"], None).await.ok() }
    pub async fn forget(name: &str) { let _ = run(SECURITY, &["delete-generic-password", "-s", SERVICE, "-a", name], None).await; }
}
#[cfg(all(unix, not(target_os = "macos")))]
mod system {
    use super::{Result, SERVICE, run};
    pub async fn put(name: &str, key: &str) -> Result<()> { run("secret-tool", &["store", "--label", &format!("{SERVICE}: {name}"), "service", SERVICE, "account", name], Some(key)).await.map(|_| ()) }
    pub async fn get(name: &str) -> Option<String> { run("secret-tool", &["lookup", "service", SERVICE, "account", name], None).await.ok() }
    pub async fn forget(name: &str) { let _ = run("secret-tool", &["clear", "service", SERVICE, "account", name], None).await; }
}
#[cfg(windows)]
mod system {
    use super::{Result, SERVICE};
    use std::ffi::c_void;
    #[repr(C)]
    struct Credential { flags: u32, kind: u32, target: *mut u16, comment: *mut u16, written: [u32; 2], size: u32, blob: *mut u8, persist: u32, count: u32, attributes: *mut c_void, alias: *mut u16, user: *mut u16 }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredWriteW(c: *const Credential, flags: u32) -> i32;
        fn CredReadW(target: *const u16, kind: u32, flags: u32, c: *mut *mut Credential) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(c: *mut c_void);
    }
    const GENERIC: u32 = 1;
    const THIS_COMPUTER: u32 = 2;
    fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
    fn target(name: &str) -> Vec<u16> { wide(&format!("{SERVICE}: {name}")) }
    pub async fn put(name: &str, key: &str) -> Result<()> {
        let (mut t, mut u, mut k) = (target(name), wide(SERVICE), key.as_bytes().to_vec());
        let c = Credential { flags: 0, kind: GENERIC, target: t.as_mut_ptr(), comment: std::ptr::null_mut(), written: [0; 2], size: u32::try_from(k.len())?, blob: k.as_mut_ptr(), persist: THIS_COMPUTER, count: 0, attributes: std::ptr::null_mut(), alias: std::ptr::null_mut(), user: u.as_mut_ptr() };
        // SAFETY: everything it points to lives until the call is over, and Windows makes a copy.
        if unsafe { CredWriteW(&raw const c, 0) } != 0 { Ok(()) } else { Err(std::io::Error::last_os_error().into()) }
    }
    pub async fn get(name: &str) -> Option<String> {
        let (t, mut c) = (target(name), std::ptr::null_mut::<Credential>());
        // SAFETY: on success Windows hands over one credential, which is read once and given back.
        unsafe {
            if CredReadW(t.as_ptr(), GENERIC, 0, &raw mut c) == 0 || c.is_null() { return None; }
            let k = if (*c).blob.is_null() { None } else { String::from_utf8(std::slice::from_raw_parts((*c).blob, (*c).size as usize).to_vec()).ok() };
            CredFree(c.cast());
            k
        }
    }
    pub async fn forget(name: &str) { let t = target(name); // SAFETY: a name that ends in zero.
        unsafe { CredDeleteW(t.as_ptr(), GENERIC, 0); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn takes_only_what_can_be_a_key() {
        assert_eq!(checked(" sk-abc_123.DEF \n").unwrap(), "sk-abc_123.DEF");
        assert_eq!(checked("Bearer sk-abcdefgh").unwrap(), "sk-abcdefgh");
        for k in ["", "short", "sk-abc def ghi", "sk-abc\"\ndelete-keychain", "sk-กขคงจฉ"] { assert!(checked(k).is_err(), "{k}"); }
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn windows_keeps_a_key() {
        put("test-key", "sk-first-one").await.unwrap(); put("test-key", "sk-second-one").await.unwrap();
        assert_eq!(get("test-key").await.as_deref(), Some("sk-second-one"));
        forget("test-key").await; assert_eq!(get("test-key").await, None);
    }
}
